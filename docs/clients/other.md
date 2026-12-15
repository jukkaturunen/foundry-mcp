# Cursor, VS Code and other MCP apps

Any app that supports MCP can use foundry-mcp: local mode needs stdio support, server mode needs Streamable HTTP with a custom header.

## Local mode

Run `npx -y https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz` over stdio with `FOUNDRY_MCP_TOKEN` set (Node.js 20 or newer). See [Local install](../local-install.md).

**Cursor** (`~/.cursor/mcp.json`)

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

**VS Code** (`.vscode/mcp.json`, or *MCP: Add Server* in the command palette)

```json
{
  "servers": {
    "foundry": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz"],
      "env": { "FOUNDRY_MCP_TOKEN": "your-secret" }
    }
  }
}
```

## Server mode

Every client needs the URL `https://mcp.example.com/mcp` and the header `Authorization: Bearer <MCP token>`. See [Server install](../server-install.md).

**Cursor** (`~/.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "foundry": {
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <MCP token>" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "foundry": {
      "type": "http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <MCP token>" }
    }
  }
}
```

An app that only accepts a URL and no headers can use [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) as a local stdio proxy, as shown for [Claude Desktop](claude-desktop.md#option-a-mcp-remote-works-today).
