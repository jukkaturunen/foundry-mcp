import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { NOT_CONNECTED, type FoundryClientInfo, type FoundryConnection } from "./bridge.js";

/** Info a Foundry module reports in remote mode: which Foundry server it runs on, and which world. */
export interface RemoteClientInfo extends FoundryClientInfo {
  /** Name of the Foundry server (instance), e.g. "game" or "test". Defaults to its host name in the module. */
  instance?: string;
}

/** Chooses the Foundry connection a tool call goes to. */
export interface Connections {
  /** True when several Foundry worlds can be connected, so tools take a `target`. */
  readonly multi: boolean;
  /** The connection for this target. Throws when nothing matches or more than one does. */
  pick(target?: string): FoundryConnection;
  /** Everything connected right now. */
  list(): { target: string; info: RemoteClientInfo }[];
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface HubOptions {
  /** Secret the Foundry modules send in their hello. */
  token: string;
  requestTimeoutMs?: number;
  /** How often to ping the modules, so proxies keep the connection open and dead ones are noticed. */
  pingMs?: number;
  log?: (msg: string) => void;
}

const HELLO_TIMEOUT_MS = 5000;
/** Image bytes no longer go over this socket in remote mode, so messages stay small. */
const MAX_PAYLOAD = 16 * 1024 * 1024;

function tokensMatch(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/** One connected Foundry world. */
class WorldConnection implements FoundryConnection {
  private pending = new Map<string, Pending>();
  alive = true;

  constructor(
    readonly ws: WebSocket,
    readonly info: RemoteClientInfo,
    private readonly timeoutMs: number,
  ) {}

  get key(): string {
    return `${this.info.instance ?? "?"}/${this.info.world ?? "?"}`;
  }

  get connected(): boolean {
    return this.ws.readyState === WebSocket.OPEN;
  }

  get clientInfo(): RemoteClientInfo | undefined {
    return this.connected ? this.info : undefined;
  }

  request<T = unknown>(method: string, params: unknown = {}, timeoutMs = this.timeoutMs): Promise<T> {
    if (!this.connected) return Promise.reject(new Error(`Foundry world ${this.key} disconnected.`));
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Foundry (${this.key}) did not answer "${method}" within ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify({ type: "request", id, method, params }), (err) => {
        if (err) this.settle(id, (p) => p.reject(err));
      });
    });
  }

  settle(id: string, fn: (p: Pending) => void): void {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    fn(p);
  }

  rejectAll(err: Error): void {
    for (const id of [...this.pending.keys()]) this.settle(id, (p) => p.reject(err));
  }
}

/**
 * Accepts Foundry modules over WebSocket in remote mode. Unlike the local bridge,
 * several worlds can be connected at once (for example a game server and a test
 * copy of it); each is known by "instance/world". A newer connection for the same
 * instance and world replaces the older one.
 */
