# Foundry module: MCP Bridge for Foundry

The module runs in the browser tab of a GM user and connects to the foundry-mcp server. Changes are made through Foundry's own client API, with the GM's permissions. The tools work only while a world is open in a browser as a GM.

## Install

On your Foundry server, in **Add-on Modules → Install Module**, paste this manifest URL:

```
https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/module.json
```

Enable **MCP Bridge for Foundry** in your world (**Manage Modules**).

The module id is `mcp-bridge-for-foundry`. It is deliberately different from the unrelated *Foundry MCP Bridge* (`foundry-mcp-bridge`) on foundryvtt.com: Foundry updates packages by id from its own registry, so sharing that id would replace this module with the other one.

## Settings

**Configure Settings → MCP Bridge for Foundry**. The settings are stored in the browser, per Foundry address. In another browser or on another computer, enter them again.

| Setting | Local mode | Server mode |
|---|---|---|
| Connect to MCP server | On | On |
| MCP server address | `ws://127.0.0.1:37777` (default) | `wss://mcp.example.com/bridge` |
| Instance name | Leave empty | A short name for this Foundry server, e.g. `game` or `test` |
| Token | The same value as `FOUNDRY_MCP_TOKEN` in your AI app | The value of `FOUNDRY_MCP_BRIDGE_TOKEN` from the server's `/etc/foundry-mcp.env` |

### Instance name and targets (server mode)

In server mode several Foundry servers can be connected at once. Each world is known as `instance/world`, for example `game/motw` and `test/motw`, and the AI picks one with the tools' `target` argument. If more than one world is connected and no target is given, the tool refuses instead of guessing.

Give the instance name only, without `/` or the world name: `game`, not `game/motw`. If it is empty, the Foundry server's host name is used.

## Connection messages

| Message | What to do |
|---|---|
| connected to the MCP server | Ready. Ask your AI app to run `foundry_status`. |
| set the token in the module settings | Paste the token. |
| the MCP server rejected the token | The token differs from the server's. In server mode, use `FOUNDRY_MCP_BRIDGE_TOKEN`, not `FOUNDRY_MCP_TOKEN`. |
| another browser tab took over | Only one GM tab per world holds the connection. Use the newest tab. |

Local mode: if nothing connects, check that your AI app is running (it starts the server) and that the browser allowed local network access. Safari may block `ws://127.0.0.1` from an HTTPS page; use Chrome, Edge or Firefox.
