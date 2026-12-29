import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFiles, type Files, type FileSystem } from "../desktop/src/files";

const { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, truncate, writeFile } = nodeFs;

let dir = "";
let grantsFile = "";
let drawing = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "harness-files-"));
  grantsFile = join(dir, "settings", "grants.json");
  await mkdir(join(dir, "work"));
  drawing = join(dir, "work", "drawing.json");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const open = (fs?: Partial<FileSystem>): Files => createFiles({ grantsFile, fs });
const failure = (code: string): Error => Object.assign(new Error(`${code}: ${drawing}`), { code });
const inWork = (): Promise<string[]> => readdir(join(dir, "work"));

/** The file system, with the folder of the drawing taking no new files. */
const closedFolder: Partial<FileSystem> = {
  open: (path, flags, mode) =>
    String(path).endsWith(".tmp") && String(path).includes(`${sep}work${sep}`)
      ? Promise.reject(failure("EACCES"))
      : nodeFs.open(path, flags, mode),
};

/** Makes a link, or says that this system does not let us (Windows, without the right to). */
async function linked(target: string, path: string): Promise<boolean> {
  try {
    await symlink(target, path, "file");
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EPERM") return false;
    throw err;
  }
}

describe("reading and writing", () => {
  it.each([
    ["plain", '{"a":1}'],
    ["empty", ""],
    ["unicode", '{"n":"Käbel ≥ 0,5 mm² 線束 🚗 e\u0301 \u2028"}'],
    ["line ends", "{\r\n\t}\n\r\n"],
    ["a mark in the middle", '{"n":"\ufeff"}'],
    ["large", JSON.stringify("線".repeat(500_000))],
  ])("gives back exactly what was written: %s", async (_name, text) => {
    const files = open();
    await files.grant(drawing);
    const { modified } = await files.write(drawing, text);
    expect(await files.read(drawing)).toEqual({ text, modified });
    expect(await readFile(drawing, "utf8")).toBe(text);
    expect(await inWork()).toEqual(["drawing.json"]);
  });

  it("replaces a longer file whole", async () => {
    const files = open();
    await files.grant(drawing);
    await files.write(drawing, "a long content");
    await files.write(drawing, "short");
    expect((await files.read(drawing)).text).toBe("short");
  });

  it("leaves out a byte order mark, which JSON.parse chokes on", async () => {
    await writeFile(drawing, '\ufeff{"a":1}');
    const files = open();
    await files.grant(drawing);
    expect(JSON.parse((await files.read(drawing)).text)).toEqual({ a: 1 });
  });

  it("refuses what is not UTF-8, rather than damage it at the next save", async () => {
    await writeFile(drawing, Buffer.from([0x22, 0xe9, 0x22]));
    const files = open();
    await files.grant(drawing);
    await expect(files.read(drawing)).rejects.toThrow("The file is not UTF-8 text");
  });

  it("refuses a folder", async () => {
    await mkdir(drawing);
    const files = open();
    await files.grant(drawing);
    await expect(files.read(drawing)).rejects.toThrow("This is not a file");
    await expect(files.write(drawing, "x")).rejects.toThrow("This is not a file");
    expect(await files.known(drawing)).toBeNull();
  });

  it("refuses an unreasonable size, both ways", async () => {
    await writeFile(drawing, "");
    await truncate(drawing, 64 * 1024 * 1024 + 1);
    const files = open();
    await files.grant(drawing);
    await expect(files.read(drawing)).rejects.toThrow("too large");
    await writeFile(drawing, "old");
    await expect(files.write(drawing, "x".repeat(64 * 1024 * 1024 + 1))).rejects.toThrow("too large");
    expect(await readFile(drawing, "utf8")).toBe("old");
  });

  it("says in plain words that a file or its folder is gone", async () => {
    const files = open();
    await files.grant(drawing);
    await expect(files.read(drawing)).rejects.toThrow(/^The file is no longer there$/);
    await rm(join(dir, "work"), { recursive: true });
    await expect(files.write(drawing, "x")).rejects.toThrow(/^The folder is no longer there$/);
  });

  it.skipIf(process.platform === "win32")("keeps the file's mode", async () => {
    await writeFile(drawing, "old");
    const files = open();
    await files.grant(drawing);
    // one narrower and one wider than the usual umask gives
    for (const mode of [0o600, 0o666]) {
      await chmod(drawing, mode);
      await files.write(drawing, "new");
      expect((await stat(drawing)).mode & 0o777).toBe(mode);
    }
  });

  it("writes one at a time, in order", async () => {
    let writing = 0;
    let most = 0;
    let calls = 0;
    const files = open({
      rename: async (from, to) => {
        most = Math.max(most, ++writing);
        // the earlier ones are the slower ones, so that without a line they would end last
        if (to === drawing) await new Promise((done) => setTimeout(done, 20 - 2 * calls++));
        await nodeFs.rename(from, to);
        writing--;
      },
    });
    await files.grant(drawing);
    const seen = Array.from({ length: 10 }, async (_, i) => {
      await files.write(drawing, `version ${i}`);
      return i;
    });
    const read = files.read(drawing);
    await Promise.all(seen);
    expect(most).toBe(1);
    expect((await read).text).toBe("version 9");
    expect(await readFile(drawing, "utf8")).toBe("version 9");
    expect(await inWork()).toEqual(["drawing.json"]);
  });
});

