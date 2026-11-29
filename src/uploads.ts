import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { imageSizeFromFile } from "image-size/fromFile";
import { MAX_IMAGE_BYTES, MIME, safeFileName } from "./images.js";

/** An image the MCP client sent over HTTP, waiting to go into Foundry. */
export interface StoredImage {
  fileName: string;
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
}

interface Entry {
  id: string;
  /** Secret in the upload URL; only whoever got it from prepare_upload can send the file. */
  putKey: string;
  /** Secret in the download URL that the Foundry module fetches. */
  getKey: string;
  fileName: string;
  expires: number;
  image?: StoredImage;
}

const TYPE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  avif: "image/avif",
  heif: "image/avif",
};

const keyOk = (given: string | null, want: string) => {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
};

export interface UploadStoreOptions {
  dir: string;
  /** Public base URL of this server, e.g. https://mcp.example.com. */
  publicUrl: string;
  ttlMs?: number;
  maxBytes?: number;
}

/**
 * Images in remote mode travel over plain HTTP instead of the MCP or bridge
 * messages: the MCP client PUTs the file to a one-time URL (with curl, for
 * example), the file is streamed to disk, and the Foundry module later fetches it
 * from a second one-time URL and uploads it into Foundry. Nothing is held in memory.
 */
export class UploadStore {
  private entries = new Map<string, Entry>();
  private readonly ttlMs: number;
  private readonly maxBytes: number;
  private readonly sweepTimer: NodeJS.Timeout;
  publicUrl: string;

  constructor(private readonly opts: UploadStoreOptions) {
    this.ttlMs = opts.ttlMs ?? 30 * 60_000;
    this.maxBytes = opts.maxBytes ?? MAX_IMAGE_BYTES;
    this.publicUrl = opts.publicUrl.replace(/\/+$/, "");
    this.sweepTimer = setInterval(() => void this.sweep(), 60_000);
    this.sweepTimer.unref();
  }

  async init(): Promise<void> {
    // Files left from an earlier run can't be used anymore: their ids lived in memory.
    await rm(this.opts.dir, { recursive: true, force: true });
    await mkdir(this.opts.dir, { recursive: true, mode: 0o700 });
  }

  async stop(): Promise<void> {
    clearInterval(this.sweepTimer);
  }

  /** Reserve an upload. Returns the URL the client sends the file to. */
  prepare(fileName: string): { uploadId: string; uploadUrl: string; expiresAt: string } {
    const name = safeFileName(fileName);
    const ext = extname(name).toLowerCase();
    if (!MIME[ext]) throw new Error(`Unsupported image type "${ext || fileName}". Supported: ${Object.keys(MIME).join(", ")}`);
    const entry: Entry = {
      id: randomUUID(),
      putKey: randomBytes(24).toString("base64url"),
      getKey: randomBytes(24).toString("base64url"),
      fileName: name,
      expires: Date.now() + this.ttlMs,
    };
    this.entries.set(entry.id, entry);
    return {
      uploadId: entry.id,
      uploadUrl: `${this.publicUrl}/uploads/${entry.id}?key=${entry.putKey}`,
      expiresAt: new Date(entry.expires).toISOString(),
    };
  }

  /** The uploaded image, ready to send to Foundry. Throws if it hasn't arrived. */
  get(uploadId: string): StoredImage & { downloadUrl: string } {
    const e = this.live(uploadId);
    if (!e) throw new Error(`Unknown or expired uploadId "${uploadId}". Call prepare_upload again.`);
    if (!e.image) throw new Error(`Nothing has been uploaded for "${uploadId}" yet. Send the file to its uploadUrl first (see prepare_upload).`);
    return { ...e.image, downloadUrl: `${this.publicUrl}/files/${e.id}?key=${e.getKey}` };
  }

  /** Forget an upload and delete its file. */
  async discard(uploadId: string): Promise<void> {
    this.entries.delete(uploadId);
    await rm(this.path(uploadId), { force: true });
  }

  /** Handle PUT/POST /uploads/:id and GET /files/:id. Returns false when the path isn't ours. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const m = /^\/(uploads|files)\/([0-9a-f-]{36})$/.exec(url.pathname);
    if (!m) return false;
    const [, kind, id] = m;
    const key = url.searchParams.get("key");
    const e = this.live(id);

    if (kind === "files") {
      // The Foundry page (another origin) fetches this; the key in the URL is the permission.
      res.setHeader("Access-Control-Allow-Origin", "*");
      if (req.method === "OPTIONS") return end(res, 204);
      if (req.method !== "GET") return end(res, 405, "Use GET");
      if (!e || !e.image || !keyOk(key, e.getKey)) return end(res, 404, "Not found");
      res.writeHead(200, { "Content-Type": e.image.mime, "Content-Length": e.image.bytes, "Cache-Control": "no-store" });
      await pipeline(createReadStream(this.path(id)), res).catch(() => {});
      return true;
    }

    if (req.method !== "PUT" && req.method !== "POST") return end(res, 405, "Use PUT (curl -T file URL)");
    if (!e || !keyOk(key, e.putKey)) return end(res, 404, "Unknown or expired upload URL");
    if (e.image) return end(res, 409, "A file was already uploaded to this URL");
    const declared = Number(req.headers["content-length"]);
    if (declared > this.maxBytes) return end(res, 413, `Image is too large (max ${this.maxBytes} bytes)`);

    const file = this.path(id);
    let bytes = 0;
    const limit = this.maxBytes;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        cb(bytes > limit ? new Error("too large") : null, chunk);
      },
    });
    try {
      await pipeline(req, counter, createWriteStream(file, { mode: 0o600 }));
    } catch {
      await rm(file, { force: true });
      return end(res, bytes > limit ? 413 : 400, bytes > limit ? `Image is too large (max ${limit} bytes)` : "Upload failed");
    }
    if (bytes === 0) {
      await rm(file, { force: true });
      return end(res, 400, "Empty upload");
    }

    let size: { width?: number; height?: number; type?: string };
    try {
      size = await imageSizeFromFile(file);
    } catch {
      await rm(file, { force: true });
      return end(res, 415, "That file is not an image this server recognizes");
    }
    const ext = extname(e.fileName).toLowerCase();
    const mime = TYPE_MIME[size.type ?? ""] ?? MIME[ext];
    if (!mime) {
      await rm(file, { force: true });
      return end(res, 415, `Unsupported image type "${size.type}"`);
    }
    e.image = { fileName: e.fileName, mime, bytes, width: size.width ?? null, height: size.height ?? null };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, uploadId: id, ...e.image }));
    return true;
  }

  private path(id: string): string {
    return join(this.opts.dir, id);
  }

  private live(id: string): Entry | undefined {
    const e = this.entries.get(id);
    if (!e) return undefined;
    if (e.expires < Date.now()) {
      void this.discard(id);
      return undefined;
    }
    return e;
  }

  private async sweep(): Promise<void> {
    const now = Date.now();
    for (const e of [...this.entries.values()]) if (e.expires < now) await this.discard(e.id);
  }

  /** For tests and status: how many uploads are reserved or waiting. */
  get size(): number {
    return this.entries.size;
  }
}

function end(res: ServerResponse, status: number, text?: string): true {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text ?? "");
  return true;
}

