# Claude Desktop and claude.ai

| App | Local mode | Server mode |
|---|---|---|
| Claude Desktop | ✅ Works (`.mcpb` extension, no Node.js needed) | ⚠️ Works as a custom connector with OAuth sign-in (v0.7.0 and later), or through `mcp-remote`. No image uploads from your computer |
| claude.ai (web, mobile) | ❌ Not possible | ⚠️ Works as a custom connector with OAuth sign-in (v0.7.0 and later). No image uploads from your computer |

## Local mode

1. Download [`foundry-mcp.mcpb`](https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.mcpb).
2. Double-click it, or drag it onto **Settings → Extensions** in Claude Desktop, and click **Install**.
3. Paste your token when asked (see [Local install](../local-install.md)).

To update, download the new `foundry-mcp.mcpb` and install it the same way.

If you have an older `foundry` entry in `claude_desktop_config.json` (from a clone or `npx`), delete it and restart Claude Desktop, or the connector fails to start.

<details>
<summary>Without the extension: <code>claude_desktop_config.json</code></summary>

Needs Node.js 20 or newer. **Settings → Developer → Edit Config**, then:

```json
{
  "mcpServers": {
    "foundry": {
      "command": "npx",
      "args": ["-y", "https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz"],
      "env": { "FOUNDRY_MCP_TOKEN": "your-secret" }
    }
  }
}
```

</details>

## Server mode

Needs a running server, v0.7.0 or later (see [Server install](../server-install.md)).

### Option A: custom connector with OAuth sign-in (recommended)

A custom connector added once works in Claude Desktop, on claude.ai and in the mobile app.

1. **Customize → Connectors → Add custom connector** (on claude.ai or in Claude Desktop).
2. Name `Foundry`, URL `https://mcp.example.com/mcp`. Leave the OAuth client ID and secret empty: Claude registers itself with the server.
3. Click **Connect**. Claude opens the **Connect to Foundry VTT** page on your server. Type the sign-in password (`FOUNDRY_MCP_OAUTH_PASSWORD`, or `FOUNDRY_MCP_TOKEN` if you didn't set one) and click **Approve**.

See [OAuth sign-in](../server-install.md#oauth-sign-in-for-claudeai-and-chatgpt) for how the sign-in works and how to sign everything out.

If you also use the local `.mcpb` extension, turn it off in **Settings → Extensions** so you don't have two Foundry connectors.

### Option B: mcp-remote

Claude Desktop starts [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), a small local proxy that adds the token and talks to the server over HTTPS. Needs Node.js 20 or newer on your computer and the value of `FOUNDRY_MCP_TOKEN` from the server's `/etc/foundry-mcp.env`. Use this with servers older than v0.7.0.

**Settings → Developer → Edit Config** (`claude_desktop_config.json`), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "foundry": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <FOUNDRY_MCP_TOKEN>" }
    }
  }
}
```

The header goes through `AUTH_HEADER` because some systems split arguments at spaces.

### Option C: custom connector with request headers (beta)

Some accounts can add a fixed header to a custom connector instead of signing in: URL `https://mcp.example.com/mcp`, authentication **No sign-in**, **Request headers**: header `authorization`, value `Bearer <FOUNDRY_MCP_TOKEN>`. If you don't see **Request headers**, your account doesn't have the beta; use option A.

### Images

Claude Desktop and claude.ai can't run `curl`, so in server mode they can't send image files from your computer. They can still use images already on the Foundry server. For uploads, use [Claude Code](claude-code.md) or local mode.
