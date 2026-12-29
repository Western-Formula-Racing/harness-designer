import { randomUUID } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { DesktopFile } from "../../src/app/desktop";

/**
 * The person's drawings on disk. For many of them this is the only copy, so a
 * file is replaced whole or left as it was, and only files picked in a system
 * dialog can be named at all.
 */
export interface Files {
  /** Allow a path the person has just picked. */
  grant(path: string): Promise<DesktopFile>;
  known(path: string): Promise<DesktopFile | null>;
  stat(path: string): Promise<{ modified: number; size: number }>;
  read(path: string): Promise<{ text: string; modified: number }>;
  write(path: string, text: string): Promise<{ modified: number }>;
}

/** What is used of `node:fs/promises`, so that a test can make any of it fail. */
export type FileSystem = Pick<
  typeof nodeFs,
  "access" | "mkdir" | "open" | "readFile" | "readlink" | "realpath" | "rename" | "rm" | "stat"
>;

export interface FilesOptions {
  /** Where the picked paths are remembered between runs. */
  grantsFile: string;
  /** For tests: replaces some of the file system's functions. */
  fs?: Partial<FileSystem>;
}

const MAX_BYTES = 64 * 1024 * 1024;
/** The page goes back only to its last file: the fewer it may touch without a question, the better. */
const MAX_GRANTS = 10;
/** Pauses between attempts, in milliseconds: about a second and a half in all. */
const RETRY_AFTER = [20, 50, 100, 200, 400, 800];
/** What Windows answers while a sync client or an antivirus holds a file. */
const HELD = ["EPERM", "EACCES", "EBUSY"];

/** An error whose message is meant for the person, as it is. */
class Refusal extends Error {}

const codeOf = (err: unknown): string => String((err as NodeJS.ErrnoException | null)?.code ?? "");

/** System errors carry paths and jargon; the page shows the message, so it gets plain words. */
function plainly(err: unknown, action: "read" | "written"): Error {
  if (err instanceof Refusal) return err;
  const code = codeOf(err);
  const say = (message: string): Error => new Error(message, { cause: err });
  if (code === "ENOENT" || code === "ENOTDIR") {
    return say(action === "read" ? "The file is no longer there" : "The folder is no longer there");
  }
  if (HELD.includes(code)) {
    return say(`The file could not be ${action}: no permission, or another program is using it`);
  }
  if (code === "EROFS") return say("The disk is read-only");
  if (code === "ENOSPC" || code === "EDQUOT") return say("The disk is full");
  return say(`The file could not be ${action}${code ? ` (${code})` : ""}`);
}

/** The one spelling of a path that everything below works with. */
function checked(path: string): string {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) {
    throw new Refusal("Not a full file path");
  }
  const full = resolve(path);
  if (!/\.json$/i.test(full)) throw new Refusal("Only .json files can be used");
  return full;
}

/** Equal for names that a Mac or Windows disk may take for the same one. */
const fold = (path: string): string => path.normalize("NFC").toLowerCase();

/** Runs tasks with the same key one at a time, in the order they were asked for. */
function createQueue(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return (key, task) => {
    const run = (last.get(key) ?? Promise.resolve()).then(task);
    // the next one goes ahead whether or not this one worked
    const done = run
      .catch(() => undefined)
      .then(() => {
        if (last.get(key) === done) last.delete(key);
      });
    last.set(key, done);
    return run;
  };
}

async function retry<T>(codes: string[], task: () => Promise<T>): Promise<T> {
  for (const pause of RETRY_AFTER) {
    try {
      return await task();
    } catch (err) {
      if (!codes.includes(codeOf(err))) throw err;
      await wait(pause);
    }
  }
  return task();
}

/** Makes `bytes` the whole content of an open file, and waits until the disk has it. */
async function fill(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let at = 0;
  while (at < bytes.length) {
    at += (await handle.write(bytes, at, bytes.length - at, at)).bytesWritten;
  }
  await handle.truncate(bytes.length);
  try {
    await handle.sync();
  } catch (err) {
    // some network drives have no such request; any other failure is a real one
    if (!["EINVAL", "ENOSYS", "ENOTSUP", "EOPNOTSUPP"].includes(codeOf(err))) throw err;
  }
}

