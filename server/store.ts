import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Person, ProjectList } from "../src/collab/types.ts";
import {
  DamagedError,
  StorageError,
  flushFolder,
  readRecord,
  realDisk,
  writeRecord,
  type Disk,
} from "./disk.ts";
import { firstLine, peekLast, writeFirstLine } from "./ledger.ts";
import type { ServerLimits } from "./limits.ts";
import { People } from "./people.ts";
import { META_FILE, Project, newEpoch, type Meta } from "./project.ts";
import { sameNameKey, type Piece } from "./text.ts";

/** Goes up when an older server could not read the files any more. */
const FORMAT = 1;
export const SERVER_FILE = "server.json";
export const PROJECTS_FOLDER = "projects";
export const PROJECT_ID = /^[a-z0-9]{10,40}$/;
const UNFINISHED = "new-";
/** drawings kept in memory for nobody */
const SPARE_BYTES = 32 * 1024 * 1024;
/** Left for the edits of the projects there are: a new one is refused before the disk is full. */
const DISK_RESERVE = 512 * 1024 * 1024;

export interface ServerFile {
  format: number;
  /** part of every project's epoch. New when the whole folder may have gone back in time */
  generation: string;
  /** which start of the machine the server runs in. Null after a proper stop */
  running: string | null;
  /** made by `--backup`: whoever starts on it goes on from an older list */
  copy?: true;
}

/** The server does not start, and says why. */
export class StartError extends Error {}
export class NameTakenError extends Error {}
export class TooManyError extends Error {}

/** Which start of the machine this is. Only Linux says, and only there it matters: it is where the Pi is. */
async function bootId(): Promise<string> {
  const id = await realDisk.readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => "unknown");
  return id.trim();
}

/**
 * Keeps a second server off the folder. The lock belongs to the open file, so
 * the system lets go of it when the process ends, however it ends. A file with a
 * process number in it would block the start after a power cut, or not block a
 * second server when the number was given out again.
 */
function lock(folder: string): DatabaseSync {
  const file = new DatabaseSync(join(folder, "lock"));
  try {
    file.exec("BEGIN EXCLUSIVE");
    return file;
  } catch (error) {
    file.close();
    throw new StartError(`Another server is using ${folder} (${String(error)})`);
  }
}

export class Store {
  readonly people: People;
  readonly projects = new Map<string, Project>();
  private readonly folder: string;
  private readonly disk: Disk;
  private readonly limits: ServerLimits;
  private readonly held: DatabaseSync;
  private readonly file: ServerFile;
  /** names being written at this moment */
  private readonly claimed = new Set<string>();
  private testing: Promise<void> | null = null;
  private readonly making = new Set<Promise<unknown>>();
  private stopped = false;

  private constructor(
    folder: string,
    disk: Disk,
    limits: ServerLimits,
    held: DatabaseSync,
    file: ServerFile,
    people: People,
  ) {
    this.folder = folder;
    this.disk = disk;
    this.limits = limits;
    this.held = held;
    this.file = file;
    this.people = people;
  }

  static async open(folder: string, limits: ServerLimits, disk: Disk = realDisk): Promise<Store> {
    await disk.mkdir(join(folder, PROJECTS_FOLDER), { recursive: true, mode: 0o700 });
    const held = lock(folder);
    try {
      const path = join(folder, SERVER_FILE);
      const before = await readRecord<ServerFile>(disk, path).catch((error: unknown) => {
        if (error instanceof DamagedError) return null;
        throw error;
      });
      if (before && before.format > FORMAT) {
        throw new StartError(`${folder} was written by a newer server. Start that one, or restore a backup.`);
      }
      const running = await bootId();
      const proper = before !== null && before.running === null;
      // After a power cut the disk may have less than it promised, and a backup
      // has less for certain. Then an old number no longer means the same.
      const wentBack = !before || before.copy === true || (!proper && before.running !== running);
      const file: ServerFile = {
        format: FORMAT,
        generation: wentBack ? randomBytes(4).toString("hex") : before.generation,
        running,
      };
      await writeRecord(disk, path, file);
      const people = await People.open(disk, folder, limits.people);
      const store = new Store(folder, disk, limits, held, file, people);
      await store.findProjects(!proper);
      return store;
    } catch (error) {
      held.close();
      throw error;
    }
  }

  private async findProjects(suspect: boolean): Promise<void> {
    const root = join(this.folder, PROJECTS_FOLDER);
    for (const id of await this.disk.readdir(root)) {
      const folder = join(root, id);
      if (id.startsWith(UNFINISHED)) {
        // the server stopped while making it, and nobody was told it exists
        await this.disk.rm(folder, { recursive: true, force: true });
        continue;
      }
      if (!PROJECT_ID.test(id)) continue;
      let meta: Meta | null = null;
      try {
        meta = await readRecord<Meta>(this.disk, join(folder, META_FILE));
      } catch (error) {
        console.error(`[server] project ${id}: ${String(error)}`);
      }
      const last = meta && (await peekLast(this.disk, folder));
      const project = this.add(meta ?? { id, name: id, epoch: "", createdAt: 0 }, last, suspect);
      if (!meta) project.damaged = true;
      else if (!last) await project.look();
    }
  }

