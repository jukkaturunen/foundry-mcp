# Remote mode: run foundry-mcp on your server

In local mode the MCP server runs on your own computer and the Foundry module connects to `ws://127.0.0.1`. In **remote mode** one foundry-mcp process runs on a server (for example the VPS that already runs Foundry), and:

- any MCP client (Claude Code, Cursor, VS Code, …) connects to it over **Streamable HTTP** at `https://mcp.example.com/mcp` with a **Bearer token**;
- the Foundry module in the GM's browser connects to it over **wss** at `wss://mcp.example.com/bridge` with a **separate bridge secret**;
- several Foundry servers and worlds can be connected at once. Each is known as `instance/world` (e.g. `game/motw`, `test/motw`), and every tool takes a `target`. If more than one is connected and no target is given, the tool refuses instead of guessing.

```
MCP client ──HTTPS /mcp──> nginx ──> foundry-mcp serve <──wss /bridge── module in GM tab (game server)
(anywhere)                (VPS)     (VPS, 127.0.0.1:37780) <──wss /bridge── module in GM tab (test server)
```

A GM browser tab still has to be open for each world you want to use, exactly as in local mode.

## Memory

The server is one Node process with no browser or database: about 70 MB right after start and about 85 MB under steady use, measured with the flags in the unit file below. The unit caps it at 150 MB so it can never push Foundry out. Images are streamed to disk, not held in memory.

Check how much memory is really available with `free -m` and look at the **available** column, not *free*: most of *buff/cache* is reclaimable.

## Images in remote mode

The server can't read files on your computer, so images take two steps:

1. The tool `prepare_upload` returns an `uploadId` and a one-time `uploadUrl`.
2. The AI sends the file there with `curl -sS -T <file> '<uploadUrl>'`, then calls `upload_image`, `create_scene_from_image`, `set_scene_background_from_file` or `add_journal_image_from_file` with the `uploadId`.

The GM's browser then fetches the image from the server and uploads it into Foundry, so no large base64 goes through the MCP or WebSocket messages. Unused uploads expire after 30 minutes. This needs an MCP client that can run shell commands (Claude Code, Cursor and VS Code agents can).

## 1. Install on the VPS

Foundry runs on Node, so Node is already there. Check it is 20 or newer, and where it is:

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
openssl rand -hex 32   # MCP token
openssl rand -hex 32   # bridge token
```

`/etc/foundry-mcp.env` (then `sudo chmod 600 /etc/foundry-mcp.env`):

```sh
FOUNDRY_MCP_TOKEN=<MCP token>
FOUNDRY_MCP_BRIDGE_TOKEN=<bridge token>
FOUNDRY_MCP_PUBLIC_URL=https://mcp.example.com
# Defaults, change if needed:
# FOUNDRY_MCP_HOST=127.0.0.1
# FOUNDRY_MCP_PORT=37780
```

| Variable | Meaning |
|---|---|
| `FOUNDRY_MCP_TOKEN` | Bearer token MCP clients send. At least 16 characters. |
| `FOUNDRY_MCP_BRIDGE_TOKEN` | Secret the Foundry modules send. Must differ from the MCP token. |
| `FOUNDRY_MCP_PUBLIC_URL` | The https address of this server as clients and browsers see it. Used in upload and download links. |
| `FOUNDRY_MCP_HOST`, `FOUNDRY_MCP_PORT` | Where it listens. Keep `127.0.0.1` so only nginx can reach it. Default port 37780. |
| `FOUNDRY_MCP_UPLOAD_DIR` | Temporary image folder. systemd sets it below. |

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

Add a DNS record for the subdomain (A record `mcp.example.com` → the VPS address), then a server block, e.g. `/etc/nginx/sites-available/foundry-mcp` (link it into `sites-enabled`):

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

In **each** Foundry server, open the world as a GM, then **Configure Settings → MCP Bridge for Foundry**:

| Setting | Value |
|---|---|
| MCP server address | `wss://mcp.example.com/bridge` |
| Instance name | A short name for this Foundry server, e.g. `game` or `test` (empty: its host name) |
| Token | The **bridge** token |

These settings are stored in the browser, per Foundry address, so a test copy of a world doesn't inherit the game server's instance name. Run `foundry_status` to see what is connected and the target of each world.

## 6. MCP clients

Every client needs the URL `https://mcp.example.com/mcp` and the header `Authorization: Bearer <MCP token>`.

**Claude Code**

```sh
claude mcp add --transport http foundry https://mcp.example.com/mcp \
  --header "Authorization: Bearer <MCP token>" --scope user
```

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

**VS Code** (`.vscode/mcp.json`, or *MCP: Add Server* in the command palette)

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

claude.ai and ChatGPT connectors need OAuth, which remote mode does not support yet.

## Security notes

- `/mcp` needs the MCP token; `/bridge` needs the bridge token. Keep them different, so a leaked module setting doesn't give MCP access.
- `/uploads/…` and `/files/…` work with one-time keys in their URLs, valid for 30 minutes and for one image.
- The server listens on `127.0.0.1` only; nginx is the only way in.