describe("when the disk does not cooperate", () => {
  it.each(["EPERM", "EBUSY", "EACCES"])("tries again after %s", async (code) => {
    let left = 3;
    const files = open({
      rename: (from, to) =>
        to === drawing && left-- > 0 ? Promise.reject(failure(code)) : nodeFs.rename(from, to),
    });
    await files.grant(drawing);
    await files.write(drawing, "new");
    expect(left).toBe(-1);
    expect(await readFile(drawing, "utf8")).toBe("new");
    expect(await inWork()).toEqual(["drawing.json"]);
  });

  it.each(["EPERM", "EIO"])("keeps the old file when the rename fails: %s", async (code) => {
    await writeFile(drawing, "old");
    const files = open({
      rename: (from, to) => (to === drawing ? Promise.reject(failure(code)) : nodeFs.rename(from, to)),
    });
    await files.grant(drawing);
    const error = await files.write(drawing, "new").catch((err: unknown) => err as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^The file could not be written/);
    expect((error as Error).message).not.toContain(dir);
    expect(await readFile(drawing, "utf8")).toBe("old");
    expect(await inWork()).toEqual(["drawing.json"]);
  });

  it("goes on with the next write after one that failed", async () => {
    let failed = false;
    const files = open({
      rename: (from, to) => {
        if (to !== drawing || failed) return nodeFs.rename(from, to);
        failed = true;
        return Promise.reject(failure("EIO"));
      },
    });
    await files.grant(drawing);
    const first = files.write(drawing, "one");
    const second = files.write(drawing, "two");
    await expect(first).rejects.toThrow();
    await second;
    expect(await readFile(drawing, "utf8")).toBe("two");
  });

  /** A disk that fills up after a few bytes of the first write to a matching file. */
  const fullDisk = (matches: (path: string) => boolean): Partial<FileSystem> => {
    let full = false;
    return {
      open: async (path, flags, mode) => {
        const handle = await nodeFs.open(path, flags, mode);
        if (!matches(String(path)) || flags === "r") return handle;
        const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<{ bytesWritten: number }>;
        const limited = async (bytes: Buffer, from: number, length: number, at: number) => {
          if (full) return write(bytes, from, length, at);
          full = true;
          await write(bytes, from, 2, at);
          throw failure("ENOSPC");
        };
        return Object.assign(handle, { write: limited });
      },
    };
  };

  it("keeps the old file when the disk is full", async () => {
    await writeFile(drawing, "old content");
    const files = open(fullDisk((path) => path.includes(`${sep}work${sep}`)));
    await files.grant(drawing);
    await expect(files.write(drawing, "new")).rejects.toThrow(/^The disk is full$/);
    expect(await readFile(drawing, "utf8")).toBe("old content");
    expect(await inWork()).toEqual(["drawing.json"]);
  });

  it("writes in place when the folder takes no new files", async () => {
    await writeFile(drawing, "a long old content");
    const files = open(closedFolder);
    await files.grant(drawing);
    await files.write(drawing, "new");
    expect(await readFile(drawing, "utf8")).toBe("new");
    expect(await inWork()).toEqual(["drawing.json"]);
  });

  it("puts the old content back when writing in place fails", async () => {
    await writeFile(drawing, "old content");
    const full = fullDisk((path) => path === drawing);
    const files = open({
      open: (path, flags, mode) =>
        String(path).endsWith(".tmp") ? closedFolder.open!(path, flags, mode) : full.open!(path, flags, mode),
    });
    await files.grant(drawing);
    await expect(files.write(drawing, "new")).rejects.toThrow("The disk is full");
    expect(await readFile(drawing, "utf8")).toBe("old content");
  });

  it("does not make a new file in a folder that takes none", async () => {
    const files = open(closedFolder);
    await files.grant(drawing);
    await expect(files.write(drawing, "new")).rejects.toThrow("no permission");
    expect(await inWork()).toEqual([]);
  });

  it("leaves a file protected from writing alone", async () => {
    await writeFile(drawing, "old");
    const files = open({
      access: (path, mode) =>
        path === drawing ? Promise.reject(failure("EACCES")) : nodeFs.access(path, mode),
    });
    await files.grant(drawing);
    await expect(files.write(drawing, "new")).rejects.toThrow("no permission");
    expect(await readFile(drawing, "utf8")).toBe("old");
    expect(await inWork()).toEqual(["drawing.json"]);
  });
});

