import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { Person } from "../src/collab/types.ts";
import { DamagedError, StorageError, readRecord, writeRecord, type Disk } from "./disk.ts";

/** How somebody proved who they are: an email from the sign-in, or the cookie of an open server. */
export type Login = `email:${string}` | `cookie:${string}`;

export interface Known {
  /** one object for as long as the server runs, so a new name shows everywhere */
  person: Person;
  login: Login;
  /** they said themselves what to be called */
  named: boolean;
}

interface PeopleFile {
  people: { id: string; name: string; login: Login; named: boolean }[];
}

export const PEOPLE_FILE = "people.json";
/** Shown to others until they say. Never made from the email, which is nobody's business. */
const NO_NAME = "Guest";

export class TooManyPeopleError extends Error {}

/**
 * Everybody who was ever here. The only place where an email is kept: it is
 * never sent to a browser and never written to the output.
 */
export class People {
  private readonly disk: Disk;
  private readonly path: string;
  private readonly most: number;
  private readonly byLogin = new Map<Login, Known>();
  private readonly byId = new Map<string, Known>();
  private readonly meeting = new Map<Login, Promise<Known>>();
  /** the last new name of each that is being written */
  private readonly renaming = new Map<Login, Promise<void>>();
  private saving: Promise<void> = Promise.resolve();
  /** the save that has not begun yet: whoever comes before it does shares it */
  private next: Promise<void> | null = null;
  private stopped = false;

  private constructor(disk: Disk, folder: string, most: number) {
    this.disk = disk;
    this.path = join(folder, PEOPLE_FILE);
    this.most = most;
  }

  static async open(disk: Disk, folder: string, most: number): Promise<People> {
    const people = new People(disk, folder, most);
    try {
      const file = await readRecord<PeopleFile>(disk, people.path);
      for (const { id, name, login, named } of file?.people ?? [])
        people.add({ person: { id, name }, login, named });
    } catch (error) {
      if (!(error instanceof DamagedError || error instanceof SyntaxError)) throw error;
      // Drawings do not depend on it: everybody is asked for a name once more.
      const aside = `${people.path}.damaged-${Date.now()}`;
      await disk.rename(people.path, aside);
      console.warn(`[server] the list of people is damaged. It was put aside as ${aside}`);
    }
    return people;
  }

  /** The person as they are called now. Old edits carry the name of their time. */
  now(person: Person): Person {
    return this.byId.get(person.id)?.person ?? person;
  }

  /** Somebody the sign-in vouches for. They get their permanent id the first time. */
  meet(login: Login): Promise<Known> {
    // first, because the list has them already while their id is still being written
    const before = this.meeting.get(login);
    if (before) return before;
    const known = this.byLogin.get(login);
    if (known) return Promise.resolve(known);
    const id = `p${randomBytes(10).toString("hex")}`;
    const meeting = this.keep({ person: { id, name: NO_NAME }, login, named: false }).finally(() =>
      this.meeting.delete(login),
    );
    this.meeting.set(login, meeting);
    return meeting;
  }

  /**
   * Somebody on an open server. Kept only once they give a name: anybody can
   * make as many cookies as they like. The id is worked out from the cookie, so
   * it is the same every time, and does not give the cookie away.
   */
  guest(cookie: string): Known {
    const hash = createHash("sha256").update(`harness ${cookie}`).digest("hex");
    const login: Login = `cookie:${hash.slice(20)}`;
    const known = this.byLogin.get(login);
    return known ?? { person: { id: `p${hash.slice(0, 20)}`, name: NO_NAME }, login, named: false };
  }

  /**
   * One name of a person after the other: when the disk refuses the first, the
   * old one comes back, and must not come back over the second.
   */
  rename(known: Known, name: string): Promise<Known> {
    const { login } = known;
    const renamed = (this.renaming.get(login) ?? Promise.resolve()).then(() =>
      // two windows of a new guest come with an object each, and only one of them is kept
      this.keep(this.byLogin.get(login) ?? known, name),
    );
    const end = (): void => {
      if (this.renaming.get(login) === done) this.renaming.delete(login);
    };
    const done = renamed.then(end, end);
    this.renaming.set(login, done);
    return renamed;
  }

  /** Takes nothing new and waits for what is being written. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.saving;
  }

  private add(known: Known): void {
    this.byLogin.set(known.login, known);
    this.byId.set(known.person.id, known);
  }

  /** On disk first: an id that is handed out must still be theirs tomorrow. */
  private async keep(known: Known, name?: string): Promise<Known> {
    if (this.stopped) throw new StorageError("the server is stopping");
    const isNew = !this.byLogin.has(known.login);
    if (isNew && this.byLogin.size >= this.most) throw new TooManyPeopleError();
    if (isNew) this.add(known);
    const old = { name: known.person.name, named: known.named };
    if (name !== undefined) {
      known.person.name = name;
      known.named = true;
    }
    this.next ??= this.saving.then(() => {
      this.next = null;
      const people = [...this.byLogin.values()].map(({ person, login, named }) => ({
        ...person,
        login,
        named,
      }));
      return writeRecord(this.disk, this.path, { people } satisfies PeopleFile);
    });
    const saved = this.next;
    this.saving = saved.catch(() => undefined);
    try {
      await saved;
    } catch (error) {
      // at once: the next save may be about to write down the whole list
      known.person.name = old.name;
      known.named = old.named;
      if (isNew) {
        this.byLogin.delete(known.login);
        this.byId.delete(known.person.id);
      }
      throw new StorageError(String(error));
    }
    return known;
  }
}
