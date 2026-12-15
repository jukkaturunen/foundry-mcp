# Tools

| Tool | What it does |
|---|---|
| `foundry_status` | Is a world connected, and which one. In remote mode: every connected world and its `target` |
| `prepare_upload` | Remote mode only: a one-time URL to send an image file to (with `curl -T`); the image tools then take its `uploadId` instead of `localPath` |
| `list_scenes`, `get_scene` | Scenes with folder, size, grid, background image and levels |
| `create_scene`, `update_scene`, `delete_scene` | Create, change or delete a scene. `background` is a path on the Foundry server and is set on the scene's initial level |
| `list_journals`, `get_journal` | Journal entries with folder and pages (`get_journal` includes page HTML) |
| `create_journal`, `update_journal`, `delete_journal` | Create (optionally with pages), rename/move or delete a journal entry |
| `create_journal_page`, `update_journal_page`, `delete_journal_page` | Text pages (HTML) and image pages |
| `upload_image` | Upload an image from your computer into Foundry's data storage and get its path |
| `create_scene_from_image` | Upload an image and create a scene with it as background, sized to the image |
| `set_scene_background_from_file` | Upload an image and make it an existing scene's background (resizes the scene by default) |
| `add_journal_image_from_file` | Upload an image and add it as an image page to a journal entry |
| `list_folders`, `get_folder` | Scene and journal folders with path, parent and contents |
| `create_folder`, `update_folder`, `delete_folder` | Create, rename, recolor, move or delete folders. Deleting keeps the contents unless `deleteContents` is set |

Uploads go to `worlds/<world>/mcp-uploads/{images,scenes,journal}` unless you give `targetDir`. Existing files are not overwritten: a `-1`, `-2`, … suffix is added unless `overwrite` is set. Max image size is 50 MB.

Wherever a tool takes a folder, you can give its id, its name, or its path like `Maps/Dungeons`.

## Images in local mode

The image tools (`upload_image`, `create_scene_from_image`, `set_scene_background_from_file`, `add_journal_image_from_file`) take `localPath`, a file on the computer where the server runs, for example `~/Pictures/map.webp`. Any app in local mode can use them.

## Images in server mode

The server can't read files on your computer, so images take two steps:

1. `prepare_upload` returns an `uploadId` and a one-time `uploadUrl`.
2. The AI sends the file there with `curl -sS -T <file> '<uploadUrl>'`, then calls the image tool with the `uploadId` instead of `localPath`.

The GM's browser then fetches the image from the server and uploads it into Foundry, so no large base64 goes through the MCP or WebSocket messages. Unused uploads expire after 30 minutes.

This needs an AI app that can run shell commands: Claude Code, Gemini CLI, Grok Build and VS Code agents can. Claude Desktop, claude.ai and ChatGPT can't, so in server mode they can only use images that are already on the Foundry server (by path).

## Targets (server mode)

In server mode every tool takes `target`, the world as `instance/world` (e.g. `game/motw`). A single name matches the instance, the world id or the world title, if only one world matches. `foundry_status` lists every connected world and its target. See [Foundry module: instance name](foundry-module.md#instance-name-and-targets-server-mode).
