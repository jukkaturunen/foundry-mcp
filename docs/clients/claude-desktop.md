# Claude Desktop and claude.ai

| App | Local mode | Server mode |
|---|---|---|
| Claude Desktop | ✅ Works (`.mcpb` extension, no Node.js needed) | ⚠️ Works through `mcp-remote` (needs Node.js), or a custom connector with request headers if your account has that beta. No image uploads from your computer |
| claude.ai (web, mobile) | ❌ Not possible | 🚧 Planned: needs OAuth sign-in, not implemented yet. Works today only if your account has the request headers beta |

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

Needs a running server (see [Server install](../server-install.md)) and the value of `FOUNDRY_MCP_TOKEN` from the server's `/etc/foundry-mcp.env`.

### Option A: mcp-remote (works today)

Claude Desktop starts [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), a small local proxy that adds the token and talks to the server over HTTPS. Needs Node.js 20 or newer on your computer.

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

The header goes through `AUTH_HEADER` because some systems split arguments at spaces. If you also use the local `.mcpb` extension, turn it off in **Settings → Extensions** so you don't have two Foundry connectors.

### Option B: custom connector with request headers (beta)

Some accounts can add a fixed header to a custom connector. This also makes the connector available on claude.ai and in the mobile app.

1. **Customize → Connectors → Add custom connector**.
2. URL: `https://mcp.example.com/mcp`. Authentication: **No sign-in**.
3. **Request headers**: header `authorization`, value `Bearer <FOUNDRY_MCP_TOKEN>` (include `Bearer ` and the space).

If you don't see **Request headers**, your account doesn't have the beta yet. Use option A.

### Option C: OAuth sign-in (🚧 planned)

The normal way to add a custom connector to claude.ai is OAuth sign-in. foundry-mcp doesn't support OAuth yet; it is planned. When it is done, you will add the URL as a custom connector and sign in, with no token to copy.

### Images

Claude Desktop and claude.ai can't run `curl`, so in server mode they can't send image files from your computer. They can still use images already on the Foundry server. For uploads, use [Claude Code](claude-code.md) or local mode.
