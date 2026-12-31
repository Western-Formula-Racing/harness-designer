import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type {
  ClientMessage,
  CloseReason,
  Person,
  ProjectSummary,
  ServerMessage,
  Version,
} from "../src/collab/types.ts";
import { DamagedError, StorageError, readRecord, writeAndFlush, writeRecord, type Disk } from "./disk.ts";
import { Ledger, pieceBytes, type Last } from "./ledger.ts";
import type { ServerLimits } from "./limits.ts";
import type { People } from "./people.ts";
import type { Piece } from "./text.ts";

export const META_FILE = "meta.json";
const PAUSE_BETWEEN_VERSIONS_MS = 30 * 60_000;
const COLORS = 8;
/** windows whose person is remembered, so that nobody else can come back as one of them */
const WINDOWS_KEPT = 1000;
/** what the browser is spared by getting edits instead of the drawing has to be worth it */
const SMALL_CATCH_UP = 256 * 1024;

export interface Meta {
  id: string;
  name: string;
  epoch: string;
  createdAt: number;
  deletedAt?: number;
  deletedBy?: Person;
  /** made by `--backup`: whoever opens it goes on from an older list, and may do so more than once */
  copy?: true;
}

/** One open window, as the project sees it. */
export interface Member {
  readonly session: string;
  readonly person: Person;
  color: number;
  /** what it last said about itself, as text */
  where: string;
  /** Told to leave, or replaced by a newer line of the same window. What it still says does not count. */
  readonly gone: boolean;
  /** The line is closed. What it said before that still counts. */
  readonly closed: boolean;
  send(text: string | Buffer): void;
  goodbye(why: CloseReason): void;
  replaced(): void;
}

export type JoinMessage = Extract<ClientMessage, { type: "join" }>;

export interface EditMessage {
  id: string;
  base: number;
  label: string;
  changes: Piece[];
}

export interface ProjectOptions {
  disk: Disk;
  folder: string;
  limits: ServerLimits;
  people: People;
  /** changes for all projects at once when the whole data folder went back in time */
  generation: string;
  suspect: boolean;
  /** it was read into memory, or somebody left it */
  spareChanged(): void;
}

/** For the messages that carry no drawing. Those are put together from text. */
export function messageText(message: ServerMessage): string {
  return JSON.stringify(message);
}

/**
 * One project: its files and the people who have it open.
 *
 * Everything that reads or changes the list goes through one queue, one thing
 * at a time, the flush included. An edit has to be made on the newest one, and
 * nobody knows the newest one before it is flushed. So a second edit that
 * arrives in between could never be accepted, and there is nothing to gain by
 * writing several at once.
 */
export class Project {
  meta: Meta;
  /** the newest edit, also while the list is not in memory. Null when it was never read */
  last: Last | null;
  damaged = false;
  readonly members = new Set<Member>();
  /** who each window belongs to, by what it calls itself */
  private readonly owners = new Map<string, string>();
  private readonly options: ProjectOptions;
  private ledger: Ledger | null = null;
  private suspect: boolean;
  private failure: { cutAt?: number; bytes: number; triedAt: number } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private usedAt = performance.now();
  private peopleTimer: NodeJS.Timeout | null = null;
  private readonly colors = new Map<string, number>();
  private stopped = false;

  constructor(meta: Meta, last: Last | null, options: ProjectOptions) {
    this.meta = meta;
    this.last = last;
    this.options = options;
    this.suspect = options.suspect;
  }

  get epoch(): string {
    return `${this.meta.epoch}-${this.options.generation}`;
  }

  summary(): ProjectSummary {
    const { id, name, createdAt, deletedAt, deletedBy } = this.meta;
    const { people } = this.options;
    const open = new Map([...this.members].map((member) => [member.person.id, member.person]));
    return {
      id,
      name,
      seq: this.last?.seq ?? 0,
      createdAt,
      updatedAt: this.last?.at ?? createdAt,
      updatedBy: this.last ? people.now(this.last.by) : null,
      open: [...open.values()],
      ...(deletedAt === undefined ? {} : { deletedAt }),
      ...(deletedBy ? { deletedBy: people.now(deletedBy) } : {}),
      ...(this.damaged ? { damaged: true } : {}),
    };
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    this.usedAt = performance.now();
    return this.enqueue(() => {
      if (this.stopped) throw new StorageError("the server is stopping");
      return job();
    });
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const done = this.queue.then(job);
    this.queue = done.catch(() => undefined);
    return done;
  }

