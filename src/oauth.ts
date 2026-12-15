import { createHmac, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * A small OAuth 2.1 authorization server built into remote mode, so that apps
 * that can only connect with OAuth (claude.ai, Claude Desktop and mobile
 * custom connectors, ChatGPT) can use foundry-mcp.
 *
 * There is one user: whoever knows the sign-in password (FOUNDRY_MCP_OAUTH_PASSWORD,
 * or FOUNDRY_MCP_TOKEN when that is not set). The flow is the one the MCP
 * authorization spec describes: protected resource metadata (RFC 9728),
 * authorization server metadata (RFC 8414), dynamic client registration
 * (RFC 7591), authorization code + PKCE S256, refresh tokens with rotation,
 * resource indicators (RFC 8707) and the `iss` response parameter (RFC 9207).
 *
 * Nothing is stored on disk. Client ids, authorization codes and tokens are
 * HMAC-signed, so they survive a restart; changing the signing secret
 * (FOUNDRY_MCP_OAUTH_SECRET, or FOUNDRY_MCP_TOKEN when that is not set)
 * signs everyone out. Used codes and refresh tokens are remembered in memory
 * until they expire, so each works only once.
 */

export interface OAuthOptions {
  /** Secret that signs client ids, codes and tokens. */
  signingSecret: string;
  /** What the user types on the sign-in page. */
  password: string;
  /** Public base URL of this server (the issuer), e.g. https://mcp.example.com. */
  publicUrl: () => string;
  log?: (msg: string) => void;
  /** Seconds. */
  accessTokenTtl?: number;
  refreshTokenTtl?: number;
}

const CODE_TTL = 5 * 60;
const SCOPE = "foundry";
const SCOPES_SUPPORTED = [SCOPE, "offline_access"];
const MAX_BODY = 64 * 1024;

type Kind = "client" | "code" | "access" | "refresh" | "request";
interface Signed {
  k: Kind;
  /** Expiry, seconds since epoch. 0 = never. */
  exp: number;
  [key: string]: unknown;
}

interface ClientInfo {
  redirect_uris: string[];
  client_name?: string;
  token_endpoint_auth_method: "none" | "client_secret_post" | "client_secret_basic";
}

const now = () => Math.floor(Date.now() / 1000);
const b64 = (buf: Buffer) => buf.toString("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function isLoopback(u: URL): boolean {
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]");
}

/** https anywhere, or http on a loopback address (native apps such as Claude Code, RFC 8252). */
function redirectUriAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  return u.protocol === "https:" || isLoopback(u);
}

/** Exact match, except that the port of a loopback redirect may differ (RFC 8252 section 7.3). */
function redirectUriMatches(registered: string, given: string): boolean {
  if (registered === given) return true;
  try {
    const r = new URL(registered);
    const g = new URL(given);
    if (!isLoopback(r) || !isLoopback(g)) return false;
    return r.hostname === g.hostname && r.pathname === g.pathname && r.search === g.search;
  } catch {
    return false;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new OAuthError("invalid_request", "Request body too large", 413);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const body = await readBody(req);
  const type = (req.headers["content-type"] ?? "").toLowerCase();
  if (type.startsWith("application/json")) {
    const params = new URLSearchParams();
    try {
      for (const [k, v] of Object.entries(JSON.parse(body) as Record<string, unknown>)) {
        if (typeof v === "string") params.set(k, v);
      }
    } catch {
      throw new OAuthError("invalid_request", "Body is not valid JSON");
    }
    return params;
  }
  return new URLSearchParams(body);
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
};

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS, ...headers });
  res.end(JSON.stringify(body));
}

