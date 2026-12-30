import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Plugin } from "vite";

/**
 * Lets the page keep its drawings in the `saves` folder while it is run from
 * this project.
 *
 * Safari and Firefox do not let a page write to a file, so there Save could only
 * ever download another copy. The server that hands out the page is on the same
 * computer, though, and can write it. It exists only under `npm run dev` and
 * `npm run preview`: the built site stays static.
 *
 * It answers this page alone. The header cannot be sent by another site without
 * the browser asking first, which nothing here agrees to; the host must be this
 * computer by name, so that no other name can be pointed at it; and a file is
 * named, never located.
 */
export const SAVES_PATH = "/__saves/";
export const SAVES_HEADER = "x-harness-saves";

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const MAX_BYTES = 64 * 1024 * 1024;

/** A plain file name ending in `.json`, with nothing in it that could lead to another folder. */
export const isSaveName = (name: unknown): name is string =>
  typeof name === "string" &&
  name.length <= 120 &&
  /^[^./\\:*?"<>|][^/\\:*?"<>|]*\.json$/i.test(name) &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f]/.test(name);

/** Puts a file in place whole: a drawing is never left half written. */
export async function putFile(dir: string, name: string, data: string | Buffer): Promise<void> {
  await mkdir(dir, { recursive: true });
  const aside = join(dir, `.${name}.${process.pid}.${Date.now()}.tmp`);
  await writeFile(aside, data);
  await rename(aside, join(dir, name));
}

export interface SavesAnswer {
  status: number;
  body: unknown;
}

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === "ENOENT";

/** One request, answered from a folder. */
export async function answerSaves(dir: string, op: string, input: unknown): Promise<SavesAnswer> {
  const { name, text } = (input ?? {}) as { name?: unknown; text?: unknown };
  if (op === "list") {
    const names = (await readdir(dir).catch(() => [])).filter(isSaveName);
    const files = await Promise.all(
      names.map(async (file) => ({ name: file, modified: (await stat(join(dir, file))).mtimeMs })),
    );
    return { status: 200, body: files.sort((a, b) => b.modified - a.modified) };
  }
  if (!isSaveName(name)) return { status: 400, body: { error: "name" } };
  const path = join(dir, name);
  if (op === "read") {
    try {
      const [content, info] = await Promise.all([readFile(path, "utf8"), stat(path)]);
      return { status: 200, body: { text: content, modified: info.mtimeMs } };
    } catch (err) {
      if (isMissing(err)) return { status: 404, body: { error: "missing" } };
      throw err;
    }
  }
  if (op === "write" && typeof text === "string") {
    await putFile(dir, name, text);
    return { status: 200, body: { modified: (await stat(path)).mtimeMs } };
  }
  return { status: 400, body: { error: "request" } };
}

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BYTES) throw new Error("too large");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}") as unknown;
}

/** Whether a request comes from the page this server gives out, on this computer. */
export const isOwnPage = (req: Pick<IncomingMessage, "method" | "headers">): boolean =>
  req.method === "POST" &&
  LOCAL.test(req.headers.host ?? "") &&
  req.headers[SAVES_HEADER] === "1" &&
  (!req.headers.origin || new URL(req.headers.origin).host === req.headers.host);

/** Answers the requests of the page under `path`, each named by what follows it. */
export function pageServer(
  name: string,
  path: string,
  answerTo: (op: string, input: unknown) => Promise<SavesAnswer>,
): Plugin {
  const handle = (req: IncomingMessage, res: ServerResponse, next: () => void): void => {
    const url = (req.url ?? "").split("?")[0] ?? "";
    if (!url.startsWith(path)) {
      next();
      return;
    }
    const send = ({ status, body }: SavesAnswer): void => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify(body));
    };
    const answer = async (): Promise<SavesAnswer> =>
      isOwnPage(req)
        ? answerTo(url.slice(path.length), await bodyOf(req))
        : { status: 403, body: { error: "forbidden" } };
    answer().then(send, (err: unknown) =>
      send({ status: 500, body: { error: err instanceof Error ? err.message : String(err) } }),
    );
  };
  return {
    name,
    configureServer: (server) => void server.middlewares.use(handle),
    configurePreviewServer: (server) => void server.middlewares.use(handle),
  };
}

export const savesFolder = (dir: string): Plugin =>
  pageServer("harness-saves", SAVES_PATH, (op, input) => answerSaves(dir, op, input));
