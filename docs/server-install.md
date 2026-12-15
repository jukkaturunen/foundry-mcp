# Server install: run foundry-mcp on a server

This is **server mode** (also called remote mode). For the simpler setup on your own computer, see [Local install](local-install.md).

In local mode the MCP server runs on your own computer and the Foundry module connects to `ws://127.0.0.1`. In **server mode** one foundry-mcp process runs on a server, and:

- any MCP client (Claude Code, Grok Build, VS Code, …) connects to it over **Streamable HTTP** at `https://mcp.example.com/mcp` with a **Bearer token**, or, for apps that only support sign-in (claude.ai, Claude Desktop connectors, ChatGPT), with **OAuth**;
- the Foundry module in the GM's browser connects to it over **wss** at `wss://mcp.example.com/bridge` with a **separate bridge secret**;
- several Foundry servers and worlds can be connected at once. Each is known as `instance/world` (e.g. `game/motw`, `test/motw`), and every tool takes a `target`. If more than one is connected and no target is given, the tool refuses instead of guessing.

```
MCP client ──HTTPS /mcp──> nginx ──> foundry-mcp serve <──wss /bridge── module in GM tab (game server)
(anywhere)                (server)  (server, 127.0.0.1:37780) <──wss /bridge── module in GM tab (test server)
```

The MCP server doesn't have to run on the same machine as Foundry. It only needs an HTTPS address that both your AI app and the GM's browser can reach. The examples below use the Foundry VPS, because it already has nginx and certificates, but any small Linux server works the same way.


A GM browser tab still has to be open for each world you want to use, exactly as in local mode.

## Memory

The server is one Node process with no browser or database: about 70 MB right after start and about 85 MB under steady use, measured with the flags in the unit file below. The unit caps it at 150 MB so it can never push Foundry out. Images are streamed to disk, not held in memory.

Check how much memory is really available with `free -m` and look at the **available** column, not *free*: most of *buff/cache* is reclaimable.

## Images in server mode

The server can't read files on your computer, so the AI first sends the image to a one-time upload URL with `curl`, and only then calls the image tool. That needs an AI app that can run shell commands (Claude Code, Gemini CLI, Grok Build, VS Code). See [Tools: images in server mode](tools.md#images-in-server-mode).

## 1. Install on the server

If Foundry runs on the same server, Node is already there. Check it is 20 or newer, and where it is:

```sh
node -v
command -v node      # use this path in ExecStart below
```

Download the server (one file) and create a system user for it:

```sh
sudo mkdir -p /opt/foundry-mcp
curl -L -o /tmp/foundry-mcp.tgz https://github.com/jukkaturunen/foundry-mcp/releases/latest/download/foundry-mcp.tgz
sudo tar -xzf /tmp/foundry-mcp.tgz -C /opt/foundry-mcp --strip-components=1
sudo useradd --system --no-create-home --shell /usr/sbin/nologin foundry-mcp
```

The server is now `/opt/foundry-mcp/bundle/foundry-mcp.mjs`. To update later, run the `curl` and `tar` lines again and `sudo systemctl restart foundry-mcp`.

## 2. Secrets

Make two different secrets, one for MCP clients and one for the Foundry modules:

```sh
openssl rand -hex 32   # FOUNDRY_MCP_TOKEN, for MCP clients
openssl rand -hex 32   # FOUNDRY_MCP_BRIDGE_TOKEN, for the Foundry modules
```

`/etc/foundry-mcp.env` (then `sudo chmod 600 /etc/foundry-mcp.env`):

```sh
FOUNDRY_MCP_TOKEN=<FOUNDRY_MCP_TOKEN>
FOUNDRY_MCP_BRIDGE_TOKEN=<FOUNDRY_MCP_BRIDGE_TOKEN>
FOUNDRY_MCP_PUBLIC_URL=https://mcp.example.com
# Defaults, change if needed:
# FOUNDRY_MCP_HOST=127.0.0.1
# FOUNDRY_MCP_PORT=37780
# OAuth sign-in (for claude.ai and ChatGPT) is on by default, see below:
# FOUNDRY_MCP_OAUTH_PASSWORD=<a password you can type>
# FOUNDRY_MCP_OAUTH=off
```

