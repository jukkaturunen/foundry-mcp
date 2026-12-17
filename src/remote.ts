import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { BridgeHub } from "./hub.js";
import { OAuthServer } from "./oauth.js";
import { registerTools } from "./tools.js";
import { UploadStore } from "./uploads.js";

export interface RemoteOptions {
  host: string;
  port: number;
  /** Bearer token MCP clients send in the Authorization header. */
  mcpToken: string;
  /** Secret the Foundry modules send when they connect to /bridge. */
  bridgeToken: string;
  /** Public https URL of this server, used in upload and download links. */
  publicUrl: string;
  uploadDir: string;
  version: string;
  /**
   * OAuth sign-in for apps that can't send a fixed Bearer token (claude.ai, ChatGPT).
   * Omit to turn OAuth off. The fixed Bearer token keeps working either way.
   */
  oauth?: { password: string; signingSecret: string };
  log?: (msg: string) => void;
}

function bearer(req: IncomingMessage): string | undefined {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "");
  return m ? m[1].trim() : undefined;
}

function tokenEquals(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/**
 * Remote mode: one long-running server (for example next to Foundry on a VPS)
 * that any MCP client can reach over Streamable HTTP at /mcp, and that the
 * Foundry modules connect to over WebSocket at /bridge. Images are sent over
 * HTTP to /uploads and fetched by the module from /files.
 */
export class RemoteServer {
  readonly hub: BridgeHub;
  readonly uploads: UploadStore;
  readonly oauth?: OAuthServer;
  private http?: Server;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: RemoteOptions) {
    this.log = opts.log ?? ((msg) => process.stderr.write(`[foundry-mcp] ${msg}\n`));
    this.hub = new BridgeHub({ token: opts.bridgeToken, log: this.log });
    this.uploads = new UploadStore({ dir: opts.uploadDir, publicUrl: opts.publicUrl });
    if (opts.oauth) {
      this.oauth = new OAuthServer({ ...opts.oauth, publicUrl: () => this.uploads.publicUrl, log: this.log });
    }
  }

  /** Start listening. Resolves with the actual port. */
  async start(): Promise<number> {
    await this.uploads.init();
    const http = createServer((req, res) => {
      this.onRequest(req, res).catch((err) => {
        this.log(`Request failed: ${err instanceof Error ? err.message : String(err)}`);
        if (!res.headersSent) send(res, 500, { error: "Internal error" });
        else res.end();
      });
    });
    http.on("upgrade", (req, socket, head) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (path !== "/bridge") {
        socket.destroy();
        return;
      }
      this.hub.handleUpgrade(req, socket, head);
    });
    this.http = http;
    return new Promise((resolve, reject) => {
      http.once("error", reject);
      http.listen(this.opts.port, this.opts.host, () => {
        http.off("error", reject);
        const addr = http.address();
        const port = typeof addr === "object" && addr ? addr.port : this.opts.port;
        this.log(`Remote mode: MCP at ${this.opts.publicUrl}/mcp, Foundry modules connect to ${this.opts.publicUrl.replace(/^http/, "ws")}/bridge (listening on ${this.opts.host}:${port}), OAuth sign-in ${this.oauth ? "on" : "off"}`);
        resolve(port);
      });
    });
  }

  async stop(): Promise<void> {
    await this.hub.stop();
    await this.uploads.stop();
    const http = this.http;
    if (!http) return;
    http.closeAllConnections?.();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://x");

    if (url.pathname === "/healthz") return send(res, 200, { ok: true });

    if (await this.uploads.handle(req, res, url)) return;

    if (this.oauth && (await this.oauth.handle(req, res, url))) return;

    if (url.pathname !== "/mcp") return send(res, 404, { error: "Not found" });

    const token = bearer(req);
    const ok = !!token && (tokenEquals(token, this.opts.mcpToken) || !!this.oauth?.checkAccessToken(token));
    if (!ok) {
      const challenge = this.oauth ? this.oauth.challenge(token ? "invalid_token" : undefined) : 'Bearer realm="foundry-mcp"';
      return send(res, 401, { error: "Missing or wrong bearer token" }, { "WWW-Authenticate": challenge });
    }

    // Stateless: a fresh MCP server per request. The state that matters (the
    // Foundry connections and uploads) lives in this process and is shared.
    const server = new McpServer({ name: "foundry-mcp", version: this.opts.version });
    registerTools(server, this.hub, {
      uploads: this.uploads,
      // ChatGPT reads each tool's auth policy from _meta.securitySchemes; the fixed
      // Bearer token still works for clients that send it.
      toolMeta: this.oauth ? { securitySchemes: [{ type: "oauth2", scopes: ["foundry"] }] } : undefined,
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }
}
