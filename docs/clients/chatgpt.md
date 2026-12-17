# ChatGPT

| Mode | Status |
|---|---|
| Local | ❌ Not possible: ChatGPT only connects to MCP servers on the internet |
| Server | ⚠️ Works with OAuth sign-in (v0.7.1 and later), tested on the web, in the desktop app's chats and in Codex. No image uploads from chats. Depends on your plan |

ChatGPT can only connect to MCP servers that use OAuth sign-in, or no authentication at all. It can't send a fixed token. foundry-mcp's server mode has its own [OAuth sign-in](../server-install.md#oauth-sign-in-for-claudeai-and-chatgpt) for this.

Which ChatGPT plans can add custom MCP servers, and whether they can use tools that change data, has changed several times. Check OpenAI's help pages for your plan.

## Two places to add it

ChatGPT keeps MCP servers in two separate places, and each only reaches its own kind of chat:

| Where you add it | Used by |
|---|---|
| **chatgpt.com → Plugins** (in the browser) | ChatGPT chats on the web, in the mobile app and in the desktop app. These run in OpenAI's cloud |
| **Desktop app → Codex settings → MCP servers** (same as `~/.codex/config.toml`) | Codex chats that run on your own computer (**Work in → This computer**) |

A server added in the desktop app's Codex settings does not show up in ChatGPT chats, and chats running in the cloud can't use it (they answer that the tools are not available). Add Foundry in both places if you use both.

## Setup for ChatGPT chats

1. Install the server ([Server install](../server-install.md)), v0.7.1 or later, and the [Foundry module](../foundry-module.md).
2. On chatgpt.com (on the web), **Plugins → Add → Add custom MCP server**: name `Foundry`, URL `https://mcp.example.com/mcp`, authentication **OAuth**. Leave the client ID and secret empty: ChatGPT registers itself with the server.
3. ChatGPT opens the **Connect to Foundry VTT** page. Type the sign-in password (`FOUNDRY_MCP_OAUTH_PASSWORD`, or `FOUNDRY_MCP_TOKEN` if you didn't set one) and click **Approve**.
4. Open the world as a GM in a browser and ask: "What is connected in Foundry?"

If a Foundry server added with an older version keeps answering "Auth required", remove it and add it again.

## Setup for Codex (desktop app or CLI)

1. In the desktop app, open Codex's settings, **MCP servers → Add custom MCP server** (the dialog has no authentication choice). Name `foundry`, type **Streamable HTTP**, URL `https://mcp.example.com/mcp`. Leave the bearer token and headers empty, and save. In a terminal the same is `codex mcp add foundry --url https://mcp.example.com/mcp`.
2. Codex sees that the server needs sign-in and opens the **Connect to Foundry VTT** page. If it doesn't, run `codex mcp login foundry`.
3. Start a new chat that works on **This computer**. Codex loads MCP servers only when a chat starts.

Codex can run `curl`, so it can also send images from your computer with `prepare_upload` (see [Tools](../tools.md#images-in-server-mode)).

## Images

ChatGPT chats can't run `curl`, so in server mode they can't send image files from your computer. It can still use images already on the Foundry server. For uploads, use Codex on your computer, [Claude Code](claude-code.md), or local mode.