export function createFiles(options: FilesOptions): Files {
  const fs: FileSystem = { ...nodeFs, ...options.fs };
  const grantsFile = resolve(options.grantsFile);

  // Two lines to wait in. The first is joined at once, by the name asked for,
  // which keeps the order of the calls. The second is by the file that turned
  // out to be behind the name, since a link and its target are the same file.
  const byName = createQueue();
  const byTarget = createQueue();

  /**
   * The file at the end of a link, which need not exist yet; the path itself
   * when it is no link. Renaming over the link would put a file in its place.
   *
   * `realpath` is asked only when there is a link: it fails on some of the
   * virtual drives that sync clients make on Windows.
   */
  async function behindLinks(path: string): Promise<string> {
    let at = path;
    for (let links = 0; links < 40; links++) {
      const link = await fs.readlink(at).catch(() => null);
      if (link === null) return at;
      at = resolve(await fs.realpath(dirname(at)), link);
    }
    throw new Refusal("The link leads nowhere");
  }

  /**
   * The way for a file in a folder that takes no new ones. It costs the
   * guarantee: if the computer stops halfway, the file is left part new and part
   * old. A failure the program lives through, like a full disk, is undone by
   * putting the old content back, as far as the disk allows.
   */
  async function writeInPlace(target: string, bytes: Uint8Array): Promise<void> {
    const before = await fs.readFile(target);
    const handle = await fs.open(target, "r+");
    try {
      await fill(handle, bytes);
    } catch (err) {
      await fill(handle, before).catch(() => undefined);
      throw err;
    } finally {
      await handle.close();
    }
  }

  /** Puts `bytes` in place of a file, all or nothing. Returns when it was modified. */
  async function replace(target: string, bytes: Uint8Array): Promise<number> {
    const old = await fs.stat(target).catch((err: unknown) => {
      if (codeOf(err) === "ENOENT") return null;
      throw err;
    });
    if (old && !old.isFile()) throw new Refusal("This is not a file");
    // a rename asks only the folder, and would go over a file protected from writing
    if (old) await fs.access(target, nodeFs.constants.W_OK);

    // beside the target, because a rename cannot cross disks; a short name of
    // its own, because the target's may already be as long as names can be
    const aside = join(dirname(target), `.harness-${randomUUID()}.tmp`);
    const mode = old ? old.mode & 0o777 : 0o666;
    let handle: FileHandle;
    try {
      handle = await fs.open(aside, "wx", mode);
    } catch (err) {
      if (!old || !["EACCES", "EPERM", "EROFS"].includes(codeOf(err))) throw err;
      await writeInPlace(target, bytes);
      return (await fs.stat(target)).mtimeMs;
    }
    try {
      try {
        // the umask may have taken something away; a disk without modes refuses, and has none to keep
        if (old) await handle.chmod(mode).catch(() => undefined);
        await fill(handle, bytes);
      } finally {
        await handle.close();
      }
      await retry(HELD, () => fs.rename(aside, target));
    } catch (err) {
      await retry(HELD, () => fs.rm(aside, { force: true })).catch(() => undefined);
      throw err;
    }
    await flushFolder(dirname(target));
    return (await fs.stat(target)).mtimeMs;
  }

  /** Makes the rename itself last through a power cut. Windows has no such thing, and needs none. */
  async function flushFolder(folder: string): Promise<void> {
    const handle = await fs.open(folder, "r").catch(() => null);
    if (!handle) return;
    await handle.sync().catch(() => undefined);
    await handle.close().catch(() => undefined);
  }

  const save = async (path: string, bytes: Uint8Array): Promise<number> => {
    const target = await behindLinks(path);
    return byTarget(fold(target), () => replace(target, bytes));
  };

  /** The picked paths, latest first. A missing or damaged file only means picking again. */
  async function loadGrants(): Promise<string[]> {
    try {
      const text = await retry(["EBUSY"], () => fs.readFile(grantsFile, "utf8"));
      const list: unknown = JSON.parse(text);
      if (!Array.isArray(list)) return [];
      return list.flatMap((path: string) => {
        try {
          return [checked(path)];
        } catch {
          return [];
        }
      });
    } catch {
      return [];
    }
  }
  let loading: Promise<string[]> | undefined;
  const grants = (): Promise<string[]> => (loading ??= loadGrants());

  const sameFile = async (a: string, b: string): Promise<boolean> => {
    try {
      const [one, two] = await Promise.all([fs.stat(a, { bigint: true }), fs.stat(b, { bigint: true })]);
      // zero is how a disk that does not number its files says so
      return one.ino !== 0n && one.ino === two.ino && one.dev === two.dev;
    } catch {
      return false;
    }
  };

  /**
   * The picked path that `path` stands for, or null.
   *
   * Whether case matters depends on the disk, not on the system, so a name that
   * differs only in case counts when the disk says it is the same file. What is
   * used from there on is always the path that was picked.
   */
  async function granted(path: string): Promise<string | null> {
    const list = await grants();
    if (list.includes(path)) return path;
    for (const other of list) {
      if (fold(other) === fold(path) && (await sameFile(other, path))) return other;
    }
    return null;
  }

  async function mustBeGranted(path: string): Promise<string> {
    const found = await granted(path);
    if (found === null) throw new Refusal("This file has not been picked yet: open it first");
    // a link called .json may lead to a file that is no drawing
    checked(await behindLinks(found));
    return found;
  }

  const describe = (path: string): DesktopFile => ({ path, name: basename(path) });

  return {
    async grant(path) {
      const full = checked(path);
      return byName(fold(grantsFile), async () => {
        const list = await grants();
        const at = list.indexOf(full);
        if (at >= 0) list.splice(at, 1);
        // all of them count until the app is closed; only the latest are remembered
        list.unshift(full);
        try {
          await fs.mkdir(dirname(grantsFile), { recursive: true });
          const text = JSON.stringify(list.slice(0, MAX_GRANTS), null, 2);
          await save(grantsFile, Buffer.from(text, "utf8"));
        } catch (err) {
          // not being remembered next time is no reason to refuse the file now
          console.warn("The picked files could not be remembered:", err);
        }
        return describe(full);
      });
    },

    async known(path) {
      try {
        const found = await granted(checked(path));
        return found !== null && (await fs.stat(found)).isFile() ? describe(found) : null;
      } catch {
        return null;
      }
    },

    async stat(path) {
      const file = await mustBeGranted(checked(path));
      try {
        const info = await fs.stat(file);
        return { modified: info.mtimeMs, size: info.size };
      } catch (err) {
        throw plainly(err, "read");
      }
    },

    async read(path) {
      const full = checked(path);
      // in line with the writes, so as never to see one halfway
      return byName(fold(full), async () => {
        const file = await mustBeGranted(full);
        try {
          // The time is taken before the content. If another program writes in
          // between, the file looks changed later, rather than its change unseen.
          const info = await fs.stat(file);
          if (!info.isFile()) throw new Refusal("This is not a file");
          if (info.size > MAX_BYTES) throw new Refusal("The file is too large (over 64 MB)");
          const bytes = await retry(["EBUSY"], () => fs.readFile(file));
          return { text: decode(bytes), modified: info.mtimeMs };
        } catch (err) {
          throw plainly(err, "read");
        }
      });
    },

    async write(path, text) {
      const full = checked(path);
      return byName(fold(full), async () => {
        const file = await mustBeGranted(full);
        try {
          const bytes = Buffer.from(text, "utf8");
          // it could not be opened again
          if (bytes.length > MAX_BYTES) throw new Refusal("The drawing is too large (over 64 MB)");
          return { modified: await save(file, bytes) };
        } catch (err) {
          throw plainly(err, "written");
        }
      });
    },
  };
}

/**
 * The text of a file, exactly, but for a byte order mark: some Windows editors
 * put one in front, `JSON.parse` chokes on it, and it says nothing in UTF-8. The
 * next save leaves it out.
 *
 * Bytes that are not UTF-8 are refused. Reading them anyway would put
 * replacement characters in the drawing, and saving would make that final.
 */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Refusal("The file is not UTF-8 text");
  }
}
