# Gemini

| App | Local mode | Server mode |
|---|---|---|
| Gemini CLI (`gemini`) | ✅ Works | ✅ Works, including image uploads |
| Antigravity CLI (`agy`) | ✅ Works | ✅ Works, including image uploads |
| Gemini app (gemini.google.com) | ❌ Not possible | ❌ Not available outside the US. 🚧 Will be tested when it is |

Google replaced Gemini CLI with Antigravity CLI for free and Google One accounts in June 2026. If your terminal command is `agy`, follow the Antigravity sections; the config file is different.

## Local mode

Needs Node.js 20 or newer and your token (see [Local install](../local-install.md)).

### Gemini CLI

Add this to `~/.gemini/settings.json` (create the file if it doesn't exist):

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

### Antigravity CLI

```sh
agy mcp add -e FOUNDRY_MCP_TOKEN=your-secret foundry -- npx -y https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz
```

Or the same JSON as above in `~/.gemini/config/mcp_config.json`.

## Server mode

Needs a running server (see [Server install](../server-install.md)) and the value of `FOUNDRY_MCP_TOKEN` from the server's `/etc/foundry-mcp.env`.

### Gemini CLI

```sh
gemini mcp add -s user -t http -H "Authorization: Bearer <FOUNDRY_MCP_TOKEN>" foundry https://mcp.example.com/mcp
```

Or in `~/.gemini/settings.json` (note `httpUrl`, not `url`):

```json
{
  "mcpServers": {
    "foundry": {
      "httpUrl": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <FOUNDRY_MCP_TOKEN>" }
    }
  }
}
```

### Antigravity CLI

```sh
agy mcp add --type http -H "Authorization: Bearer <FOUNDRY_MCP_TOKEN>" foundry https://mcp.example.com/mcp
```

Or in `~/.gemini/config/mcp_config.json` (note `serverUrl`):

```json
{
  "mcpServers": {
    "foundry": {
      "serverUrl": "https://mcp.example.com/mcp",
      "headers": { "Authorization": "Bearer <FOUNDRY_MCP_TOKEN>" }
    }
  }
}
```

## Check the connection

Run `/mcp` in the CLI (or `gemini mcp list` / `agy mcp list` in the shell), then ask it to run `foundry_status`. Gemini CLI asks before each tool call by default. In an untrusted folder, Gemini CLI doesn't start local servers; run `gemini trust` there.

## Gemini app (gemini.google.com)

The Gemini app can add a remote MCP server as a custom app (**Settings → Connected apps → Add a custom app**), but only for personal accounts in the US, in English. It is not available in other countries yet. 🚧 When it is, we will test which authentication it accepts and add instructions here. It can't run `curl`, so image uploads from your computer won't work there in server mode.