  private add(meta: Meta, last: Project["last"], suspect: boolean): Project {
    const project = new Project(meta, last, {
      disk: this.disk,
      folder: join(this.folder, PROJECTS_FOLDER, meta.id),
      limits: this.limits,
      people: this.people,
      generation: this.file.generation,
      suspect,
      spareChanged: () => this.trim(project),
    });
    this.projects.set(meta.id, project);
    return project;
  }

  list(): ProjectList {
    const all = [...this.projects.values()].map((project) => project.summary());
    return {
      projects: all.filter((one) => one.deletedAt === undefined).sort((a, b) => b.updatedAt - a.updatedAt),
      deleted: all.filter((one) => one.deletedAt !== undefined).sort((a, b) => b.deletedAt! - a.deletedAt!),
    };
  }

  private nameIsTaken(name: string, but?: Project): boolean {
    const key = sameNameKey(name);
    if (this.claimed.has(key)) return true;
    return [...this.projects.values()].some(
      (one) => one !== but && one.meta.deletedAt === undefined && sameNameKey(one.meta.name) === key,
    );
  }

  /** Holds a name while the disk is busy with it. */
  private async withName<T>(name: string, but: Project | undefined, job: () => Promise<T>): Promise<T> {
    if (this.nameIsTaken(name, but)) throw new NameTakenError();
    const key = sameNameKey(name);
    this.claimed.add(key);
    try {
      return await job();
    } finally {
      this.claimed.delete(key);
    }
  }

  create(name: string, state: readonly Piece[], by: Person): Promise<Project> {
    if (this.stopped) throw new StorageError("the server is stopping");
    let there = this.making.size;
    for (const { meta } of this.projects.values()) if (meta.deletedAt === undefined) there++;
    if (there >= this.limits.projects) throw new TooManyError();
    const made = this.withName(name, undefined, async () => {
      await this.checkRoom();
      const id = randomBytes(10).toString("hex");
      const root = join(this.folder, PROJECTS_FOLDER);
      const aside = join(root, UNFINISHED + id);
      const at = Date.now();
      const meta: Meta = { id, name, epoch: newEpoch(), createdAt: at };
      try {
        await this.disk.mkdir(aside, { mode: 0o700 });
        await writeFirstLine(this.disk, aside, firstLine({ ...by }, at, state));
        await writeRecord(this.disk, join(aside, META_FILE), meta);
        await this.disk.rename(aside, join(root, id));
        await flushFolder(this.disk, root);
      } catch (error) {
        await this.disk.rm(aside, { recursive: true, force: true }).catch(() => undefined);
        await this.disk.rm(join(root, id), { recursive: true, force: true }).catch(() => undefined);
        throw new StorageError(String(error));
      }
      return this.add(meta, { seq: 0, at, by: { ...by } }, false);
    });
    this.making.add(made);
    const done = (): void => void this.making.delete(made);
    made.then(done, done);
    return made;
  }

  private async checkRoom(): Promise<void> {
    const { bavail, bsize } = await this.disk.statfs(this.folder).catch((error: unknown) => {
      throw new StorageError(String(error));
    });
    if (bavail * bsize >= DISK_RESERVE) return;
    console.error("[server] the disk is almost full: no new project is taken");
    throw new StorageError("the disk is almost full");
  }

  rename(project: Project, name: string, by: Person): Promise<void> {
    return this.withName(name, project, () => project.rename(name, by));
  }

  /** Getting something back must not fail over its name: it gets a number when the name is in use. */
  restore(project: Project): Promise<void> {
    if (project.meta.deletedAt === undefined) return Promise.resolve();
    const { name } = project.meta;
    let free = name;
    for (let n = 2; this.nameIsTaken(free, project); n++) free = `${name} (${n})`;
    return this.withName(free, project, () => project.restore(free));
  }

  /** Really writes and flushes. Those who ask at the same time share one try. */
  testDisk(): Promise<void> {
    this.testing ??= writeRecord(this.disk, join(this.folder, "health.json"), { at: Date.now() }).finally(
      () => (this.testing = null),
    );
    return this.testing;
  }

  /** Projects nobody has open may not fill the memory together. */
  private trim(but: Project): void {
    let spare = 0;
    for (const one of this.projects.values()) spare += one.spareBytes;
    for (const one of this.projects.values()) {
      if (spare <= SPARE_BYTES) return;
      if (one === but || one.spareBytes === 0) continue;
      spare -= one.spareBytes;
      void one.unload();
    }
  }

  unloadIdle(): void {
    const now = performance.now();
    for (const project of this.projects.values()) if (project.isIdle(now)) void project.unload();
  }

  /** Nothing is written any more once the folder is let go of. */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled(this.making);
    await Promise.all([...this.projects.values()].map((project) => project.stop()));
    await this.people.stop();
    await this.testing?.catch(() => undefined);
    if ([...this.projects.values()].some((project) => project.inDoubt)) {
      // it stays noted as running, so that the next start looks at the end of the logs again
      this.held.close();
      return;
    }
    await writeRecord(this.disk, join(this.folder, SERVER_FILE), {
      ...this.file,
      running: null,
    } satisfies ServerFile)
      .catch((error: unknown) => console.warn(`[server] ${String(error)}`))
      .finally(() => this.held.close());
  }
}
