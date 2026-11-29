import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { matchesTarget } from "../src/hub.js";
import { RemoteServer } from "../src/remote.js";
import { makePng } from "./png.js";

const MCP_TOKEN = "mcp-token-0123456789abcdef";
const BRIDGE_TOKEN = "bridge-token-0123456789abcdef";

let server: RemoteServer;
let base: string;
let client: Client;
let sockets: WebSocket[];

interface Call {
  method: string;
  params: any;
  fetchedBytes?: number;
}

/** A fake Foundry module: connects to /bridge, records requests, answers plausibly. */
async function fakeFoundry(instance: string, world: string, calls: Call[], token = BRIDGE_TOKEN): Promise<WebSocket> {
  const ws = new WebSocket(`${base.replace("http", "ws")}/bridge`);
  sockets.push(ws);
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", token, instance, world, worldTitle: world.toUpperCase(), user: "GM" })));
    ws.on("close", (code) => reject(new Error(`closed ${code}`)));
    ws.on("message", async (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === "welcome") return resolve();
      if (msg.type !== "request") return;
      const call: Call = { method: msg.method, params: msg.params };
      calls.push(call);
      let result: any = { id: "x", ...msg.params };
      if (msg.method === "files.uploadFromUrl") {
        const res = await fetch(msg.params.url);
        call.fetchedBytes = (await res.arrayBuffer()).byteLength;
        result = { path: `${msg.params.dir}/${msg.params.fileName}` };
      }
      ws.send(JSON.stringify({ type: "response", id: msg.id, ok: true, result }));
    });
  });
  return ws;
}

async function connectClient(token = MCP_TOKEN): Promise<Client> {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return c;
}

const text = (r: any) => r.content[0].text as string;
const json = (r: any) => JSON.parse(text(r));

beforeEach(async () => {
  sockets = [];
  const uploadDir = join(await mkdtemp(join(tmpdir(), "foundry-mcp-remote-")), "uploads");
  server = new RemoteServer({
    host: "127.0.0.1",
    port: 0,
    mcpToken: MCP_TOKEN,
    bridgeToken: BRIDGE_TOKEN,
    publicUrl: "http://placeholder",
    uploadDir,
    version: "test",
    log: () => {},
  });
  const port = await server.start();
  base = `http://127.0.0.1:${port}`;
  server.uploads.publicUrl = base;
  client = await connectClient();
});

afterEach(async () => {
  for (const ws of sockets) ws.terminate();
  await client.close();
  await server.stop();
});

