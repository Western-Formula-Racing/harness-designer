import * as fs from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { realDisk, type Disk } from "../disk.ts";

export type Operation = "write" | "sync" | "rename" | "open" | "flush-folder";

export function noSpace(): Error {
  return Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
}

/**
 * The real disk with somebody in between, who can refuse, wait, and knows what
 * was flushed. `imageAfterPowerCut` makes the folder as it can look when the
 * power goes at this moment: what was not flushed is there, half there or gone,
 * a whole folder too when the one around it was not flushed.
 */
export class TestDisk implements Disk {
  /** Called before every operation. Throwing refuses it, a promise holds it up. */
  meddle: (operation: Operation, path: string) => void | Promise<void> = () => undefined;
  readonly log: { operation: Operation; path: string }[] = [];
  private readonly written = new Map<string, number>();
  private readonly flushed = new Map<string, number>();
  /** made or replaced, and the folder was not flushed since: what was there before */
  private readonly entries = new Map<string, Buffer | null>();
  /** the same for folders. What was there before is never one of ours, so it is only gone */
  private readonly folders = new Set<string>();

  readFile = realDisk.readFile;
  readdir = realDisk.readdir;
  stat = realDisk.stat;
  rm = realDisk.rm;
  statfs = realDisk.statfs;

  mkdir = (async (path: string, options?: fs.MakeDirectoryOptions): Promise<string | undefined> => {
    if (!fs.existsSync(path)) this.folders.add(path);
    return realDisk.mkdir(path, options);
  }) as Disk["mkdir"];

  private async step(operation: Operation, path: string): Promise<void> {
    await this.meddle(operation, path);
    this.log.push({ operation, path });
  }

  open = (async (path: string, flags?: string, mode?: number): Promise<FileHandle> => {
    const isFolder = fs.existsSync(path) && fs.statSync(path).isDirectory();
    if (!isFolder) await this.step("open", path);
    if (flags?.startsWith("w")) {
      if (!this.entries.has(path) && !fs.existsSync(path)) this.entries.set(path, null);
      this.written.set(path, 0);
      this.flushed.set(path, 0);
    } else if (!isFolder && !this.flushed.has(path)) {
      this.written.set(path, fs.statSync(path).size);
      this.flushed.set(path, fs.statSync(path).size);
    }
    const file = await realDisk.open(path, flags, mode);
    return new Proxy(file, {
      get: (target, name) => {
        if (name === "write") {
          return async (bytes: Buffer, offset: number, length: number, position: number) => {
            await this.step("write", path);
            const result = await target.write(bytes, offset, length, position);
            this.written.set(path, Math.max(this.written.get(path) ?? 0, position + result.bytesWritten));
            return result;
          };
        }
        if (name === "truncate") {
          return async (size: number) => {
            await target.truncate(size);
            this.written.set(path, size);
          };
        }
        if (name === "sync") {
          return async () => {
            await this.step(isFolder ? "flush-folder" : "sync", path);
            const size = this.written.get(path) ?? 0;
            await target.sync();
            if (!isFolder) this.flushed.set(path, size);
            else
              for (const made of [this.entries, this.folders])
                for (const one of made.keys()) if (dirname(one) === path) made.delete(one);
          };
        }
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === "function" ? (value as () => unknown).bind(target) : value;
      },
    });
  }) as unknown as Disk["open"];

  rename = (async (from: string, to: string): Promise<void> => {
    await this.step("rename", to);
    const isFolder = fs.statSync(from).isDirectory();
    const old = isFolder || !fs.existsSync(to) ? null : fs.readFileSync(to);
    fs.renameSync(from, to);
    this.entries.delete(from);
    this.folders.delete(from);
    const move = <T>(paths: Map<string, T>): void => {
      for (const [path, value] of [...paths]) {
        if (path !== from && !path.startsWith(`${from}/`)) continue;
        paths.delete(path);
        paths.set(to + path.slice(from.length), value);
      }
    };
    move(this.written);
    move(this.flushed);
    move(this.entries);
    if (isFolder) this.folders.add(to);
    else if (!this.entries.has(to)) this.entries.set(to, old);
  }) as Disk["rename"];

  /**
   * Copies `folder` to `image` in one go, so that nothing happens in between.
   * With a `random` that only says 0 everything is lost that can be.
   */
  imageAfterPowerCut(folder: string, image: string, random: () => number): void {
    fs.cpSync(folder, image, { recursive: true });
    const inImage = (path: string): string => join(image, path.slice(folder.length));
    for (const [path, size] of this.flushed) {
      if (!path.startsWith(folder) || !fs.existsSync(inImage(path))) continue;
      const now = fs.statSync(inImage(path)).size;
      if (now > size) fs.truncateSync(inImage(path), size + Math.floor(random() * (now - size + 1)));
    }
    for (const [path, old] of this.entries) {
      if (!path.startsWith(folder) || !fs.existsSync(dirname(inImage(path))) || random() >= 0.5) continue;
      if (old) fs.writeFileSync(inImage(path), old);
      else fs.rmSync(inImage(path), { force: true });
    }
    for (const path of this.folders)
      if (path.startsWith(folder) && random() < 0.5)
        fs.rmSync(inImage(path), { recursive: true, force: true });
  }
}

/** The same numbers for the same seed, so that a failure can be had again. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
