import type { FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import type { Person, Version } from "../src/collab/types.ts";
import {
  DamagedError,
  NEWLINE,
  StorageError,
  flushFolder,
  frame,
  isMissing,
  replaceFile,
  unframe,
  writeAll,
  writeAndFlush,
  type Disk,
} from "./disk.ts";
import { changesText, readOwnChanges, type Piece } from "./text.ts";

/**
 * The list of edits of one project, on disk and in memory.
 *
 * `log.ndjson` is the truth. Line 0 is the drawing the project began with, line n
 * is edit n, and nothing is ever taken out of it. `snapshot.json` only saves
 * time: it can be deleted, and is ignored when it does not fit the log.
 *
 * A line is a checksum, what `Edit` says about the edit, a tab, and its changes.
 * JSON writes a tab as `\t`, so the first real one is where the changes begin.
 */
export const LOG_FILE = "log.ndjson";
export const SNAPSHOT_FILE = "snapshot.json";

const TAB = 0x09;
const READ_BYTES = 1024 * 1024;
/** ids of the newest edits, to answer whether an edit arrived */
const IDS_KEPT = 50_000;
/** pieces of a drawing put into text before others get a turn */
const PIECES_AT_ONCE = 5_000;

export interface Head {
  seq: number;
  id: string;
  by: Person;
  at: number;
  label: string;
}

interface SnapshotHead {
  seq: number;
  /** where edit `seq` ends in the log, and its checksum: a snapshot of another list does not fit */
  end: number;
  sum: string;
  at: number;
  by: Person;
}

export interface Last {
  seq: number;
  at: number;
  by: Person;
}

/** What to do with the end of the log, which is all an interrupted write can have touched. */
export interface OpenOptions {
  /** a write failed: everything after this place was never confirmed to anybody */
  cutAt?: number;
  /** the server did not stop properly, so the last line may only be in the memory of the system */
  suspect?: boolean;
}

export function pieceBytes(key: string, value: string): number {
  return key.length + value.length + 4;
}

/** Hands out the lines from `from` on. The last one can be unfinished. */
export async function* readLines(
  file: FileHandle,
  from: number,
  to = Infinity,
): AsyncGenerator<{ start: number; end: number; line: Buffer; finished: boolean }> {
  let start = from;
  let position = from;
  let waiting: Buffer[] = [];
  while (position < to) {
    const chunk = Buffer.allocUnsafe(Math.min(READ_BYTES, to - position));
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    const bytes = chunk.subarray(0, bytesRead);
    let at = 0;
    for (let next = bytes.indexOf(NEWLINE); next >= 0; next = bytes.indexOf(NEWLINE, at)) {
      const piece = bytes.subarray(at, next);
      const line = waiting.length > 0 ? Buffer.concat([...waiting, piece]) : piece;
      waiting = [];
      at = next + 1;
      const end = start + line.length + 1;
      yield { start, end, line, finished: true };
      start = end;
    }
    if (at < bytes.length) waiting.push(bytes.subarray(at));
  }
  if (waiting.length > 0) {
    const line = Buffer.concat(waiting);
    yield { start, end: start + line.length, line, finished: false };
  }
}

/** Takes a line apart. Null when it is not a line this server wrote, or not the one that belongs here. */
export function readLine(
  line: Buffer,
  seq: number,
): { head: Head; headText: string; changes: () => string } | null {
  const body = unframe(line);
  const tab = body?.indexOf(TAB) ?? -1;
  if (!body || tab < 0) return null;
  const headText = body.toString("utf8", 0, tab);
  const head = JSON.parse(headText) as Head;
  return head.seq === seq ? { head, headText, changes: () => body.toString("utf8", tab + 1) } : null;
}

function writeLine(head: Head, changes: string): Buffer {
  return frame(`${JSON.stringify(head)}\t${changes}`);
}

/** An edit as it is sent, from the text of its line. */
function editText(headText: string, changes: string): string {
  return `${headText.slice(0, -1)},"changes":${changes}}`;
}

export function firstLine(by: Person, at: number, state: readonly Piece[]): Buffer {
  return writeLine({ seq: 0, id: "", by, at, label: "" }, changesText(state));
}

/** A drawing in memory, piece by piece. */
export class State {
  readonly pieces = new Map<string, string>();
  bytes = 0;

  apply(changes: readonly Piece[]): void {
    for (const { key, value } of changes) {
      const old = this.pieces.get(key);
      if (old !== undefined) this.bytes -= pieceBytes(key, old);
      if (value === null) {
        this.pieces.delete(key);
      } else {
        this.pieces.set(key, value);
        this.bytes += pieceBytes(key, value);
      }
    }
  }

  /** How large it would be with these changes. */
  bytesWith(changes: readonly Piece[]): number {
    let bytes = this.bytes;
    for (const { key, value } of changes) {
      const old = this.pieces.get(key);
      if (old !== undefined) bytes -= pieceBytes(key, old);
      if (value !== null) bytes += pieceBytes(key, value);
    }
    return bytes;
  }
}

/** A drawing as the text of `[Key, Json][]`, made in parts so that others get a turn in between. */
async function stateText(pieces: Iterable<[string, string]>): Promise<string> {
  // a copy of the list first: edits go on meanwhile, and the values themselves never change
  const all = [...pieces];
  const parts: string[] = [];
  for (let i = 0; i < all.length; i += PIECES_AT_ONCE) {
    if (i > 0) await breathe();
    parts.push(
      all
        .slice(i, i + PIECES_AT_ONCE)
        .map(([key, value]) => `[${key},${value}]`)
        .join(","),
    );
  }
  return `[${parts.join(",")}]`;
}

export async function readSnapshot(
  disk: Disk,
  folder: string,
): Promise<{ head: SnapshotHead; state: State } | null> {
  let bytes: Buffer;
  try {
    bytes = await disk.readFile(join(folder, SNAPSHOT_FILE));
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const cut = bytes.indexOf(NEWLINE);
  const head = cut < 0 ? null : unframe(bytes.subarray(0, cut));
  const body = cut < 0 || bytes.at(-1) !== NEWLINE ? null : unframe(bytes.subarray(cut + 1, -1));
  if (!head || !body) {
    console.warn(`[server] ${folder}: the snapshot is damaged and is not used`);
    return null;
  }
  const state = new State();
  const pairs = JSON.parse(body.toString("utf8")) as [string, unknown][];
  state.apply(pairs.map(([key, value]) => ({ key: JSON.stringify(key), value: JSON.stringify(value) })));
  return { head: JSON.parse(head.toString("utf8")) as SnapshotHead, state };
}

/** The end of the list from the snapshot alone, when the log has not grown since. Null when it takes a real look. */
export async function peekLast(disk: Disk, folder: string): Promise<Last | null> {
  try {
    const { size } = await disk.stat(join(folder, LOG_FILE));
    const file = await disk.open(join(folder, SNAPSHOT_FILE), "r");
    try {
      const start = Buffer.alloc(4096);
      const { bytesRead } = await file.read(start, 0, start.length, 0);
      const cut = start.subarray(0, bytesRead).indexOf(NEWLINE);
      const text = cut < 0 ? null : unframe(start.subarray(0, cut));
      const head = text && (JSON.parse(text.toString("utf8")) as SnapshotHead);
      return head && head.end === size ? { seq: head.seq, at: head.at, by: head.by } : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

export class Ledger {
  private readonly disk: Disk;
  private readonly folder: string;
  private readonly file: FileHandle;
  private readonly state = new State();
  /** where edit n ends. It starts where the one before it ends */
  private readonly ends: number[] = [];
  private readonly ats: number[] = [];
  private readonly bys: Person[] = [];
  private readonly ids = new Map<string, number>();
  private readonly authors = new Map<string, Person>();
  private lastSum = "";
  private snapshotSeq = -1;
  private snapshotEnd = 0;
  private snapshotting: Promise<void> | null = null;
  private textAt: { seq: number; text: Promise<string> } | null = null;

  private constructor(disk: Disk, folder: string, file: FileHandle) {
    this.disk = disk;
    this.folder = folder;
    this.file = file;
  }

  /** Reads and checks the whole log. */
  static async open(disk: Disk, folder: string, options: OpenOptions = {}): Promise<Ledger> {
    const file = await disk.open(join(folder, LOG_FILE), "r+").catch((error: unknown) => {
      throw isMissing(error) ? new DamagedError("the log is missing") : error;
    });
    try {
      if (options.cutAt !== undefined) {
        if ((await file.stat()).size > options.cutAt) await file.truncate(options.cutAt);
        // also when there was nothing to cut: the last try may have cut it and failed here
        await file.sync();
      }
      const ledger = new Ledger(disk, folder, file);
      await ledger.load(options.suspect ?? false);
      return ledger;
    } catch (error) {
      await file.close().catch(() => undefined);
      // a checksum that fits around something that cannot be read: not written by this server
      if (error instanceof SyntaxError || error instanceof TypeError) throw new DamagedError(String(error));
      throw error;
    }
  }

  get seq(): number {
    return this.ends.length - 1;
  }

  /** where the next edit goes. Everything before it has been flushed */
  get end(): number {
    return this.ends.at(-1) ?? 0;
  }

  get last(): Last {
    return { seq: this.seq, at: this.ats[this.seq]!, by: this.bys[this.seq]! };
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Whether every edit after `seq` is among the ids kept. */
  knowsSince(seq: number): boolean {
    return this.seq - this.ids.size <= seq;
  }

  bytesWith(changes: readonly Piece[]): number {
    return this.state.bytesWith(changes);
  }

  get bytes(): number {
    return this.state.bytes;
  }

  /** Cuts off what was being written when the power went. Nobody was told about it, and it is kept aside all the same. */
  private async cutOff(start: number, line: Buffer): Promise<void> {
    const after = this.ends.length - 1;
    console.warn(
      `[server] ${this.folder}: cut off an unfinished line of ${line.length} bytes after edit ${after}`,
    );
    await writeAndFlush(this.disk, join(this.folder, `cut-off-after-${after}`), line);
    await this.file.truncate(start);
    await this.file.sync();
  }

  private async load(suspect: boolean): Promise<void> {
    const { size } = await this.file.stat();
    let snapshot = await readSnapshot(this.disk, this.folder);
    let lastLine: { start: number; line: Buffer } | null = null;
    for await (const { start, end, line, finished } of readLines(this.file, 0)) {
      const seq = this.ends.length;
      if (!finished) {
        // The power went while this line was written, so nobody was told about
        // it. Unless a snapshot knows better: then it was whole once.
        if (seq === 0 || (snapshot && start < snapshot.head.end))
          throw new DamagedError("the log is cut short");
        await this.cutOff(start, line);
        break;
      }
      const read = readLine(line, seq);
      if (!read) {
        // the parts of a line can reach the disk in any order, its end before the rest
        const torn = suspect && end === size && seq > 0 && !(snapshot && start < snapshot.head.end);
        if (!torn) throw new DamagedError(`edit ${seq} is damaged`);
        await this.cutOff(start, line);
        break;
      }
      this.note(read.head, end, line.toString("latin1", 0, 8));
      lastLine = { start, line };
      if (snapshot && seq < snapshot.head.seq) continue;
      if (snapshot && seq === snapshot.head.seq) {
        if (snapshot.head.end === end && snapshot.head.sum === this.lastSum) {
          this.state.pieces.clear();
          this.state.apply([...snapshot.state.pieces].map(([key, value]) => ({ key, value })));
          this.snapshotSeq = seq;
          this.snapshotEnd = end;
          continue;
        }
        // it belongs to another list: everything has to come from the log
        console.warn(`[server] ${this.folder}: the snapshot does not fit the log and is not used`);
        snapshot = null;
        await this.replayInto(this.state, seq);
        continue;
      }
      this.state.apply(readOwnChanges(read.changes()));
    }
    if (this.ends.length === 0) throw new DamagedError("the log is empty");
    if (snapshot && this.seq < snapshot.head.seq) throw new DamagedError("the end of the log is missing");
    if (suspect && lastLine) {
      // A flush that failed can leave a line that reads well and is not on the
      // disk. Writing the same bytes again makes this flush a real one.
      await writeAll(this.file, Buffer.concat([lastLine.line, Buffer.of(NEWLINE)]), lastLine.start);
      await this.file.sync();
    }
  }

  private note(head: Head, end: number, sum: string): void {
    this.ends.push(end);
    this.ats.push(head.at);
    const key = `${head.by.id} ${head.by.name}`;
    let by = this.authors.get(key);
    if (!by) this.authors.set(key, (by = head.by));
    this.bys.push(by);
    this.lastSum = sum;
    if (head.seq > 0) {
      this.ids.set(head.id, head.seq);
      if (this.ids.size > IDS_KEPT) this.ids.delete(this.ids.keys().next().value!);
    }
  }

  /**
   * Writes an edit and gives back the text that everybody gets. When this
   * throws, nothing in memory has changed and what is on the disk is unknown:
   * the ledger must be closed and opened again with `cutAt`.
   */
  async append(head: Omit<Head, "seq">, changes: readonly Piece[]): Promise<string> {
    const full: Head = { seq: this.seq + 1, id: head.id, by: head.by, at: head.at, label: head.label };
    const text = changesText(changes);
    const line = writeLine(full, text);
    await writeAll(this.file, line, this.end);
    await this.file.sync();
    this.note(full, this.end + line.length, line.toString("latin1", 0, 8));
    this.state.apply(changes);
    this.textAt = null;
    return editText(JSON.stringify(full), text);
  }

  /** The drawing as it is now, as text. The same text for everybody who asks before the next edit. */
  text(): Promise<string> {
    if (this.textAt?.seq !== this.seq) this.textAt = { seq: this.seq, text: stateText(this.state.pieces) };
    return this.textAt.text;
  }

  /** The size of the edits after `seq`. */
  bytesSince(seq: number): number {
    return this.end - this.ends[seq]!;
  }

  /** The edits after `seq`, as the text of `Edit[]`. */
  async editsSince(seq: number): Promise<string> {
    const edits: string[] = [];
    for await (const { line } of readLines(this.file, this.ends[seq]!, this.end)) {
      const read = readLine(line, seq + 1 + edits.length);
      if (!read) throw new DamagedError(`edit ${seq + 1 + edits.length} is damaged`);
      edits.push(editText(read.headText, read.changes()));
    }
    return `[${edits.join(",")}]`;
  }

  /** The drawing as it was at an older number. */
  async textAtSeq(seq: number): Promise<string> {
    if (seq === this.seq) return this.text();
    const state = new State();
    await this.replayInto(state, seq);
    return stateText(state.pieces);
  }

  private async replayInto(state: State, seq: number): Promise<void> {
    // its own handle: this may go on after the project left the memory
    const to = this.ends[seq]!;
    const file = await this.disk.open(join(this.folder, LOG_FILE), "r");
    try {
      let next = 0;
      for await (const { line } of readLines(file, 0, to)) {
        const read = readLine(line, next);
        if (!read) throw new DamagedError(`edit ${next} is damaged`);
        state.apply(readOwnChanges(read.changes()));
        next++;
      }
      if (next !== seq + 1) throw new DamagedError("the log is cut short");
    } finally {
      await file.close();
    }
  }

  /** Stretches of work, newest first. The drawing the project began with is always the last. */
  versions(pauseMs: number, nameOf: (person: Person) => Person): Version[] {
    const versions: Version[] = [];
    let by = new Map<string, Person>();
    let from = 1;
    for (let seq = 1; seq <= this.seq; seq++) {
      const at = this.ats[seq]!;
      by.set(this.bys[seq]!.id, nameOf(this.bys[seq]!));
      const next = this.ats[seq + 1];
      if (next !== undefined && next - at < pauseMs && sameDay(at, next)) continue;
      versions.push({ seq, at, by: [...by.values()], edits: seq - from + 1 });
      by = new Map();
      from = seq + 1;
    }
    versions.reverse();
    versions.push({ seq: 0, at: this.ats[0]!, by: [nameOf(this.bys[0]!)], edits: 0 });
    return versions;
  }

  snapshotDue(edits: number, bytes: number): boolean {
    return this.seq - this.snapshotSeq >= edits || this.end - this.snapshotEnd >= bytes;
  }

  /** Writes the drawing aside. When it fails nothing is lost, only the next opening is slower. */
  snapshot(): Promise<void> {
    if (this.snapshotSeq === this.seq) return Promise.resolve();
    this.snapshotting ??= this.writeSnapshot()
      .catch((error: unknown) => console.warn(`[server] ${this.folder}: no snapshot: ${String(error)}`))
      .finally(() => (this.snapshotting = null));
    return this.snapshotting;
  }

  private async writeSnapshot(): Promise<void> {
    const head: SnapshotHead = { ...this.last, end: this.end, sum: this.lastSum };
    const pieces = this.state.pieces;
    const bytes = Buffer.concat([frame(JSON.stringify(head)), frame(await stateText(pieces))]);
    await replaceFile(this.disk, join(this.folder, SNAPSHOT_FILE), bytes);
    this.snapshotSeq = head.seq;
    this.snapshotEnd = head.end;
  }

  async close(): Promise<void> {
    await this.snapshotting;
    await this.file.close();
  }
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** Makes the files of a new project in a folder that is not in use yet. */
export async function writeFirstLine(disk: Disk, folder: string, line: Buffer): Promise<void> {
  const file = await disk.open(join(folder, LOG_FILE), "wx", 0o600);
  try {
    await writeAll(file, line, 0);
    await file.sync();
  } catch (error) {
    throw new StorageError(String(error));
  } finally {
    await file.close();
  }
  await flushFolder(disk, folder);
}
