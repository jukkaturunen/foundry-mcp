# Claude Code

| Mode | Status |
|---|---|
| Local | ✅ Works |
| Server | ✅ Works, including image uploads |

## Local mode

Needs Node.js 20 or newer. Run once, with your token (see [Local install](../local-install.md)):

```sh
claude mcp add foundry --scope user --env FOUNDRY_MCP_TOKEN=your-secret -- npx -y https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz
```

`npx` downloads the server (one file, no dependencies) and caches it. If a new release does not show up, run `rm -rf ~/.npm/_npx` and restart Claude Code.

Check with `/mcp` in Claude Code, then ask it to run `foundry_status`.

## Server mode

Needs a running server (see [Server install](../server-install.md)) and the value of `FOUNDRY_MCP_TOKEN` from the server's `/etc/foundry-mcp.env`:

```sh
claude mcp add --transport http foundry https://mcp.example.com/mcp \
  --header "Authorization: Bearer <FOUNDRY_MCP_TOKEN>" --scope user
```

Or, without copying the token, leave out `--header`: Claude Code then uses [OAuth sign-in](../server-install.md#oauth-sign-in-for-claudeai-and-chatgpt). Run `/mcp` in Claude Code, pick `foundry` and **Authenticate**, and type the password in the browser.

Claude Code can run `curl`, so it can send images from your computer with `prepare_upload` (see [Tools](../tools.md#images-in-server-mode)).

## Switching modes

Remove the old entry first, then add the new one:

```sh
claude mcp remove foundry --scope user
```