export class BridgeHub implements Connections {
  readonly multi = true;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  private readonly worlds = new Map<string, WorldConnection>();
  private readonly pingTimer: NodeJS.Timeout;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: HubOptions) {
    this.log = opts.log ?? ((msg) => process.stderr.write(`[foundry-mcp] ${msg}\n`));
    this.wss.on("connection", (ws) => this.onConnection(ws));
    this.pingTimer = setInterval(() => this.ping(), opts.pingMs ?? 25_000);
    this.pingTimer.unref();
  }

  /** Hand an HTTP upgrade request over to the WebSocket server. */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.wss.emit("connection", ws, req));
  }

  async stop(): Promise<void> {
    clearInterval(this.pingTimer);
    for (const w of this.worlds.values()) w.rejectAll(new Error("Server stopped"));
    for (const ws of this.wss.clients) ws.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }

  list(): { target: string; info: RemoteClientInfo }[] {
    return [...this.worlds.values()].filter((w) => w.connected).map((w) => ({ target: w.key, info: w.info }));
  }

  pick(target?: string): FoundryConnection {
    const all = [...this.worlds.values()].filter((w) => w.connected);
    if (all.length === 0) throw new Error(NOT_CONNECTED);
    const names = all.map((w) => `"${w.key}"`).join(", ");
    if (!target?.trim()) {
      if (all.length === 1) return all[0];
      throw new Error(`Several Foundry worlds are connected: ${names}. Pass target to choose one.`);
    }
    const matches = all.filter((w) => matchesTarget(w.info, target));
    if (matches.length === 1) return matches[0];
    if (matches.length === 0) throw new Error(`No connected Foundry world matches target "${target}". Connected: ${names}.`);
    throw new Error(`Target "${target}" matches several Foundry worlds: ${matches.map((w) => `"${w.key}"`).join(", ")}. Use "instance/world".`);
  }

  private onConnection(ws: WebSocket): void {
    let world: WorldConnection | undefined;
    const helloTimer = setTimeout(() => {
      if (!world) ws.close(4001, "No hello received");
    }, HELLO_TIMEOUT_MS);

    ws.on("pong", () => {
      if (world) world.alive = true;
    });

    ws.on("message", (data: RawData) => {
      let msg: any;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!world) {
        if (msg?.type !== "hello" || typeof msg.token !== "string" || !tokensMatch(msg.token, this.opts.token)) {
          this.log("Rejected a Foundry connection with a missing or wrong token");
          ws.close(4003, "Invalid token");
          return;
        }
        clearTimeout(helloTimer);
        const { type: _t, token: _tok, ...info } = msg as RemoteClientInfo & { type: string; token: string };
        if (!info.world) {
          ws.close(4002, "Hello without a world");
          return;
        }
        info.instance = (typeof info.instance === "string" && info.instance.trim()) || "foundry";
        world = new WorldConnection(ws, info, this.opts.requestTimeoutMs ?? 30_000);
        const old = this.worlds.get(world.key);
        if (old && old.ws !== ws) {
          old.rejectAll(new Error("Foundry connection was replaced by a newer one"));
          old.ws.close(4000, "Replaced by a newer connection");
        }
        this.worlds.set(world.key, world);
        ws.send(JSON.stringify({ type: "welcome" }));
        this.log(`Foundry connected: ${world.key} ("${info.worldTitle ?? info.world}") as ${info.user ?? "?"}`);
        return;
      }
      if (msg?.type === "response" && typeof msg.id === "string") {
        const w = world;
        w.settle(msg.id, (p) => (msg.ok ? p.resolve(msg.result) : p.reject(new Error(String(msg.error)))));
      }
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (!world) return;
      world.rejectAll(new Error("Foundry disconnected before answering"));
      if (this.worlds.get(world.key) === world) {
        this.worlds.delete(world.key);
        this.log(`Foundry disconnected: ${world.key}`);
      }
    });
    ws.on("error", (err) => this.log(`Foundry socket error: ${err.message}`));
  }

  private ping(): void {
    for (const w of this.worlds.values()) {
      if (!w.alive) {
        w.ws.terminate();
        continue;
      }
      w.alive = false;
      if (w.connected) w.ws.ping();
    }
  }
}

/**
 * Does a target name this world? "instance/world" must match both parts; a single
 * name matches the instance, the world id or the world title. Case does not matter.
 */
export function matchesTarget(info: RemoteClientInfo, target: string): boolean {
  const t = norm(target);
  const instance = norm(info.instance);
  const worldNames = [norm(info.world), norm(info.worldTitle)].filter(Boolean);
  const slash = t.indexOf("/");
  if (slash >= 0) {
    const ti = t.slice(0, slash).trim();
    const tw = t.slice(slash + 1).trim();
    return ti === instance && worldNames.includes(tw);
  }
  return t === instance || worldNames.includes(t);
}

/** Wrap a single connection (local mode) so tools can treat both modes alike. */
export function singleConnection(conn: FoundryConnection): Connections {
  return {
    multi: false,
    pick: () => conn,
    list: () => (conn.connected && conn.clientInfo ? [{ target: conn.clientInfo.world ?? "?", info: conn.clientInfo }] : []),
  };
}
