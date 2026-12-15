# Local install

In **local mode** the MCP server runs on your own computer, next to your AI app. The Foundry module in your GM browser tab connects to it at `ws://127.0.0.1:37777`. This is the simplest setup: nothing to install on your Foundry server except the module, and image tools can read files straight from your computer.

```
AI app ──stdio──> foundry-mcp server ──WebSocket──> MCP Bridge for Foundry ──> Foundry
(your computer)   (your computer, 127.0.0.1)        (GM's browser tab)         (your Foundry server)
```

Use local mode when the AI app and the GM browser are on the same computer. To use Foundry from several computers, from a browser-only AI app, or with several Foundry servers at once, see [Server install](server-install.md) instead.

## 1. Choose a token

Any secret of at least 16 characters, for example from `openssl rand -hex 24` or a password manager. You put the same value in your AI app and in Foundry.

## 2. Install the Foundry module

Install **MCP Bridge for Foundry** on your Foundry server and enable it in your world. See [Foundry module](foundry-module.md#install).

## 3. Add the server to your AI app

| App | Guide |
|---|---|
| Claude Desktop | [Claude Desktop: local mode](clients/claude-desktop.md#local-mode) (no Node.js needed) |
| Claude Code | [Claude Code: local mode](clients/claude-code.md#local-mode) |
| Gemini CLI | [Gemini: local mode](clients/gemini.md#local-mode) |
| Grok Build (formerly Cursor) | [Grok Build: local mode](clients/grok-build.md#local-mode) |
| VS Code, others | [Other apps: local mode](clients/other.md#local-mode) |

ChatGPT and the claude.ai website can't run a server on your computer; they need [server mode](server-install.md).

Every app runs the same server: `npx -y https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz` with `FOUNDRY_MCP_TOKEN` set (Node.js 20 or newer). Optional environment variables: `FOUNDRY_MCP_PORT` (default `37777`) and `FOUNDRY_MCP_HOST` (default `127.0.0.1`).

## 4. Connect Foundry

Open your world as a GM in a browser **on the same computer**. In **Configure Settings → MCP Bridge for Foundry**, paste the same token. Keep the server address as `ws://127.0.0.1:37777`. You should see "connected to the MCP server".

If the browser asks whether the site may access apps or devices on your local network, allow it. Chrome, Edge and Firefox allow a page served over HTTPS to connect to `ws://127.0.0.1`. Safari may block it.

Then ask your AI app to run `foundry_status`.

## Several AI apps at once

You can add the server to several apps (for example Claude Desktop and Claude Code) with the same token and port. The first one to start listens on the port and holds the Foundry connection; the others connect to it and send their requests through it. If the first one exits, another takes over and the Foundry module reconnects within a few seconds. `foundry_status` shows `serverRole`: `owner` or `peer`.

## Updating

- **Claude Desktop**: install the new `foundry-mcp.mcpb` the same way as the first time.
- **Apps that use `npx`**: `npx` caches the server. If a new release doesn't show up, run `rm -rf ~/.npm/_npx` and restart the app.
- **Foundry module**: update it in **Add-on Modules**.

**Moving from a local clone?** Remove the old entry first: `claude mcp remove foundry --scope user` for Claude Code, and delete the `foundry` entry from `claude_desktop_config.json` for Claude Desktop, then restart it. An old entry pointing at a clone's `dist/index.js` makes Claude Desktop fail to start the connector.
