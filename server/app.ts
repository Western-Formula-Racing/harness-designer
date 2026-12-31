import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** Vite puts what a file contains into its name there, so a name never means anything else. */
const HASHED = /^\/assets\/.+-[\w-]{8,}\.\w+$/;
const LARGEST_APP = 64 * 1024 * 1024;

export interface AppFile {
  bytes: Buffer;
  type: string;
  etag: string;
  cache: string;
}

/**
 * The built app, held in memory: a request is looked up among the files that
 * were found, so there is no path to play tricks with, and nobody gets half of
 * an old release and half of a new one.
 */
export class AppFiles {
  private readonly folder: string;
  private files = new Map<string, AppFile>();
  private version = "";

  constructor(folder: string) {
    this.folder = folder;
  }

  /** Reads the folder when it holds another build than before. */
  async load(): Promise<void> {
    const { mtimeMs, ino, size } = await stat(join(this.folder, "index.html"));
    const version = `${mtimeMs} ${ino} ${size}`;
    if (version === this.version) return;
    const files = new Map<string, AppFile>();
    let total = 0;
    const read = async (folder: string, path: string): Promise<void> => {
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const name = `${path}/${entry.name}`;
        // The service worker keeps copies of every answer, the project list
        // included, and would show them as if they were true.
        if (entry.name.startsWith(".") || name === "/sw.js") continue;
        if (entry.isDirectory()) await read(join(folder, entry.name), name);
        // neither a file nor a folder: a link, which can lead out of here
        if (!entry.isFile()) continue;
        const bytes = await readFile(join(folder, entry.name));
        total += bytes.length;
        if (total > LARGEST_APP) throw new Error(`${this.folder} is too large to be the app`);
        files.set(name, {
          bytes,
          type: TYPES[extname(entry.name).toLowerCase()] ?? "application/octet-stream",
          etag: `"${createHash("sha256").update(bytes).digest("base64url").slice(0, 27)}"`,
          cache: HASHED.test(name) ? "public, max-age=31536000, immutable" : "no-cache",
        });
      }
    };
    await read(this.folder, "");
    this.files = files;
    this.version = version;
  }

  /** The page itself, for `/` and for every project. */
  async page(): Promise<AppFile | undefined> {
    // a build that is just being written keeps the old one in use
    await this.load().catch((error: unknown) => console.warn(`[server] the app: ${String(error)}`));
    return this.files.get("/index.html");
  }

  find(path: string): AppFile | undefined {
    return this.files.get(path);
  }
}