  /* ---------------- the files ---------------- */

  /** The list, read from disk when it is not in memory. Only inside the queue. */
  private async open(): Promise<Ledger> {
    if (this.damaged) throw new DamagedError("damaged");
    if (this.ledger) return this.ledger;
    const { disk, folder, limits } = this.options;
    const failure = this.failure;
    try {
      if (failure) {
        if (performance.now() - failure.triedAt < limits.retryDiskMs)
          throw new StorageError("the disk is left alone for now");
        failure.triedAt = performance.now();
        // as much as was refused, or people would be let in only to be thrown out again
        const probe = join(folder, "probe");
        try {
          await writeAndFlush(disk, probe, Buffer.alloc(failure.bytes + 64 * 1024));
        } finally {
          await disk.rm(probe, { force: true });
        }
      }
      if (this.meta.copy) await this.leaveCopy();
      this.ledger = await Ledger.open(disk, folder, { cutAt: failure?.cutAt, suspect: this.suspect });
    } catch (error) {
      if (error instanceof DamagedError) {
        this.damaged = true;
        console.error(`[server] project ${this.meta.id} is damaged: ${error.message}`);
        throw error;
      }
      this.failure ??= { bytes: 0, triedAt: performance.now() };
      if (!(error instanceof StorageError))
        console.error(`[server] project ${this.meta.id} cannot be read: ${String(error)}`);
      throw new StorageError(String(error));
    }
    if (failure) console.warn(`[server] project ${this.meta.id} can be saved again`);
    this.failure = null;
    this.suspect = false;
    this.last = this.ledger.last;
    this.options.spareChanged();
    return this.ledger;
  }

  /**
   * A write or a flush failed. What reached the disk is unknown, so nothing is
   * said about the edit, everybody has to leave, and the list is read again from
   * the disk, cut back to the last edit that was confirmed.
   */
  private async fail(ledger: Ledger, changes: readonly Piece[], error: unknown): Promise<void> {
    console.error(`[server] project ${this.meta.id} could not be saved: ${String(error)}`);
    const bytes = changes.reduce((sum, { key, value }) => sum + pieceBytes(key, value ?? ""), 0);
    this.failure = { cutAt: ledger.end, bytes, triedAt: performance.now() };
    this.ledger = null;
    this.sendAway("unavailable");
    await ledger.close().catch(() => undefined);
  }

  /** What was read back is not what was written: nothing more is added to it. */
  private async setDamaged(): Promise<void> {
    const ledger = this.ledger;
    this.damaged = true;
    this.ledger = null;
    this.sendAway("unavailable");
    await ledger?.close().catch(() => undefined);
  }

  private sendAway(why: CloseReason): void {
    for (const member of this.members) member.goodbye(why);
    this.members.clear();
  }

  private async writeMeta(meta: Meta): Promise<void> {
    const path = join(this.options.folder, META_FILE);
    try {
      if (!this.meta.epoch) await this.keepDamaged(path);
      await writeRecord(this.options.disk, path, meta);
      this.meta = meta;
    } catch (error) {
      // it may have been replaced and only the flush failed: go by what is there
      const found = await readRecord<Meta>(this.options.disk, path).catch(() => null);
      if (found) this.meta = found;
      throw new StorageError(String(error));
    }
  }

  /**
   * The same copy can be put back twice, and its numbers go on differently each
   * time. So the epoch is made here and not with the copy.
   */
  private async leaveCopy(): Promise<void> {
    const meta = { ...this.meta, epoch: newEpoch() };
    delete meta.copy;
    await this.writeMeta(meta);
  }

  /** Somebody may still find the name in it. One that can be read is ours, written since. */
  private async keepDamaged(path: string): Promise<void> {
    const { disk } = this.options;
    try {
      await readRecord(disk, path);
    } catch (error) {
      if (!(error instanceof DamagedError || error instanceof SyntaxError)) throw error;
      await writeAndFlush(disk, `${path}.damaged`, await disk.readFile(path));
    }
  }

  /** Reads and checks the files once, and leaves the memory again. */
  async look(): Promise<void> {
    await this.run(() => this.open()).catch(() => undefined);
    await this.unload();
  }

