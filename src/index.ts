#!/usr/bin/env node
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { RemoteServer } from "./remote.js";
import { SharedBridge } from "./shared.js";
import { registerTools } from "./tools.js";

const VERSION = "0.7.0";

// Empty or invalid values fall back to the default (an extension may pass "" for an unset option).
function parsePort(value: string | undefined, fallback: number): number {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : fallback;
}

function die(msg: string): never {
  process.stderr.write(`[foundry-mcp] ${msg}\n`);
  process.exit(1);
}

function secret(name: string, what: string): string {
  const value = process.env[name];
  if (!value || value.length < 16) die(`Set ${name} to a secret of at least 16 characters (${what}).`);
  return value;
}

/** Local mode: one MCP client talks to this process over stdio; Foundry connects to 127.0.0.1. */
async function local(): Promise<void> {
  const token = secret("FOUNDRY_MCP_TOKEN", "put the same value in the Foundry module's settings");

  // Several MCP clients may run this server at once. The first one owns the port and the
  // Foundry connection; the others share it, and one of them takes over if the owner exits.
  const bridge = new SharedBridge({
    host: process.env.FOUNDRY_MCP_HOST || "127.0.0.1",
    port: parsePort(process.env.FOUNDRY_MCP_PORT, 37777),
    token,
  });
  void bridge.start();

  const server = new McpServer({ name: "foundry-mcp", version: VERSION });
  registerTools(server, bridge);
  await server.connect(new StdioServerTransport());

  const shutdown = async () => {
    await bridge.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.stdin.on("close", shutdown);
}

/** Remote mode (`foundry-mcp serve`): a long-running HTTP server, e.g. on the Foundry host behind nginx. */
async function remote(): Promise<void> {
  const mcpToken = secret("FOUNDRY_MCP_TOKEN", "MCP clients send it as a Bearer token");
  const bridgeToken = secret("FOUNDRY_MCP_BRIDGE_TOKEN", "put the same value in the Foundry module's settings");
  if (mcpToken === bridgeToken) die("FOUNDRY_MCP_TOKEN and FOUNDRY_MCP_BRIDGE_TOKEN must be different secrets.");
  const publicUrl = process.env.FOUNDRY_MCP_PUBLIC_URL;
  if (!publicUrl || !/^https?:\/\/[^/]+/.test(publicUrl)) {
    die("Set FOUNDRY_MCP_PUBLIC_URL to the address MCP clients and browsers use for this server, e.g. https://mcp.example.com");
  }

  // OAuth sign-in for claude.ai and ChatGPT. On by default; the sign-in page asks for
  // FOUNDRY_MCP_OAUTH_PASSWORD, or FOUNDRY_MCP_TOKEN when that is not set.
  const oauthOff = /^(0|off|false|no)$/i.test(process.env.FOUNDRY_MCP_OAUTH ?? "");
  const password = process.env.FOUNDRY_MCP_OAUTH_PASSWORD || mcpToken;
  if (!oauthOff && password.length < 12) die("FOUNDRY_MCP_OAUTH_PASSWORD must be at least 12 characters.");
  if (!oauthOff && password === bridgeToken) die("FOUNDRY_MCP_OAUTH_PASSWORD must differ from FOUNDRY_MCP_BRIDGE_TOKEN.");
  const oauth = oauthOff ? undefined : { password, signingSecret: process.env.FOUNDRY_MCP_OAUTH_SECRET || mcpToken };

  const server = new RemoteServer({
    host: process.env.FOUNDRY_MCP_HOST || "127.0.0.1",
    port: parsePort(process.env.FOUNDRY_MCP_PORT, 37780),
    mcpToken,
    bridgeToken,
    publicUrl,
    uploadDir: process.env.FOUNDRY_MCP_UPLOAD_DIR || join(tmpdir(), "foundry-mcp-uploads"),
    version: VERSION,
    oauth,
  });
  await server.start();

  const shutdown = async () => {
    await server.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const mode = process.argv[2];
const run = mode === "serve" ? remote : mode === undefined || mode === "stdio" ? local : undefined;
if (!run) die(`Unknown command "${mode}". Use "foundry-mcp" (local, stdio) or "foundry-mcp serve" (remote, HTTP).`);

run().catch((err) => {
  process.stderr.write(`[foundry-mcp] ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