describe("links", () => {
  it("writes to the file behind a link, which stays a link", async (context) => {
    const real = join(dir, "real.json");
    await writeFile(real, "old");
    if (!(await linked(real, drawing))) return context.skip();
    const files = open();
    await files.grant(drawing);
    await files.write(drawing, "new");
    expect((await nodeFs.lstat(drawing)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toBe("new");
    expect((await files.read(drawing)).text).toBe("new");
  });

  it("refuses a link called .json that leads to something else", async (context) => {
    const other = join(dir, "work", "settings.cfg");
    await writeFile(other, "mine");
    if (!(await linked(other, drawing))) return context.skip();
    const files = open();
    await files.grant(drawing);
    await expect(files.read(drawing)).rejects.toThrow();
    await expect(files.write(drawing, "theirs")).rejects.toThrow();
    expect(await readFile(other, "utf8")).toBe("mine");
  });

  it("follows a relative link from the folder it is really in", async (context) => {
    // work/away -> elsewhere/deep, and in there drawing.json -> ../real.json
    await mkdir(join(dir, "elsewhere", "deep"), { recursive: true });
    const inside = join(dir, "elsewhere", "deep", "drawing.json");
    if (!(await linked(join("..", "real.json"), inside))) return context.skip();
    await symlink(join(dir, "elsewhere", "deep"), join(dir, "work", "away"), "junction");
    const path = join(dir, "work", "away", "drawing.json");
    const files = open();
    await files.grant(path);
    // the first time the link leads to a file that is not there yet
    for (const text of ["one", "two"]) {
      await files.write(path, text);
      expect(await readFile(join(dir, "elsewhere", "real.json"), "utf8")).toBe(text);
    }
    expect((await nodeFs.lstat(inside)).isSymbolicLink()).toBe(true);
    expect(await inWork()).toEqual(["away"]);
  });

  it("gives up on links that go round in a circle", async (context) => {
    const other = join(dir, "work", "other.json");
    if (!(await linked(other, drawing))) return context.skip();
    await linked(drawing, other);
    const files = open();
    await files.grant(drawing);
    await expect(files.write(drawing, "x")).rejects.toThrow("The link leads nowhere");
  });
});

describe("only what was picked", () => {
  it("refuses a file that was not", async () => {
    await writeFile(drawing, "secret");
    const files = open();
    await expect(files.read(drawing)).rejects.toThrow("has not been picked");
    await expect(files.write(drawing, "x")).rejects.toThrow("has not been picked");
    expect(await files.known(drawing)).toBeNull();
    expect(await readFile(drawing, "utf8")).toBe("secret");
  });

  it("sees through a path that climbs out", async () => {
    const other = join(dir, "other.json");
    await writeFile(other, "secret");
    await writeFile(drawing, "mine");
    const files = open();
    await files.grant(drawing);
    const climbing = [dir, "work", "drawing.json", "..", "..", "other.json"].join(sep);
    await expect(files.read(climbing)).rejects.toThrow("has not been picked");
    await expect(files.write(climbing, "x")).rejects.toThrow("has not been picked");
    // and the long way round to a picked file is still that file
    const round = [dir, "work", "..", "work", "drawing.json"].join(sep);
    expect((await files.read(round)).text).toBe("mine");
    expect(await files.known(round)).toEqual({ path: drawing, name: "drawing.json" });
  });

  it("refuses relative paths, other kinds of file and nonsense", async () => {
    const files = open();
    const bad = ["drawing.json", "", join(dir, "a.txt"), `${drawing}\0`, `${drawing}\0.json`];
    for (const path of [...bad, null as unknown as string]) {
      await expect(files.grant(path)).rejects.toThrow();
      await expect(files.read(path)).rejects.toThrow();
      await expect(files.write(path, "x")).rejects.toThrow();
      expect(await files.known(path)).toBeNull();
    }
  });

  it("knows a picked file only while it is there", async () => {
    const files = open();
    expect(await files.grant(drawing)).toEqual({ path: drawing, name: basename(drawing) });
    expect(await files.known(drawing)).toBeNull();
    await files.write(drawing, "{}");
    expect(await files.known(drawing)).toEqual({ path: drawing, name: "drawing.json" });
    await rm(drawing);
    expect(await files.known(drawing)).toBeNull();
  });

  it("takes another case for the same file only when the disk does", async () => {
    const shouted = join(dir, "work", "DRAWING.json");
    await writeFile(drawing, "mine");
    const ignoresCase = await stat(shouted).then(
      () => true,
      () => false,
    );
    const files = open();
    await files.grant(drawing);
    if (!ignoresCase) {
      await writeFile(shouted, "secret");
      expect(await files.known(shouted)).toBeNull();
      await expect(files.read(shouted)).rejects.toThrow("has not been picked");
      await expect(files.write(shouted, "x")).rejects.toThrow("has not been picked");
      expect(await readFile(drawing, "utf8")).toBe("mine");
      // a second name for one file is what a disk that ignores case looks like
      await rm(shouted);
      await link(drawing, shouted);
    }
    expect(await files.known(shouted)).toEqual({ path: drawing, name: "drawing.json" });
    expect((await files.read(shouted)).text).toBe("mine");
  });
});

describe("remembering", () => {
  it("still knows the file the next time", async () => {
    const first = open();
    await first.grant(drawing);
    await first.write(drawing, "{}");
    const next = open();
    expect(await next.known(drawing)).toEqual({ path: drawing, name: "drawing.json" });
    expect((await next.read(drawing)).text).toBe("{}");
  });

  it("loses none of the files picked at the same time", async () => {
    const paths = Array.from({ length: 8 }, (_, i) => join(dir, "work", `${i}.json`));
    await Promise.all(paths.map((path) => writeFile(path, "{}")));
    const files = open();
    await Promise.all(paths.map((path) => files.grant(path)));
    const next = open();
    for (const path of paths) expect(await next.known(path)).not.toBeNull();
    expect(await readdir(join(dir, "settings"))).toEqual(["grants.json"]);
  });

  it("remembers the latest 10, and forgets none before the app is closed", async () => {
    const paths = Array.from({ length: 12 }, (_, i) => join(dir, "work", `${i}.json`));
    await Promise.all(paths.map((path) => writeFile(path, "{}")));
    const files = open();
    for (const path of paths) await files.grant(path);
    await files.grant(paths[1]!); // picked again: the latest now
    expect(await files.known(paths[0]!)).not.toBeNull();
    const next = open();
    const kept = await Promise.all(paths.map((path) => next.known(path)));
    expect(kept.flatMap((file, i) => (file ? [] : [i]))).toEqual([0, 2]);
  });

  it.each(["", "{ half", "null", '{"a":1}', "\0\0\0"])(
    "starts over from a damaged list: %j",
    async (text) => {
      await mkdir(join(dir, "settings"));
      await writeFile(grantsFile, text);
      await writeFile(drawing, "{}");
      const files = open();
      expect(await files.known(drawing)).toBeNull();
      await files.grant(drawing);
      expect(await open().known(drawing)).not.toBeNull();
    },
  );

  it("keeps what is sound in a list with nonsense in it", async () => {
    await mkdir(join(dir, "settings"));
    await writeFile(grantsFile, JSON.stringify([1, null, "x.json", join(dir, "a.txt"), drawing]));
    await writeFile(drawing, "{}");
    expect(await open().known(drawing)).not.toBeNull();
  });

  it("lets the file be used even if it cannot be remembered", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const files = open({ mkdir: () => Promise.reject<undefined>(failure("EACCES")) });
    await files.grant(drawing);
    await files.write(drawing, "{}");
    expect((await files.read(drawing)).text).toBe("{}");
    expect(warned).toHaveBeenCalledOnce();
  });
});