| Variable | Meaning |
|---|---|
| `FOUNDRY_MCP_TOKEN` | Bearer token MCP clients send. At least 16 characters. |
| `FOUNDRY_MCP_BRIDGE_TOKEN` | Secret the Foundry modules send. Must differ from `FOUNDRY_MCP_TOKEN`. |
| `FOUNDRY_MCP_PUBLIC_URL` | The https address of this server as clients and browsers see it. Used in upload and download links. |
| `FOUNDRY_MCP_HOST`, `FOUNDRY_MCP_PORT` | Where it listens. Keep `127.0.0.1` so only nginx can reach it. Default port 37780. |
| `FOUNDRY_MCP_UPLOAD_DIR` | Temporary image folder. systemd sets it below. |
| `FOUNDRY_MCP_OAUTH` | Set to `off` to turn off [OAuth sign-in](#oauth-sign-in-for-claudeai-and-chatgpt). On by default. |
| `FOUNDRY_MCP_OAUTH_PASSWORD` | Password for the OAuth sign-in page. At least 12 characters. If not set, the sign-in page asks for `FOUNDRY_MCP_TOKEN`. |
| `FOUNDRY_MCP_OAUTH_SECRET` | Optional. Signs OAuth tokens; change it to sign out every app. If not set, `FOUNDRY_MCP_TOKEN` is used. |

## 3. systemd

`/etc/systemd/system/foundry-mcp.service`:

```ini
[Unit]
Description=foundry-mcp (remote MCP server for Foundry VTT)
After=network.target

[Service]
User=foundry-mcp
EnvironmentFile=/etc/foundry-mcp.env
Environment=FOUNDRY_MCP_UPLOAD_DIR=/var/cache/foundry-mcp/uploads
CacheDirectory=foundry-mcp
# Use the path from `command -v node`.
ExecStart=/usr/bin/node --max-old-space-size=48 --max-semi-space-size=1 /opt/foundry-mcp/bundle/foundry-mcp.mjs serve
Restart=on-failure
RestartSec=5
MemoryMax=150M

NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

If Node is installed under a home folder (nvm), `ProtectHome=true` hides it: either set `ProtectHome=read-only` or install Node system-wide.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now foundry-mcp
journalctl -u foundry-mcp -f     # should say "Remote mode: MCP at https://mcp.example.com/mcp ..."
curl -s http://127.0.0.1:37780/healthz   # {"ok":true}
```

## 4. nginx

Add a DNS record for the subdomain (A record `mcp.example.com` → the server's address), then a server block, e.g. `/etc/nginx/sites-available/foundry-mcp` (link it into `sites-enabled`):

```nginx
# Put the map once in the http context (skip it if your Foundry config already has one).
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    http2 on;
    server_name mcp.example.com;

    # Certificates: certbot fills these in with `sudo certbot --nginx -d mcp.example.com`,
    # or copy the lines from your Foundry server block if you use a wildcard certificate.
    # ssl_certificate     /etc/letsencrypt/live/mcp.example.com/fullchain.pem;
    # ssl_certificate_key /etc/letsencrypt/live/mcp.example.com/privkey.pem;

    # Images up to 50 MB, streamed straight to the server.
    client_max_body_size 50m;
    proxy_request_buffering off;

    location / {
        proxy_pass http://127.0.0.1:37780;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket for /bridge.
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;

        proxy_buffering off;
    }
}

server {
    listen 80;
    server_name mcp.example.com;
    return 301 https://$host$request_uri;
}
```

On nginx older than 1.25 replace `listen 443 ssl; http2 on;` with `listen 443 ssl http2;`.

```sh
sudo nginx -t && sudo systemctl reload nginx
curl -s https://mcp.example.com/healthz   # {"ok":true}
```

## 5. Foundry module settings

In **each** Foundry server, install the module and open the world as a GM, then **Configure Settings → MCP Bridge for Foundry**:

| Setting | Value |
|---|---|
| MCP server address | `wss://mcp.example.com/bridge` |
| Instance name | A short name for this Foundry server, e.g. `game` or `test`. Name only, without `/` or the world name |
| Token | The value of `FOUNDRY_MCP_BRIDGE_TOKEN` from `/etc/foundry-mcp.env` |

See [Foundry module](foundry-module.md) for details. Run `foundry_status` to see what is connected and the target of each world.

## 6. Connect your AI app

Every client uses the URL `https://mcp.example.com/mcp`. Apps that can send a header use `Authorization: Bearer <FOUNDRY_MCP_TOKEN>`; apps that can't sign in with [OAuth](#oauth-sign-in-for-claudeai-and-chatgpt). Setup per app, and which apps work today:

- [Claude Code](clients/claude-code.md#server-mode)
- [Claude Desktop and claude.ai](clients/claude-desktop.md#server-mode)
- [ChatGPT](clients/chatgpt.md)
- [Gemini](clients/gemini.md#server-mode)
- [Grok Build (formerly Cursor)](clients/grok-build.md#server-mode)
- [VS Code and others](clients/other.md#server-mode)

## OAuth sign-in for claude.ai and ChatGPT

claude.ai, Claude Desktop's custom connectors and ChatGPT can't send a fixed token: they only connect to servers that use OAuth sign-in (or no authentication at all). From v0.7.0 the server has a small OAuth server of its own, so these apps work too. It is on unless `FOUNDRY_MCP_OAUTH=off`, and the fixed Bearer token keeps working at the same time.

How it goes:

1. You add `https://mcp.example.com/mcp` to the app as a custom connector (or custom MCP server) and choose OAuth. You don't need a client ID or secret: the app registers itself.
2. The app opens a **Connect to Foundry VTT** page on your server. It shows which app is asking and where you will be sent back.
3. Type the password and click **Approve**. The password is `FOUNDRY_MCP_OAUTH_PASSWORD`, or `FOUNDRY_MCP_TOKEN` if you didn't set one (paste it from your password manager).
4. The app gets a token that lasts an hour and renews itself for up to 30 days of not being used.

There is one user: whoever knows the password. Everyone who signs in gets the same access as `FOUNDRY_MCP_TOKEN`.

Nothing is stored on the server. To sign out every app at once, change `FOUNDRY_MCP_OAUTH_SECRET` (or `FOUNDRY_MCP_TOKEN`, if you didn't set a secret) and restart the service. The apps then ask you to sign in again.

Check that it works:

```sh
curl -s https://mcp.example.com/.well-known/oauth-protected-resource/mcp
# {"resource":"https://mcp.example.com/mcp","authorization_servers":["https://mcp.example.com"],...}
```

The `resource` must be exactly the URL you give the app, so `FOUNDRY_MCP_PUBLIC_URL` must match the address you use there. The nginx config above already passes `/.well-known/` and `/oauth/` to the server.

## Security notes

- `/mcp` needs `FOUNDRY_MCP_TOKEN` or an OAuth token; `/bridge` needs `FOUNDRY_MCP_BRIDGE_TOKEN`. Keep them different, so a leaked module setting doesn't give MCP access.
- `/uploads/…` and `/files/…` work with one-time keys in their URLs, valid for 30 minutes and for one image.
- The server listens on `127.0.0.1` only; nginx is the only way in.
- The OAuth sign-in page allows 10 wrong passwords a minute. Use a long password, or the token itself.
- OAuth tokens are signed with `FOUNDRY_MCP_OAUTH_SECRET` (or `FOUNDRY_MCP_TOKEN`). Anyone who knows that secret could make tokens, so keep `/etc/foundry-mcp.env` readable by root only.
