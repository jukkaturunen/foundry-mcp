# ChatGPT

| Mode | Status |
|---|---|
| Local | ❌ Not possible: ChatGPT only connects to MCP servers on the internet |
| Server | 🚧 Planned: needs OAuth sign-in, not implemented yet |

## Why it doesn't work yet

ChatGPT adds MCP servers as custom apps (**chatgpt.com → Plugins → Add → Add custom MCP server**, on the web). It supports two kinds of authentication: OAuth sign-in, or none at all. It can't send a fixed token, which is what foundry-mcp's server mode uses today. Running the server without authentication would let anyone who finds the URL edit your Foundry world, so that isn't an option.

Which ChatGPT plans can add custom MCP servers, and whether they can use tools that change data, has changed several times. Check OpenAI's help pages for your plan.

## Planned setup (🚧 not available yet)

Once foundry-mcp supports OAuth:

1. Install the server on your Foundry server ([Server install](../server-install.md)) and the [Foundry module](../foundry-module.md).
2. In ChatGPT, **Plugins → Add → Add custom MCP server**: name `Foundry`, URL `https://mcp.example.com/mcp`, authentication **OAuth**.
3. Sign in when ChatGPT asks.

ChatGPT can't run `curl`, so like Claude Desktop it won't be able to send image files from your computer in server mode.
