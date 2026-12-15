# ChatGPT

| Mode | Status |
|---|---|
| Local | ❌ Not possible: ChatGPT only connects to MCP servers on the internet |
| Server | ⚠️ Works with OAuth sign-in (v0.7.0 and later). No image uploads from your computer. Depends on your plan |

ChatGPT can only connect to MCP servers that use OAuth sign-in, or no authentication at all. It can't send a fixed token. foundry-mcp's server mode has its own [OAuth sign-in](../server-install.md#oauth-sign-in-for-claudeai-and-chatgpt) for this.

Which ChatGPT plans can add custom MCP servers, and whether they can use tools that change data, has changed several times. Check OpenAI's help pages for your plan.

## Setup

1. Install the server ([Server install](../server-install.md)), v0.7.0 or later, and the [Foundry module](../foundry-module.md).
2. On chatgpt.com (on the web), **Plugins → Add → Add custom MCP server**: name `Foundry`, URL `https://mcp.example.com/mcp`, authentication **OAuth**. Leave the client ID and secret empty: ChatGPT registers itself with the server.
3. ChatGPT opens the **Connect to Foundry VTT** page. Type the sign-in password (`FOUNDRY_MCP_OAUTH_PASSWORD`, or `FOUNDRY_MCP_TOKEN` if you didn't set one) and click **Approve**.
4. Open the world as a GM in a browser and ask: "What is connected in Foundry?"

## Images

ChatGPT can't run `curl`, so in server mode it can't send image files from your computer. It can still use images already on the Foundry server. For uploads, use [Claude Code](claude-code.md) or local mode.
