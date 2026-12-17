import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { FoundryConnection } from "./bridge.js";
import { singleConnection, type Connections } from "./hub.js";
import { extname } from "node:path";
import { readLocalImage, safeFileName } from "./images.js";
import type { UploadStore } from "./uploads.js";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
}

export interface ToolOptions {
  /** Remote mode: images arrive over HTTP into this store instead of being read from a local path. */
  uploads?: UploadStore;
  /** Added to every tool's _meta, e.g. OpenAI's securitySchemes when OAuth is on. */
  toolMeta?: Record<string, unknown>;
}

type Conn = FoundryConnection & { role?: string };

/**
 * Register the Foundry tools. In local mode there is one Foundry connection. In
 * remote mode several worlds may be connected, and every tool takes a `target`
 * naming the one to use ("instance/world", or just one of them when that is unambiguous).
 */
export function registerTools(server: McpServer, connections: Connections | Conn, opts: ToolOptions = {}): void {
  const conns: Connections = "pick" in connections ? connections : singleConnection(connections);
  const single: Conn | undefined = "pick" in connections ? undefined : connections;
  const register: McpServer["registerTool"] = ((name: string, config: any, cb: any) =>
    server.registerTool(name, opts.toolMeta ? { ...config, _meta: { ...config._meta, ...opts.toolMeta } } : config, cb)) as any;

  const target = z
    .string()
    .optional()
    .describe(
      'Which Foundry world to use, as "instance/world" (e.g. "test/motw"), or just the instance or world when that is unambiguous. Needed when several are connected; see foundry_status.',
    );

  /** Register a tool. In remote mode it gets a target parameter, and its handler gets the chosen connection. */
  function tool<S extends z.ZodRawShape>(
    name: string,
    def: { title: string; description: string; inputSchema: S; annotations?: Record<string, boolean> },
    handler: (args: z.infer<z.ZodObject<S>>, bridge: FoundryConnection) => Promise<ToolResult>,
  ): void {
    const inputSchema = conns.multi ? { ...def.inputSchema, target } : def.inputSchema;
    register(name, { ...def, inputSchema } as any, (async (args: any) => {
      const { target: t, ...rest } = args ?? {};
      let bridge: FoundryConnection;
      try {
        bridge = conns.pick(t);
      } catch (err) {
        return fail(err);
      }
      return handler(rest, bridge);
    }) as any);
  }

  /** A tool that sends its arguments to one Foundry method. */
  const call =
    (method: string) =>
    async (args: unknown, bridge: FoundryConnection): Promise<ToolResult> => {
      try {
        return ok(await bridge.request(method, args ?? {}));
      } catch (err) {
        return fail(err);
      }
    };

  if (conns.multi) {
    register(
      "foundry_status",
      {
        title: "Foundry connection status",
        description:
          'List the connected Foundry worlds. Each has a target ("instance/world") that the other tools take to choose which world they act on. Always check you have the right one: a test copy of a world can look just like the real one.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      async () => {
        const worlds = conns.list().map(({ target: t, info }) => ({
          target: t,
          instance: info.instance,
          world: info.world,
          worldTitle: info.worldTitle,
          system: info.system,
          foundryVersion: info.foundryVersion,
          user: info.user,
          moduleVersion: info.moduleVersion,
        }));
        return ok(
          worlds.length
            ? { connected: true, worlds }
            : { connected: false, worlds, hint: "Open a Foundry world in a browser as a GM with the MCP Bridge for Foundry module enabled and pointed at this server." },
        );
      },
    );
  } else {
    const bridge = single!;
    register(
    "foundry_status",
    {
      title: "Foundry connection status",
      description:
        "Check whether a Foundry VTT world is connected, and which world, system, Foundry version and GM user it is.",
      inputSchema: {},
    },
    async () => {
      if (!bridge.connected) {
        return ok({ connected: false, ...(bridge.role ? { serverRole: bridge.role } : {}), hint: "Open the Foundry world in a browser as a GM with the MCP Bridge for Foundry module enabled." });
      }
      try {
        return ok({ connected: true, ...(bridge.role ? { serverRole: bridge.role } : {}), ...(await bridge.request<object>("status")) });
      } catch (err) {
        return fail(err);
      }
    },
  );
  }

  tool(
    "list_scenes",
    {
      title: "List scenes",
      description: "List all scenes in the connected Foundry world with their id, name, folder, size and background image.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    call("scenes.list"),
  );

  tool(
    "list_journals",
    {
      title: "List journal entries",
      description: "List all journal entries in the connected Foundry world with their id, name, folder and pages.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    call("journals.list"),
  );

  // ---- Scenes ----

  const id = z.string().min(1);
  const folder = z
    .string()
    .nullable()
    .optional()
    .describe('Folder id, name or path like "Maps/Dungeons". null moves it out of any folder.');
  const sceneFields = {
    width: z.number().int().positive().optional().describe("Scene width in pixels"),
    height: z.number().int().positive().optional().describe("Scene height in pixels"),
    gridSize: z.number().int().min(10).optional().describe("Grid square size in pixels"),
    navigation: z.boolean().optional().describe("Show the scene in the navigation bar"),
    background: z
      .string()
      .optional()
      .describe("Path of an image already on the Foundry server, e.g. worlds/myworld/maps/crypt.webp. Set on the scene's initial level."),
  };

  tool(
    "get_scene",
    {
      title: "Get scene",
      description: "Get one scene by id, with its size, grid, background image and levels.",
      inputSchema: { id },
      annotations: { readOnlyHint: true },
    },
    call("scenes.get"),
  );

  tool(
    "create_scene",
    {
      title: "Create scene",
      description: "Create a new scene. Optionally set its folder, size, grid and background image.",
      inputSchema: { name: z.string().min(1), folder, ...sceneFields },
    },
    call("scenes.create"),
  );

  tool(
    "update_scene",
    {
      title: "Update scene",
      description: "Change a scene's name, folder, size, grid, navigation or background image. Only the given fields change.",
      inputSchema: { id, name: z.string().min(1).optional(), folder, ...sceneFields },
    },
    call("scenes.update"),
  );

  tool(
    "delete_scene",
    {
      title: "Delete scene",
      description: "Permanently delete a scene and everything on it (tokens, walls, lights, ...). Cannot be undone.",
      inputSchema: { id },
      annotations: { destructiveHint: true },
    },
    call("scenes.delete"),
  );

  // ---- Journal entries ----

  const pageFields = {
    type: z.enum(["text", "image"]).optional().describe('Page type. Defaults to "image" when src is given, otherwise "text".'),
    text: z.string().optional().describe("HTML content of a text page"),
    src: z.string().optional().describe("Path of an image on the Foundry server, for image pages"),
    caption: z.string().optional().describe("Caption of an image page"),
  };

  tool(
    "get_journal",
    {
      title: "Get journal entry",
      description: "Get one journal entry by id, with all its pages including text page HTML and image paths.",
      inputSchema: { id },
      annotations: { readOnlyHint: true },
    },
    call("journals.get"),
  );

  tool(
    "create_journal",
    {
      title: "Create journal entry",
      description: "Create a journal entry, optionally in a folder and with text and image pages.",
      inputSchema: {
        name: z.string().min(1),
        folder,
        pages: z.array(z.object({ name: z.string().optional(), ...pageFields })).optional(),
      },
    },
    call("journals.create"),
  );

  tool(
    "update_journal",
    {
      title: "Update journal entry",
      description: "Rename a journal entry or move it to another folder. Use the page tools to change its content.",
      inputSchema: { id, name: z.string().min(1).optional(), folder },
    },
    call("journals.update"),
  );

  tool(
    "delete_journal",
    {
      title: "Delete journal entry",
      description: "Permanently delete a journal entry and all its pages. Cannot be undone.",
      inputSchema: { id },
      annotations: { destructiveHint: true },
    },
    call("journals.delete"),
  );

  tool(
    "create_journal_page",
    {
      title: "Add journal page",
      description: "Add a text or image page to a journal entry.",
      inputSchema: { journalId: id, name: z.string().optional(), ...pageFields },
    },
    call("pages.create"),
  );

  tool(
    "update_journal_page",
    {
      title: "Update journal page",
      description: "Change a journal page's name, HTML text, image path or caption. Only the given fields change.",
      inputSchema: { journalId: id, pageId: id, name: z.string().optional(), ...pageFields },
    },
    call("pages.update"),
  );

  tool(
    "delete_journal_page",
    {
      title: "Delete journal page",
      description: "Permanently delete one page from a journal entry. Cannot be undone.",
      inputSchema: { journalId: id, pageId: id },
      annotations: { destructiveHint: true },
    },
    call("pages.delete"),
  );

  // ---- Images ----

  const uploads = opts.uploads;
  const localPath = z.string().min(1).describe("Path of the image on this computer, e.g. ~/Pictures/map.webp");
  const uploadId = z
    .string()
    .min(1)
    .describe("Id from prepare_upload, after the image file has been sent to its uploadUrl");
  // Local mode reads the file from disk; remote mode can't see the client's disk, so the file comes in over HTTP first.
  // (Typed as the local shape; handlers read whichever field is there through UploadArgs.)
  const source = (uploads ? { uploadId } : { localPath }) as { localPath: typeof localPath };
  const from = uploads ? "an image sent with prepare_upload" : "an image from this computer";
  const targetDir = z
    .string()
    .regex(/^[A-Za-z0-9 _./-]+$/)
    .refine((d) => !d.split("/").includes(".."), "must not contain ..")
    .optional()
    .describe('Folder in Foundry\'s data storage. Default: "worlds/<world>/mcp-uploads/<scenes|journal|images>"');
  const fileName = z.string().min(1).optional().describe("File name to use in Foundry. Default: the original file name");
  const overwrite = z.boolean().optional().describe("Replace a file with the same name instead of adding -1, -2, ...");

  type UploadArgs = { localPath?: string; uploadId?: string; targetDir?: string; fileName?: string; overwrite?: boolean };

  /** Put the image into Foundry and return its Foundry path plus pixel size. */
  async function upload(bridge: FoundryConnection, args: UploadArgs, kind: string) {
    const world = bridge.clientInfo?.world;
    if (!world && !args.targetDir) throw new Error("Foundry is not connected.");
    const dir = (args.targetDir ?? `worlds/${world}/mcp-uploads/${kind}`).replace(/^\/+|\/+$/g, "");

    if (uploads) {
      const img = uploads.get(args.uploadId!);
      const name = args.fileName ? safeFileName(args.fileName) : img.fileName;
      const { path } = await bridge.request<{ path: string }>(
        "files.uploadFromUrl",
        { url: img.downloadUrl, dir, fileName: extname(name) ? name : name + extname(img.fileName), mime: img.mime, overwrite: !!args.overwrite },
        120_000,
      );
      await uploads.discard(args.uploadId!);
      return { path, width: img.width, height: img.height, bytes: img.bytes };
    }

    const img = await readLocalImage(args.localPath!, args.fileName);
    const { path } = await bridge.request<{ path: string }>(
      "files.upload",
      { dir, fileName: img.fileName, mime: img.mime, data: img.data, overwrite: !!args.overwrite },
      120_000,
    );
    return { path, width: img.width, height: img.height, bytes: img.bytes };
  }

  async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
    try {
      return ok(await fn());
    } catch (err) {
      return fail(err);
    }
  }

  if (uploads) {
    register(
      "prepare_upload",
      {
        title: "Prepare image upload",
        description:
          "First step for putting an image file into Foundry. Returns an uploadId and a one-time uploadUrl. Send the file there with an HTTP PUT, for example: curl -sS -T <file> '<uploadUrl>'. Then pass the uploadId to upload_image, create_scene_from_image, set_scene_background_from_file or add_journal_image_from_file. The URL expires in 30 minutes.",
        inputSchema: { fileName: z.string().min(1).describe("Name of the image file, e.g. crypt-map.webp; its extension sets the type") },
      },
      async (args: { fileName: string }) =>
        run(async () => {
          const r = uploads.prepare(args.fileName);
          return { ...r, howTo: `curl -sS -T '<path to ${args.fileName}>' '${r.uploadUrl}'` };
        }),
    );
  }

  tool(
    "upload_image",
    {
      title: "Upload image",
      description: `Upload ${from} into Foundry's data storage. Returns its Foundry path, which can be used as a scene background or an image page.`,
      inputSchema: { ...source, targetDir, fileName, overwrite },
    },
    (args, bridge) => run(() => upload(bridge, args, "images")),
  );

  tool(
    "create_scene_from_image",
    {
      title: "Create scene from image",
      description: `Upload ${from} and create a new scene with it as the background. The scene gets the image's size.`,
      inputSchema: {
        ...source,
        name: z.string().min(1),
        folder,
        gridSize: sceneFields.gridSize,
        navigation: sceneFields.navigation,
        targetDir,
        fileName,
        overwrite,
      },
    },
    (args, bridge) =>
      run(async () => {
        const img = await upload(bridge, args, "scenes");
        const scene = await bridge.request("scenes.create", {
          name: args.name,
          folder: args.folder,
          gridSize: args.gridSize,
          navigation: args.navigation,
          background: img.path,
          ...(img.width && img.height ? { width: img.width, height: img.height } : {}),
        });
        return { uploaded: img, scene };
      }),
  );

  tool(
    "set_scene_background_from_file",
    {
      title: "Set scene background from file",
      description: `Upload ${from} and make it the background of an existing scene. By default the scene is resized to the image.`,
      inputSchema: {
        id,
        ...source,
        resize: z.boolean().optional().describe("Resize the scene to the image size (default true)"),
        targetDir,
        fileName,
        overwrite,
      },
    },
    (args, bridge) =>
      run(async () => {
        const img = await upload(bridge, args, "scenes");
        const resize = args.resize !== false && img.width && img.height;
        const scene = await bridge.request("scenes.update", {
          id: args.id,
          background: img.path,
          ...(resize ? { width: img.width, height: img.height } : {}),
        });
        return { uploaded: img, scene };
      }),
  );

  tool(
    "add_journal_image_from_file",
    {
      title: "Add image page from file",
      description: `Upload ${from} and add it as an image page to a journal entry.`,
      inputSchema: {
        journalId: id,
        ...source,
        name: z.string().optional().describe("Page name. Default: the file name without extension"),
        caption: z.string().optional(),
        targetDir,
        fileName,
        overwrite,
      },
    },
    (args, bridge) =>
      run(async () => {
        const img = await upload(bridge, args, "journal");
        const defaultName = img.path.split("/").pop()!.replace(/\.[^.]+$/, "");
        const page = await bridge.request("pages.create", {
          journalId: args.journalId,
          type: "image",
          name: args.name ?? defaultName,
          src: img.path,
          caption: args.caption,
        });
        return { uploaded: img, page };
      }),
  );

  // ---- Folders ----

  const folderType = z.enum(["Scene", "JournalEntry"]);
  const folderRef = z.string().min(1).describe('Folder id, name or path like "Maps/Dungeons"');

  tool(
    "list_folders",
    {
      title: "List folders",
      description: "List scene and journal folders with their path, parent, color and how many documents and subfolders they hold.",
      inputSchema: { type: folderType.optional().describe("Only folders of this type") },
      annotations: { readOnlyHint: true },
    },
    call("folders.list"),
  );

  tool(
    "get_folder",
    {
      title: "Get folder",
      description: "Get one folder with its subfolders and the scenes or journal entries in it.",
      inputSchema: { id: folderRef, type: folderType.optional().describe("Helps when a name matches folders of both types") },
      annotations: { readOnlyHint: true },
    },
    call("folders.get"),
  );

  tool(
    "create_folder",
    {
      title: "Create folder",
      description: "Create a scene or journal folder, optionally inside another folder of the same type.",
      inputSchema: {
        name: z.string().min(1),
        type: folderType,
        parent: folderRef.optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe("Color like #336699"),
      },
    },
    call("folders.create"),
  );

  tool(
    "update_folder",
    {
      title: "Update folder",
      description: "Rename a folder, change its color or move it under another folder (parent null moves it to the top level).",
      inputSchema: {
        id: folderRef,
        name: z.string().min(1).optional(),
        parent: z.string().min(1).nullable().optional().describe("New parent folder id, name or path; null for top level"),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      },
    },
    call("folders.update"),
  );

  tool(
    "delete_folder",
    {
      title: "Delete folder",
      description:
        "Delete a folder. By default its scenes/journals and subfolders are kept and move up a level. With deleteContents: true, everything inside is permanently deleted too.",
      inputSchema: { id: folderRef, deleteContents: z.boolean().optional() },
      annotations: { destructiveHint: true },
    },
    call("folders.delete"),
  );
}
