# foundry-mcp

An [MCP](https://modelcontextprotocol.io) server for [Foundry VTT](https://foundryvtt.com) v14. It lets an AI assistant (Claude, ChatGPT, Gemini, …) read and edit your Foundry world: scenes, journal entries, folders, and images from your computer as scene backgrounds or journal pages.

## How it works

Foundry has no external API, so this project has two parts:

- **The MCP server**, which your AI app talks to. It runs either on your own computer (**local mode**) or on your Foundry server (**server mode**).
- **The Foundry module** *MCP Bridge for Foundry*, which runs in a GM's browser tab, connects to the server and makes the changes with the GM's permissions. A world can be used only while it is open in a browser as a GM.

| | Local mode | Server mode |
|---|---|---|
| Where the MCP server runs | Your computer, started by your AI app | Any server with HTTPS, behind nginx: the Foundry VPS or another one |
| Setup | Easy: nothing to install on the server except the module | Needs a subdomain, nginx and systemd |
| AI app and GM browser | Same computer | Anywhere |
| Several Foundry servers at once | No | Yes, e.g. a game server and a test copy |
| Images from your computer | Any app | Apps that can run `curl` |
| Guide | **[Local install](docs/local-install.md)** | **[Server install](docs/server-install.md)** |

## Which AI apps work

✅ works · ⚠️ works with limits · 🚧 planned · ❌ not possible

| AI app | Local mode | Server mode | Guide |
|---|---|---|---|
| Claude Code | ✅ | ✅ | [Claude Code](docs/clients/claude-code.md) |
| Claude Desktop | ✅ `.mcpb` extension | ⚠️ custom connector with OAuth sign-in, no image uploads | [Claude Desktop](docs/clients/claude-desktop.md) |
| claude.ai (web, mobile) | ❌ | ⚠️ custom connector with OAuth sign-in, no image uploads | [Claude Desktop and claude.ai](docs/clients/claude-desktop.md#server-mode) |
| ChatGPT | ❌ | ⚠️ custom MCP server with OAuth sign-in, no image uploads; depends on your plan | [ChatGPT](docs/clients/chatgpt.md) |
| Gemini CLI / Antigravity CLI | ✅ | ✅ | [Gemini](docs/clients/gemini.md) |
| Gemini app (gemini.google.com) | ❌ | ❌ US only for now | [Gemini](docs/clients/gemini.md#gemini-app-geminigooglecom) |
| Grok Build (formerly Cursor) | ✅ | ✅ | [Grok Build](docs/clients/grok-build.md) |
| VS Code, others | ✅ | ✅ | [Other apps](docs/clients/other.md) |

In server mode, apps that can send a fixed token use `FOUNDRY_MCP_TOKEN`; apps that only support sign-in (claude.ai, Claude Desktop connectors, ChatGPT) use the server's built-in [OAuth sign-in](docs/server-install.md#oauth-sign-in-for-claudeai-and-chatgpt) (v0.7.0 and later).

## Quick start (local mode, Claude Desktop)

1. In Foundry, **Add-on Modules → Install Module**, paste `https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/module.json`, and enable **MCP Bridge for Foundry** in your world.
2. Pick a token of at least 16 characters, e.g. `openssl rand -hex 24`.
3. Download [`foundry-mcp.mcpb`](https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.mcpb), double-click it to install it in Claude Desktop, and paste the token.
4. Open the world as a GM in a browser on the same computer, and paste the same token in **Configure Settings → MCP Bridge for Foundry**.
5. Ask Claude: "What is connected in Foundry?"

## Documentation

- [Local install](docs/local-install.md): the MCP server on your own computer
- [Server install](docs/server-install.md): the MCP server on a server of your own, such as your Foundry VPS (systemd, nginx)
- [Foundry module](docs/foundry-module.md): install, settings, connection messages, upgrading from *JT Foundry MCP Bridge*
- AI apps: [Claude Code](docs/clients/claude-code.md) · [Claude Desktop and claude.ai](docs/clients/claude-desktop.md) · [ChatGPT](docs/clients/chatgpt.md) · [Gemini](docs/clients/gemini.md) · [Grok Build](docs/clients/grok-build.md) · [VS Code and others](docs/clients/other.md)
- [Tools](docs/tools.md): what the AI can do, images, targets
- [Development](docs/development.md): building, testing and releasing