describe("remote mode", () => {
  it("rejects MCP requests without the right bearer token", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    await expect(connectClient("wrong-token-0123456789")).rejects.toThrow();
  });

  it("rejects Foundry modules with the MCP token instead of the bridge token", async () => {
    await expect(fakeFoundry("game", "motw", [], MCP_TOKEN)).rejects.toThrow(/4003/);
  });

  it("lists connected worlds and requires a target when there are several", async () => {
    const game: Call[] = [];
    const test: Call[] = [];
    await fakeFoundry("game", "motw", game);

    // One world: no target needed.
    expect((await client.callTool({ name: "list_scenes", arguments: {} })).isError).toBeFalsy();
    expect(game).toHaveLength(1);

    await fakeFoundry("test", "motw", test);
    const status = json(await client.callTool({ name: "foundry_status", arguments: {} }));
    expect(status.worlds.map((w: any) => w.target).sort()).toEqual(["game/motw", "test/motw"]);

    const ambiguous = await client.callTool({ name: "list_scenes", arguments: {} });
    expect(ambiguous.isError).toBe(true);
    expect(text(ambiguous)).toMatch(/Several Foundry worlds/);

    const byWorld = await client.callTool({ name: "list_scenes", arguments: { target: "motw" } });
    expect(text(byWorld)).toMatch(/matches several/);

    await client.callTool({ name: "create_scene", arguments: { target: "test", name: "Crypt" } });
    expect(test).toEqual([{ method: "scenes.create", params: { name: "Crypt" } }]);
    expect(game).toHaveLength(1);

    const none = await client.callTool({ name: "list_scenes", arguments: { target: "prod/motw" } });
    expect(text(none)).toMatch(/No connected Foundry world matches/);
  });

  it("uploads an image over HTTP and creates a scene from it", async () => {
    const calls: Call[] = [];
    await fakeFoundry("test", "motw", calls);
    const prep = json(await client.callTool({ name: "prepare_upload", arguments: { fileName: "Crypt Map.png" } }));
    expect(prep.uploadUrl).toMatch(/\/uploads\/[0-9a-f-]+\?key=/);

    // Not uploaded yet.
    const early = await client.callTool({ name: "upload_image", arguments: { uploadId: prep.uploadId } });
    expect(text(early)).toMatch(/Nothing has been uploaded/);

    const png = makePng(640, 480);
    const put = await fetch(prep.uploadUrl, { method: "PUT", body: png });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ width: 640, height: 480, mime: "image/png" });
    expect((await fetch(prep.uploadUrl, { method: "PUT", body: png })).status).toBe(409);

    const r = await client.callTool({
      name: "create_scene_from_image",
      arguments: { uploadId: prep.uploadId, name: "Crypt", target: "test/motw" },
    });
    expect(r.isError).toBeFalsy();
    expect(calls.map((c) => c.method)).toEqual(["files.uploadFromUrl", "scenes.create"]);
    expect(calls[0].params).toMatchObject({ dir: "worlds/motw/mcp-uploads/scenes", fileName: "Crypt-Map.png", mime: "image/png" });
    expect(calls[0].fetchedBytes).toBe(png.length);
    expect(calls[1].params).toMatchObject({ width: 640, height: 480, background: "worlds/motw/mcp-uploads/scenes/Crypt-Map.png" });

    // The upload is used up and its file deleted.
    expect((await fetch(calls[0].params.url)).status).toBe(404);
    expect(text(await client.callTool({ name: "upload_image", arguments: { uploadId: prep.uploadId } }))).toMatch(/Unknown or expired/);
  });

  it("refuses uploads that are not images or use a wrong key", async () => {
    const prep = json(await client.callTool({ name: "prepare_upload", arguments: { fileName: "notes.png" } }));
    expect((await fetch(prep.uploadUrl.replace(/key=.*/, "key=nope"), { method: "PUT", body: "x" })).status).toBe(404);
    expect((await fetch(prep.uploadUrl, { method: "PUT", body: "hello, not an image" })).status).toBe(415);
    const bad = await client.callTool({ name: "prepare_upload", arguments: { fileName: "script.exe" } });
    expect(bad.isError).toBe(true);
  });

  it("has no localPath parameter in remote mode", async () => {
    const { tools } = await client.listTools();
    const upload = tools.find((t) => t.name === "upload_image")!;
    expect(Object.keys(upload.inputSchema.properties ?? {})).toContain("uploadId");
    expect(Object.keys(upload.inputSchema.properties ?? {})).not.toContain("localPath");
    expect(Object.keys(tools.find((t) => t.name === "get_scene")!.inputSchema.properties ?? {})).toContain("target");
  });
});

describe("matchesTarget", () => {
  const info = { instance: "Test", world: "motw", worldTitle: "Monster of the Week" };
  it("matches instance/world, or a single unambiguous part, ignoring case", () => {
    expect(matchesTarget(info, "test/motw")).toBe(true);
    expect(matchesTarget(info, "TEST/Monster of the Week")).toBe(true);
    expect(matchesTarget(info, "test")).toBe(true);
    expect(matchesTarget(info, "motw")).toBe(true);
    expect(matchesTarget(info, "game/motw")).toBe(false);
    expect(matchesTarget(info, "test/other")).toBe(false);
  });
});