  /** Leaves the memory when nobody has it open. */
  unload(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.ledger || this.members.size > 0) return;
      const ledger = this.ledger;
      await ledger.snapshot();
      this.ledger = null;
      await ledger.close();
    }).catch((error: unknown) => console.warn(`[server] project ${this.meta.id}: ${String(error)}`));
  }

  /** A write failed, and what it left on the disk was not looked at since. */
  get inDoubt(): boolean {
    return this.failure !== null || (this.suspect && !this.damaged);
  }

  /** bytes held for nobody who is there */
  get spareBytes(): number {
    return this.members.size === 0 ? (this.ledger?.bytes ?? 0) : 0;
  }

  /** `now` is from `performance.now()`, as is every length of time here: the clock can be put back. */
  isIdle(now: number): boolean {
    return this.ledger !== null && this.members.size === 0 && now - this.usedAt > this.options.limits.idleMs;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.sendAway("unavailable");
    if (this.peopleTimer) clearTimeout(this.peopleTimer);
    await this.unload();
  }

  /* ---------------- the people who have it open ---------------- */

  join(member: Member, message: JoinMessage): Promise<void> {
    return this.run(async () => {
      if (member.gone) return;
      if (this.meta.deletedAt !== undefined) return member.goodbye("deleted");
      try {
        const ledger = await this.open();
        // everybody can see what the windows are called, so a window belongs to who came with it first
        const same = [...this.members].filter(({ session }) => session === member.session);
        const owner = same[0]?.person.id ?? this.owners.get(member.session) ?? member.person.id;
        if (owner !== member.person.id) return member.goodbye("refused");
        this.owners.delete(member.session);
        this.owners.set(member.session, member.person.id);
        if (this.owners.size > WINDOWS_KEPT) this.owners.delete(this.owners.keys().next().value!);
        for (const other of same) {
          // Its old line. Whatever is still on its way there must not arrive any
          // more, or an edit could be reported as not applied and then be applied.
          other.replaced();
          this.members.delete(other);
        }
        const text = await this.joinedText(ledger, member, message);
        // it can have hung up while the drawing was put together
        if (member.gone || member.closed) return;
        this.members.add(member);
        member.send(text);
        this.peopleChanged();
      } catch (error) {
        console.warn(`[server] project ${this.meta.id} cannot be opened: ${String(error)}`);
        member.goodbye("unavailable");
        if (error instanceof DamagedError) await this.setDamaged();
      }
    }).catch(() => member.goodbye("unavailable")); // the server is stopping
  }

  private async joinedText(ledger: Ledger, member: Member, message: JoinMessage): Promise<string> {
    const { since, pending } = message;
    let edits = false;
    let holds = 0;
    if (since && since.epoch === this.epoch) {
      if (since.seq > ledger.seq) {
        // It holds an edit this server confirmed and the disk no longer has.
        // From here on the numbers mean something else than they did for it and
        // for others who are away, so all of them have to start over.
        console.error(`[server] project ${this.meta.id} lost edits ${ledger.seq + 1} to ${since.seq}`);
        await this.writeMeta({ ...this.meta, epoch: newEpoch() });
      } else {
        holds = since.seq;
        edits = ledger.bytesSince(holds) <= Math.max(SMALL_CATCH_UP, ledger.bytes);
      }
    }
    const drawing = edits ? `"edits":${await ledger.editsSince(holds)}` : `"state":${await ledger.text()}`;
    member.color = this.pickColor(member.person);
    const { id, name } = this.meta;
    const head = JSON.stringify({
      type: "joined",
      you: member.person,
      project: { id, name },
      epoch: this.epoch,
      seq: ledger.seq,
      ...(pending === undefined ? {} : { pending: answer(ledger, pending, holds) }),
    });
    return `${head.slice(0, -1)},"people":${this.peopleText(member)},${drawing}}`;
  }

  leave(member: Member): void {
    if (this.members.delete(member)) this.peopleChanged();
    this.usedAt = performance.now();
    this.options.spareChanged();
  }

  /** One color for all windows of a person, the one they had before when it is free. */
  private pickColor(person: Person): number {
    const others = [...this.members]
      .filter((member) => member.person.id !== person.id)
      .map((member) => member.color);
    const mine = this.colors.get(person.id);
    const uses = (color: number): number => others.filter((other) => other === color).length;
    let best = mine ?? 0;
    for (let color = 0; color < COLORS; color++) if (uses(color) < uses(best)) best = color;
    if (this.colors.size > 1000) this.colors.clear();
    this.colors.set(person.id, best);
    return best;
  }

  private peopleText(joining?: Member): string {
    const all = joining ? [...this.members, joining] : [...this.members];
    const parts = all.map(
      ({ session, person, color, where }) =>
        `${JSON.stringify({ session, person, color }).slice(0, -1)},"where":${where}}`,
    );
    return `[${parts.join(",")}]`;
  }

  /** Tells everybody who is where, soon: a moving mouse says so many times a second. */
  peopleChanged(): void {
    if (this.peopleTimer) return;
    // the more there are, the less often: everybody hears about everybody
    const wait = this.options.limits.peopleMs * Math.max(1, this.members.size / 10);
    this.peopleTimer = setTimeout(() => {
      this.peopleTimer = null;
      this.tell(`{"type":"people","people":${this.peopleText()}}`);
    }, wait);
    this.peopleTimer.unref();
  }

  private tell(text: string): void {
    // one buffer for all, not one each
    const bytes = Buffer.from(text, "utf8");
    for (const member of this.members) member.send(bytes);
  }

  /* ---------------- edits ---------------- */

  edit(member: Member, edit: EditMessage): Promise<void> {
    return this.run(async () => {
      // Somebody who closed the window right after an edit still gets it in.
      if (member.gone || this.meta.deletedAt !== undefined) return;
      const { id, base, label, changes } = edit;
      const { limits } = this.options;
      const ledger = await this.open();
      if (base !== ledger.seq) return member.send(messageText({ type: "behind", id, seq: ledger.seq }));
      const refuse = (why: "too-large" | "invalid"): void =>
        member.send(messageText({ type: "refused", id, why }));
      if (ledger.has(id)) return refuse("invalid");
      const bytes = ledger.bytesWith(changes);
      if (bytes > limits.stateBytes && bytes > ledger.bytes) return refuse("too-large");

      let text: string;
      try {
        text = await ledger.append({ id, by: { ...member.person }, at: Date.now(), label }, changes);
      } catch (error) {
        return this.fail(ledger, changes, error);
      }
      this.last = ledger.last;
      this.tell(`{"type":"edit","edit":${text}}`);
      if (ledger.snapshotDue(limits.snapshotEdits, limits.snapshotBytes)) void ledger.snapshot();
    }).catch((error: unknown) => {
      console.error(`[server] project ${this.meta.id}: ${String(error)}`);
      member.goodbye("unavailable");
    });
  }

  /* ---------------- what the project list asks ---------------- */

  rename(name: string, by: Person): Promise<void> {
    return this.run(async () => {
      if (name === this.meta.name) return;
      await this.writeMeta({ ...this.meta, name });
      this.tell(messageText({ type: "renamed", name, by }));
    });
  }

  remove(by: Person): Promise<void> {
    return this.run(async () => {
      if (this.meta.deletedAt !== undefined) return;
      await this.writeMeta({ ...this.meta, deletedAt: Date.now(), deletedBy: { ...by } });
      this.sendAway("deleted");
    });
  }

  restore(name: string): Promise<void> {
    return this.run(async () => {
      const meta = { ...this.meta, name };
      delete meta.deletedAt;
      delete meta.deletedBy;
      await this.writeMeta(meta);
    });
  }

  /** The drawing as text at a number, the newest when there is none. Null when there is no such number. */
  async stateAt(seq?: number): Promise<{ seq: number; text: string } | null> {
    const found = await this.run(async () => {
      const ledger = await this.open();
      const wanted = seq ?? ledger.seq;
      if (wanted > ledger.seq) return null;
      // An older number is worked out beside the queue: what is in the log no longer changes.
      return { seq: wanted, text: ledger.textAtSeq(wanted) };
    });
    return found && { seq: found.seq, text: await found.text };
  }

  versions(): Promise<Version[]> {
    return this.run(async () =>
      (await this.open()).versions(PAUSE_BETWEEN_VERSIONS_MS, (person) => this.options.people.now(person)),
    );
  }
}

/** Whether an edit is in the list. The browser that asks holds everything up to `holds`. */
function answer(ledger: Ledger, id: string, holds: number): "applied" | "not-applied" | "unknown" {
  if (ledger.has(id)) return "applied";
  return ledger.knowsSince(holds) ? "not-applied" : "unknown";
}

export function newEpoch(): string {
  return randomBytes(8).toString("hex");
}
