import * as fs from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { crc32 } from "node:zlib";

/** What the server asks of a disk. Tests hand in one that fails. */
export type Disk = Pick<
  typeof fs,
  "open" | "readFile" | "rename" | "mkdir" | "readdir" | "rm" | "stat" | "statfs"
>;

export const realDisk: Disk = fs;

/** The disk said no. What was being saved must be taken as not saved. */
export class StorageError extends Error {}

/** What is on the disk is not what was written there. */
export class DamagedError extends Error {}

export async function writeAll(file: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  let done = 0;
  while (done < bytes.length) {
    const { bytesWritten } = await file.write(bytes, done, bytes.length - done, position + done);
    if (bytesWritten === 0) throw new StorageError("the disk took nothing");
    done += bytesWritten;
  }
}

/** Without this a new or renamed file can be missing from its folder after a power cut. */
export async function flushFolder(disk: Disk, folder: string): Promise<void> {
  // Windows cannot open a folder. Nobody runs the server for others there.
  if (process.platform === "win32") return;
  const handle = await disk.open(folder, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeAndFlush(disk: Disk, path: string, bytes: Uint8Array): Promise<void> {
  const file = await disk.open(path, "w", 0o600);
  try {
    await writeAll(file, bytes, 0);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Replaces a file so that whatever happens there is a whole one: the old or the new. */
export async function replaceFile(disk: Disk, path: string, bytes: Uint8Array): Promise<void> {
  const aside = `${path}.new`;
  try {
    await writeAndFlush(disk, aside, bytes);
    await disk.rename(aside, path);
  } catch (error) {
    // on a full disk half a file would keep the room that is needed to go on
    await disk.rm(aside, { force: true }).catch(() => undefined);
    throw error;
  }
  await flushFolder(disk, dirname(path));
}

/* ---------------- lines with a checksum ---------------- */

const SPACE = 0x20;
export const NEWLINE = 0x0a;
/** eight digits and a space */
export const FRAME = 9;

export function checksum(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, "0");
}

/** One line: its checksum, then the text, which must have no line break in it. JSON never has. */
export function frame(text: string): Buffer {
  const body = Buffer.from(text, "utf8");
  return Buffer.concat([Buffer.from(`${checksum(body)} `, "latin1"), body, Buffer.from("\n", "latin1")]);
}

/** The text of a line without its line break, or null when it is not what was written. */
export function unframe(line: Buffer): Buffer | null {
  if (line.length < FRAME || line[FRAME - 1] !== SPACE) return null;
  const body = line.subarray(FRAME);
  return line.toString("latin1", 0, FRAME - 1) === checksum(body) ? body : null;
}

/** Reads a small file that holds one line. Null when there is none. */
export async function readRecord<T>(disk: Disk, path: string): Promise<T | null> {
  let bytes: Buffer;
  try {
    bytes = await disk.readFile(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const body = bytes.at(-1) === NEWLINE ? unframe(bytes.subarray(0, -1)) : null;
  if (!body) throw new DamagedError(`${path} is damaged`);
  return JSON.parse(body.toString("utf8")) as T;
}

export function writeRecord(disk: Disk, path: string, value: unknown): Promise<void> {
  return replaceFile(disk, path, frame(JSON.stringify(value)));
}

export function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}
