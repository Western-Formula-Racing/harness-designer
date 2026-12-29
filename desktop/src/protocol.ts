/**
 * Serves the built page from DESKTOP_ORIGIN. A scheme of its own, and not
 * `file://`, because modules, storage and the origin checks of the page need a
 * real origin; and not a port, because any program on the computer could reach it.
 */
import { protocol } from "electron";
import type { Session } from "electron";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { DESKTOP_ORIGIN } from "@/app/desktop";

const { protocol: SCHEME, host: HOST } = new URL(DESKTOP_ORIGIN);

/**
 * Plugins are the page's own code as far as the page is concerned: they come
 * from https addresses, or from a file through a blob. Everything else that
 * could run (inline scripts, `eval`) has no use here. What a plugin may load or
 * reach is not limited, as it is not in the browser.
 */
const POLICY = "script-src 'self' https: blob:; object-src 'none'; base-uri 'none'";

/** A module with the wrong type is refused, so what the build makes is listed and not guessed. */
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** Before `ready`, or the scheme gets no origin. No service worker: the files are already here. */
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME.slice(0, -1), privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Custom schemes have no `origin` in Node, so the parts are compared. */
export function isPage(address: string): boolean {
  try {
    const { protocol: scheme, host } = new URL(address);
    return scheme === SCHEME && host === HOST;
  } catch {
    return false;
  }
}

/** The path inside the folder of the page, or null for an address that is not one of its files. */
export function pathOf(address: string): string | null {
  if (!isPage(address)) return null;
  let path: string;
  try {
    path = decodeURIComponent(new URL(address).pathname);
  } catch {
    return null;
  }
  const parts = path.slice(1).split("/");
  if (parts.length === 1 && parts[0] === "") return "index.html";
  // The address has been tidied of plain `..` already: what is left was hidden by encoding it.
  // An empty part is an absolute path, a colon a drive or a stream of Windows.
  if (parts.some((part) => part === "" || part === "." || part === ".." || /[\\:\0]/.test(part))) return null;
  return parts.join("/");
}

export function servePage(session: Session, folder: string): void {
  session.protocol.handle(SCHEME.slice(0, -1), async (request) => {
    const path = pathOf(request.url);
    if (path === null || (request.method !== "GET" && request.method !== "HEAD")) return missing();
    try {
      const body = await readFile(join(folder, path));
      return new Response(new Uint8Array(body), {
        headers: {
          "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
          "Content-Security-Policy": POLICY,
          "X-Content-Type-Options": "nosniff",
          // a new version of the app has to show its own page
          "Cache-Control": "no-cache",
        },
      });
    } catch {
      return missing();
    }
  });
}

const missing = (): Response => new Response("Not found", { status: 404 });
