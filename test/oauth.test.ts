import { createHash, randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { RemoteServer } from "../src/remote.js";

const MCP_TOKEN = "mcp-token-0123456789abcdef";
const BRIDGE_TOKEN = "bridge-token-0123456789abcdef";
const PASSWORD = "correct horse battery staple";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

let server: RemoteServer;
let base: string;

async function start(oauth = true): Promise<void> {
  const uploadDir = join(await mkdtemp(join(tmpdir(), "foundry-mcp-oauth-")), "uploads");
  server = new RemoteServer({
    host: "127.0.0.1",
    port: 0,
    mcpToken: MCP_TOKEN,
    bridgeToken: BRIDGE_TOKEN,
    publicUrl: "http://placeholder",
    uploadDir,
    version: "test",
    log: () => {},
    oauth: oauth ? { password: PASSWORD, signingSecret: MCP_TOKEN } : undefined,
  });
  const port = await server.start();
  base = `http://127.0.0.1:${port}`;
  server.uploads.publicUrl = base;
}

afterEach(async () => {
  await server.stop();
});

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

async function register(body: Record<string, unknown> = { client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK] }) {
  const res = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

function authorizeUrl(clientId: string, challenge: string, extra: Record<string, string> = {}): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st4te",
    scope: "foundry",
    resource: `${base}/mcp`,
    ...extra,
  });
  return `${base}/oauth/authorize?${q}`;
}

/** Opens the consent page and submits it. Returns the redirect Location, or the page. */
async function signIn(clientId: string, challenge: string, password = PASSWORD, extra: Record<string, string> = {}) {
  const page = await fetch(authorizeUrl(clientId, challenge, extra), { redirect: "manual" });
  const html = await page.text();
  const request = /name="request" value="([^"]+)"/.exec(html)?.[1];
  if (!request) return { page: html, status: page.status, location: page.headers.get("location") };
  const res = await fetch(`${base}/oauth/authorize`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ request, password, action: "approve" }),
  });
  return { status: res.status, location: res.headers.get("location"), page: await res.text() };
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function fullFlow() {
  const { body: client } = await register();
  const { verifier, challenge } = pkce();
  const { location } = await signIn(client.client_id, challenge);
  const code = new URL(location!).searchParams.get("code")!;
  const tokens = await tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: CLAUDE_CALLBACK,
    client_id: client.client_id,
    code_verifier: verifier,
    resource: `${base}/mcp`,
  });
  return { client, tokens: tokens.body };
}

async function listTools(token: string) {
  const c = new Client({ name: "test", version: "0" });
  await c.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  const tools = await c.listTools();
  await c.close();
  return tools.tools;
}

