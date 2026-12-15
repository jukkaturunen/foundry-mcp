# Grok Build (formerly Cursor)

Cursor was renamed **Grok Build** in November 2026. The editor still reads MCP servers from `~/.cursor/mcp.json`; the terminal app `grok` has its own config in `~/.grok/config.toml`.

| App | Local mode | Server mode |
|---|---|---|
| Grok Build editor | ✅ Works | ✅ Works, including image uploads |
| Grok Build terminal (`grok`) | ✅ Works | ✅ Works, including image uploads |

## Local mode

Needs Node.js 20 or newer and your token (see [Local install](../local-install.md)).

**Editor** (`~/.cursor/mcp.json`)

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

**Terminal** (`~/.grok/config.toml`)

```toml
[mcp_servers.foundry]
command = "npx"
args = ["-y", "https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz"]
env = { FOUNDRY_MCP_TOKEN = "your-secret" }
```

## Server mode

Needs a running server (see [Server install](../server-install.md)) and the value of `FOUNDRY_MCP_TOKEN` from the server's `/etc/foundry-mcp.env`.

**Editor** (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "foundry": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <FOUNDRY_MCP_TOKEN>" }
    }
  }
}
```

**Terminal**

```sh
grok mcp add --transport http foundry https://mcp.example.com/mcp \
  --header "Authorization: Bearer <FOUNDRY_MCP_TOKEN>"
```

Check with `grok mcp list` or `grok mcp doctor foundry`, then ask it to run `foundry_status`.