export class OAuthServer {
  private readonly key: Buffer;
  private readonly accessTtl: number;
  private readonly refreshTtl: number;
  /** Ids of codes and refresh tokens already used, with their expiry. */
  private readonly used = new Map<string, number>();
  /** Failed sign-ins in the current minute, to slow down guessing. */
  private failures: { minute: number; count: number } = { minute: 0, count: 0 };
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: OAuthOptions) {
    this.key = createHmac("sha256", opts.signingSecret).update("foundry-mcp oauth v1").digest();
    this.accessTtl = opts.accessTokenTtl ?? 60 * 60;
    this.refreshTtl = opts.refreshTokenTtl ?? 30 * 24 * 60 * 60;
    this.log = opts.log ?? (() => {});
  }

  get issuer(): string {
    return this.opts.publicUrl().replace(/\/+$/, "");
  }

  /** The MCP endpoint, which is the protected resource. */
  get resource(): string {
    return `${this.issuer}/mcp`;
  }

  get resourceMetadataUrl(): string {
    return `${this.issuer}/.well-known/oauth-protected-resource/mcp`;
  }

  /** WWW-Authenticate value for a 401 on /mcp. */
  challenge(error?: string): string {
    const parts = [`resource_metadata="${this.resourceMetadataUrl}"`, `scope="${SCOPE}"`];
    if (error) parts.unshift(`error="${error}"`);
    return `Bearer ${parts.join(", ")}`;
  }

  // --- signing --------------------------------------------------------------

  private sign(payload: Signed): string {
    const body = b64(Buffer.from(JSON.stringify(payload)));
    const mac = b64(createHmac("sha256", this.key).update(`${payload.k}.${body}`).digest());
    return `${body}.${mac}`;
  }

  private verify<T extends Signed>(token: string | null | undefined, kind: Kind): T | undefined {
    if (!token) return undefined;
    const dot = token.indexOf(".");
    if (dot < 1) return undefined;
    const body = token.slice(0, dot);
    const want = b64(createHmac("sha256", this.key).update(`${kind}.${body}`).digest());
    if (!safeEqual(token.slice(dot + 1), want)) return undefined;
    let payload: T;
    try {
      payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T;
    } catch {
      return undefined;
    }
    if (payload.k !== kind) return undefined;
    if (payload.exp && payload.exp < now()) return undefined;
    return payload;
  }

  /** Marks a one-time id as used. Returns false if it already was. */
  private useOnce(id: string, exp: number): boolean {
    const t = now();
    for (const [k, e] of this.used) if (e < t) this.used.delete(k);
    if (this.used.has(id)) return false;
    this.used.set(id, exp);
    return true;
  }

  private clientSecret(clientId: string): string {
    return b64(createHmac("sha256", this.key).update(`secret.${clientId}`).digest());
  }

  private client(clientId: string | null): ClientInfo {
    const c = this.verify<Signed & { c: ClientInfo }>(clientId, "client");
    if (!c) throw new OAuthError("invalid_client", "Unknown client. Remove the connector and add it again.", 401);
    return c.c;
  }

  /** Accepts the MCP endpoint URL with or without a trailing slash, or the bare server URL. */
  private resourceOk(resource: string | null): boolean {
    if (!resource) return true;
    const r = resource.replace(/\/+$/, "");
    return r === this.resource || r === this.issuer;
  }

  /** True if this is a valid access token for /mcp. */
  checkAccessToken(token: string): boolean {
    const t = this.verify<Signed & { aud: string }>(token, "access");
    return !!t && t.aud === this.resource;
  }

  // --- HTTP -----------------------------------------------------------------

  /** Handles OAuth paths. Returns false if the request is not for this module. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    const routes: Record<string, () => Promise<void> | void> = {
      "/.well-known/oauth-protected-resource": () => this.protectedResource(res),
      "/.well-known/oauth-protected-resource/mcp": () => this.protectedResource(res),
      "/.well-known/oauth-authorization-server": () => this.serverMetadata(res),
      "/.well-known/oauth-authorization-server/mcp": () => this.serverMetadata(res),
      "/.well-known/openid-configuration": () => this.serverMetadata(res),
      "/.well-known/openid-configuration/mcp": () => this.serverMetadata(res),
      "/mcp/.well-known/openid-configuration": () => this.serverMetadata(res),
      "/oauth/register": () => this.register(req, res),
      "/oauth/authorize": () => this.authorize(req, res, url),
      "/oauth/token": () => this.token(req, res),
    };
    const route = routes[p];
    if (!route) return false;
    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return true;
    }
    try {
      await route();
    } catch (err) {
      if (err instanceof OAuthError) {
        json(res, err.status, { error: err.code, error_description: err.message });
      } else {
        throw err;
      }
    }
    return true;
  }

  private protectedResource(res: ServerResponse): void {
    json(res, 200, {
      resource: this.resource,
      authorization_servers: [this.issuer],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "Foundry VTT (foundry-mcp)",
    });
  }

  private serverMetadata(res: ServerResponse): void {
    const i = this.issuer;
    json(res, 200, {
      issuer: i,
      authorization_endpoint: `${i}/oauth/authorize`,
      token_endpoint: `${i}/oauth/token`,
      registration_endpoint: `${i}/oauth/register`,
      scopes_supported: SCOPES_SUPPORTED,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  }

  /** Dynamic client registration (RFC 7591). The client id itself carries the registration, signed. */
  private async register(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") throw new OAuthError("invalid_request", "Use POST", 405);
    let meta: Record<string, unknown>;
    try {
      meta = JSON.parse(await readBody(req)) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof OAuthError) throw err;
      throw new OAuthError("invalid_client_metadata", "Body is not valid JSON");
    }
    const uris = meta.redirect_uris;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === "string")) {
      throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a list of URLs");
    }
    const bad = (uris as string[]).find((u) => !redirectUriAllowed(u) || u.length > 500);
    if (bad) throw new OAuthError("invalid_redirect_uri", `Redirect URI must be https or http on localhost: ${bad}`);

    const grantTypes = Array.isArray(meta.grant_types) ? meta.grant_types : ["authorization_code"];
    if (grantTypes.some((g) => g !== "authorization_code" && g !== "refresh_token")) {
      throw new OAuthError("invalid_client_metadata", "Only authorization_code and refresh_token grants are supported");
    }
    const method = (meta.token_endpoint_auth_method ?? "none") as string;
    if (method !== "none" && method !== "client_secret_post" && method !== "client_secret_basic") {
      throw new OAuthError("invalid_client_metadata", `Unsupported token_endpoint_auth_method ${method}`);
    }
    const name = typeof meta.client_name === "string" ? meta.client_name.slice(0, 100) : undefined;
    const info: ClientInfo = { redirect_uris: uris as string[], token_endpoint_auth_method: method };
    if (name) info.client_name = name;

    const issuedAt = now();
    const clientId = this.sign({ k: "client", exp: 0, c: info, iat: issuedAt });
    const out: Record<string, unknown> = {
      client_id: clientId,
      client_id_issued_at: issuedAt,
      redirect_uris: info.redirect_uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: method,
      scope: SCOPES_SUPPORTED.join(" "),
    };
    if (name) out.client_name = name;
    if (method !== "none") {
      out.client_secret = this.clientSecret(clientId);
      out.client_secret_expires_at = 0;
    }
    this.log(`OAuth: registered client "${name ?? "unnamed"}" for ${info.redirect_uris.map((u) => new URL(u).host).join(", ")}`);
    json(res, 201, out);
  }

  /** Redirects back to the client with the given parameters plus `iss`. */
  private redirect(res: ServerResponse, redirectUri: string, params: Record<string, string | undefined>): void {
    const u = new URL(redirectUri);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
    u.searchParams.set("iss", this.issuer);
    res.writeHead(302, { Location: u.toString(), "Cache-Control": "no-store" });
    res.end();
  }

  private async authorize(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    if (req.method === "POST") return this.approve(req, res);
    if (req.method !== "GET") throw new OAuthError("invalid_request", "Use GET or POST", 405);

    const q = url.searchParams;
    const clientId = q.get("client_id");
    const redirectUri = q.get("redirect_uri");
    let client: ClientInfo;
    try {
      client = this.client(clientId);
    } catch {
      return this.page(res, 400, "Unknown app", "<p>This app is not registered with this server. Remove the connector in the app and add it again.</p>");
    }
    const registered = redirectUri
      ? client.redirect_uris.find((r) => redirectUriMatches(r, redirectUri))
      : client.redirect_uris.length === 1
        ? client.redirect_uris[0]
        : undefined;
    if (!registered) {
      return this.page(res, 400, "Wrong redirect address", "<p>The app asked to be sent back to an address it did not register.</p>");
    }
    const back = redirectUri ?? registered;
    const state = q.get("state") ?? undefined;
    const fail = (error: string, description: string) =>
      this.redirect(res, back, { error, error_description: description, state });

    if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
    const challenge = q.get("code_challenge");
    if (!challenge || q.get("code_challenge_method") !== "S256") {
      return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
    }
    const resource = q.get("resource");
    if (!this.resourceOk(resource)) return fail("invalid_target", `Unknown resource ${resource}`);

    // Everything the approval needs, signed so the form can't be tampered with.
    const request = this.sign({
      k: "request",
      exp: now() + 15 * 60,
      cid: clientId,
      ru: back,
      st: state,
      cc: challenge,
      sc: q.get("scope") ?? SCOPE,
    });
    this.consent(res, client, back, request);
  }

  private consent(res: ServerResponse, client: ClientInfo, redirectUri: string, request: string, error?: string): void {
    const target = new URL(redirectUri);
    const appName = client.client_name ? escapeHtml(client.client_name) : "An app";
    const loopback = isLoopback(target)
      ? `<p class="warn">This app runs on your own computer (it returns to <b>${escapeHtml(target.host)}</b>). Only continue if you just started the sign-in yourself.</p>`
      : "";
    this.page(
      res,
      error ? 401 : 200,
      "Connect to Foundry VTT",
      `<p><b>${appName}</b> wants to use the Foundry worlds connected to <b>${escapeHtml(new URL(this.issuer).host)}</b>:
       read and change scenes, journals, folders and images.</p>
       <p>After you approve, you will be sent back to <b>${escapeHtml(target.host)}</b>.</p>
       ${loopback}
       ${error ? `<p class="err">${escapeHtml(error)}</p>` : ""}
       <form method="post" action="/oauth/authorize">
         <input type="hidden" name="request" value="${escapeHtml(request)}">
         <label>Password<br><input type="password" name="password" autocomplete="current-password" autofocus required></label>
         <div class="buttons">
           <button type="submit" name="action" value="approve">Approve</button>
           <button type="submit" name="action" value="deny" formnovalidate class="secondary">Deny</button>
         </div>
       </form>`,
    );
  }

  private page(res: ServerResponse, status: number, title: string, body: string): void {
    res.writeHead(status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    res.end(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body{font-family:system-ui,sans-serif;background:#f4f1ea;color:#222;display:flex;justify-content:center;padding:3rem 1rem;margin:0}
main{background:#fff;max-width:26rem;width:100%;padding:1.5rem 2rem;border-radius:8px;box-shadow:0 1px 4px rgba(0,0,0,.15)}
h1{font-size:1.3rem;margin-top:0}input[type=password]{width:100%;box-sizing:border-box;padding:.5rem;font-size:1rem;margin-top:.25rem}
.buttons{display:flex;gap:.5rem;margin-top:1rem}button{padding:.5rem 1rem;font-size:1rem;border:0;border-radius:4px;background:#7a3b10;color:#fff;cursor:pointer}
button.secondary{background:#ddd;color:#222}.err{color:#b00020}.warn{background:#fff4d6;padding:.5rem;border-radius:4px}
</style></head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`);
  }

  private async approve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await readForm(req);
    const r = this.verify<Signed & { cid: string; ru: string; st?: string; cc: string; sc: string }>(form.get("request"), "request");
    if (!r) return this.page(res, 400, "Sign-in expired", "<p>This sign-in page has expired. Start connecting again from the app.</p>");
    const client = this.client(r.cid);

    if (form.get("action") === "deny") {
      return this.redirect(res, r.ru, { error: "access_denied", error_description: "The user denied access", state: r.st });
    }

    const minute = Math.floor(Date.now() / 60_000);
    if (this.failures.minute !== minute) this.failures = { minute, count: 0 };
    if (this.failures.count >= 10) {
      return this.consent(res, client, r.ru, form.get("request")!, "Too many wrong passwords. Wait a minute and try again.");
    }
    if (!safeEqual(form.get("password") ?? "", this.opts.password)) {
      this.failures.count++;
      this.log("OAuth: wrong password on the sign-in page");
      await new Promise((resolve) => setTimeout(resolve, 500));
      return this.consent(res, client, r.ru, form.get("request")!, "Wrong password.");
    }

    const code = this.sign({
      k: "code",
      exp: now() + CODE_TTL,
      jti: b64(randomBytes(12)),
      cid: r.cid,
      ru: r.ru,
      cc: r.cc,
      sc: r.sc,
    });
    this.log(`OAuth: approved "${client.client_name ?? "unnamed"}"`);
    this.redirect(res, r.ru, { code, state: r.st });
  }

  /** Client authentication at the token endpoint. Returns the client id. */
  private authenticateClient(req: IncomingMessage, form: URLSearchParams): string {
    let clientId = form.get("client_id");
    let secret = form.get("client_secret");
    const basic = /^Basic\s+(.+)$/i.exec(req.headers.authorization ?? "");
    if (basic) {
      const decoded = Buffer.from(basic[1], "base64").toString("utf8");
      const i = decoded.indexOf(":");
      if (i > 0) {
        try {
          clientId = decodeURIComponent(decoded.slice(0, i));
          secret = decodeURIComponent(decoded.slice(i + 1));
        } catch {
          throw new OAuthError("invalid_client", "Malformed Basic authorization", 401);
        }
      }
    }
    if (!clientId) throw new OAuthError("invalid_client", "client_id is missing", 401);
    const client = this.client(clientId);
    if (client.token_endpoint_auth_method !== "none") {
      if (!secret || !safeEqual(secret, this.clientSecret(clientId))) {
        throw new OAuthError("invalid_client", "Wrong client secret", 401);
      }
    }
    return clientId;
  }

  private async token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== "POST") throw new OAuthError("invalid_request", "Use POST", 405);
    const form = await readForm(req);
    const clientId = this.authenticateClient(req, form);
    if (!this.resourceOk(form.get("resource"))) throw new OAuthError("invalid_target", "Unknown resource");

    const grant = form.get("grant_type");
    let scope: string;
    if (grant === "authorization_code") {
      const c = this.verify<Signed & { jti: string; cid: string; ru: string; cc: string; sc: string }>(form.get("code"), "code");
      if (!c || c.cid !== clientId) throw new OAuthError("invalid_grant", "Invalid or expired code");
      const redirectUri = form.get("redirect_uri");
      if (redirectUri && redirectUri !== c.ru) throw new OAuthError("invalid_grant", "redirect_uri does not match");
      const verifier = form.get("code_verifier") ?? "";
      if (!safeEqual(b64(createHash("sha256").update(verifier).digest()), c.cc)) {
        throw new OAuthError("invalid_grant", "PKCE code_verifier does not match");
      }
      if (!this.useOnce(`code:${c.jti}`, c.exp)) throw new OAuthError("invalid_grant", "Code was already used");
      scope = c.sc;
    } else if (grant === "refresh_token") {
      const t = this.verify<Signed & { jti: string; cid: string; sc: string }>(form.get("refresh_token"), "refresh");
      if (!t || t.cid !== clientId) throw new OAuthError("invalid_grant", "Invalid or expired refresh token");
      if (!this.useOnce(`refresh:${t.jti}`, t.exp)) throw new OAuthError("invalid_grant", "Refresh token was already used");
      scope = t.sc;
    } else {
      throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token");
    }

    const t = now();
    const access = this.sign({ k: "access", exp: t + this.accessTtl, jti: b64(randomBytes(9)), aud: this.resource });
    const refresh = this.sign({ k: "refresh", exp: t + this.refreshTtl, jti: b64(randomBytes(12)), cid: clientId, sc: scope });
    json(res, 200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: this.accessTtl,
      refresh_token: refresh,
      scope,
    });
  }
}