describe("OAuth", () => {
  beforeEach(() => start());

  it("answers /mcp without a token with a 401 that points at the metadata", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("serves protected resource and authorization server metadata", async () => {
    const pr = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as any;
    expect(pr.resource).toBe(`${base}/mcp`);
    expect(pr.authorization_servers).toEqual([base]);
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as any;
    expect(as.issuer).toBe(base);
    expect(as.code_challenge_methods_supported).toEqual(["S256"]);
    expect(as.registration_endpoint).toBe(`${base}/oauth/register`);
    expect(as.authorization_response_iss_parameter_supported).toBe(true);
    const oidc = (await (await fetch(`${base}/.well-known/openid-configuration`)).json()) as any;
    expect(oidc.token_endpoint).toBe(`${base}/oauth/token`);
  });

  it("runs the whole flow: register, sign in, token, use /mcp, refresh", async () => {
    const { client, tokens } = await fullFlow();
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.refresh_token).toBeTruthy();
    expect((await listTools(tokens.access_token)).length).toBeGreaterThan(5);

    const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    expect(refreshed.status).toBe(200);
    expect((await listTools(refreshed.body.access_token)).length).toBeGreaterThan(5);

    // Rotated: the old refresh token works only once.
    const again = await tokenRequest({ grant_type: "refresh_token", refresh_token: tokens.refresh_token, client_id: client.client_id });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe("invalid_grant");
  });

  it("returns state and iss with the code", async () => {
    const { body: client } = await register();
    const { location } = await signIn(client.client_id, pkce().challenge);
    const u = new URL(location!);
    expect(`${u.origin}${u.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(u.searchParams.get("state")).toBe("st4te");
    expect(u.searchParams.get("iss")).toBe(base);
  });

  it("declares OAuth in each tool's securitySchemes (for ChatGPT)", async () => {
    const tools = await listTools(MCP_TOKEN);
    for (const t of tools) expect((t as any)._meta?.securitySchemes).toEqual([{ type: "oauth2", scopes: ["foundry"] }]);
  });

  it("keeps accepting the fixed bearer token", async () => {
    expect((await listTools(MCP_TOKEN)).length).toBeGreaterThan(5);
  });

  it("refuses a wrong password", async () => {
    const { body: client } = await register();
    const r = await signIn(client.client_id, pkce().challenge, "wrong password!!");
    expect(r.status).toBe(401);
    expect(r.location).toBeNull();
    expect(r.page).toContain("Wrong password");
  });

  it("refuses a wrong PKCE verifier and a reused code", async () => {
    const { body: client } = await register();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(client.client_id, challenge);
    const code = new URL(location!).searchParams.get("code")!;
    const base_ = { grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, client_id: client.client_id };
    expect((await tokenRequest({ ...base_, code_verifier: pkce().verifier })).body.error).toBe("invalid_grant");
    expect((await tokenRequest({ ...base_, code_verifier: verifier })).status).toBe(200);
    expect((await tokenRequest({ ...base_, code_verifier: verifier })).body.error).toBe("invalid_grant");
  });

  it("refuses redirect URIs that were not registered, except loopback with another port", async () => {
    const { body: client } = await register();
    const r = await signIn(client.client_id, pkce().challenge, PASSWORD, { redirect_uri: "https://evil.example/cb" });
    expect(r.status).toBe(400);
    expect(r.location).toBeNull();

    const { body: native } = await register({ client_name: "Claude Code", redirect_uris: ["http://localhost/callback"] });
    const ok = await signIn(native.client_id, pkce().challenge, PASSWORD, { redirect_uri: "http://localhost:3118/callback" });
    expect(new URL(ok.location!).port).toBe("3118");
  });

  it("refuses to register plain http redirects", async () => {
    const r = await register({ redirect_uris: ["http://example.com/cb"] });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_redirect_uri");
  });

  it("refuses forged or tampered tokens and client ids", async () => {
    const { tokens } = await fullFlow();
    const [body, mac] = tokens.access_token.split(".");
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${body}x.${mac}` } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    // A refresh token is not an access token.
    const res2 = await fetch(`${base}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${tokens.refresh_token}` } });
    expect(res2.status).toBe(401);
    const r = await signIn("bogus.client", pkce().challenge);
    expect(r.status).toBe(400);
  });

  it("supports confidential clients (client_secret_basic)", async () => {
    const { body: client } = await register({ redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: "client_secret_basic" });
    expect(client.client_secret).toBeTruthy();
    const { verifier, challenge } = pkce();
    const { location } = await signIn(client.client_id, challenge);
    const code = new URL(location!).searchParams.get("code")!;
    const call = (secret: string) =>
      fetch(`${base}/oauth/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(secret)}`).toString("base64")}`,
        },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, code_verifier: verifier }),
      });
    expect((await call("wrong")).status).toBe(401);
    expect((await call(client.client_secret)).status).toBe(200);
  });

  it("sends the user back with access_denied when they deny", async () => {
    const { body: client } = await register();
    const page = await (await fetch(authorizeUrl(client.client_id, pkce().challenge))).text();
    const request = /name="request" value="([^"]+)"/.exec(page)![1];
    const res = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request, action: "deny" }),
    });
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("access_denied");
  });
});

describe("OAuth with the MCP SDK client", () => {
  beforeEach(() => start());

  it("discovers, registers, signs in and connects like a real app", async () => {
    const store: any = {};
    let authUrl: URL | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl: "http://localhost:4567/callback",
      clientMetadata: { client_name: "SDK test", redirect_uris: ["http://localhost:4567/callback"], token_endpoint_auth_method: "none" },
      clientInformation: () => store.client,
      saveClientInformation: (c) => void (store.client = c),
      tokens: () => store.tokens,
      saveTokens: (t) => void (store.tokens = t),
      redirectToAuthorization: (u) => void (authUrl = u),
      saveCodeVerifier: (v) => void (store.verifier = v),
      codeVerifier: () => store.verifier,
    };
    const serverUrl = `${base}/mcp`;
    expect(await auth(provider, { serverUrl })).toBe("REDIRECT");

    // The "browser": open the consent page and approve.
    const html = await (await fetch(authUrl!)).text();
    const request = /name="request" value="([^"]+)"/.exec(html)![1];
    const res = await fetch(`${base}/oauth/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ request, password: PASSWORD, action: "approve" }),
    });
    const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
    expect(await auth(provider, { serverUrl, authorizationCode: code })).toBe("AUTHORIZED");

    const c = new Client({ name: "test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(serverUrl), { authProvider: provider }));
    expect((await c.listTools()).tools.length).toBeGreaterThan(5);
    await c.close();
  });
});

describe("OAuth off", () => {
  beforeEach(() => start(false));

  it("has no OAuth endpoints and still takes the bearer token", async () => {
    expect((await fetch(`${base}/.well-known/oauth-authorization-server`)).status).toBe(404);
    expect((await listTools(MCP_TOKEN)).length).toBeGreaterThan(5);
  });
});
