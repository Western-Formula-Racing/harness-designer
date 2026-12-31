/**
 * What the bench in `bench/` plays against: the editor's own store on `LiveDoc`,
 * and a server that keeps the list in memory the way `server/` does on a disk.
 */
import { LiveDoc, type Outcome, type Refusal } from "@/collab/livedoc";
import { settle } from "@/core/settled";
import { applyTo, fromState, toState } from "@/collab/state";
import type { Edit, Person, State } from "@/collab/types";
import { Store, type SharedEdits } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import type { Accepted, Client, Did, Driver, Mutate, Notice, Project } from "./bench/driver";

type Up =
  | { type: "join"; since: number; pending: string | null }
  | { type: "edit"; id: string; base: number; label: string; changes: Edit["changes"] };
type Down =
  | { type: "joined"; seq: number; edits?: Edit[]; state?: State; pending?: "applied" | "not-applied" }
  | { type: "edit"; edit: Edit }
  | { type: "behind"; id: string };

class Browser implements Client {
  readonly up: Up[] = [];
  readonly down: Down[] = [];
  private readonly copy: LiveDoc;
  /** as the server sees it: gets what others do */
  joined = true;
  /** as the browser sees it: takes edits */
  private online = true;
  private readonly store = new Store();
  private readonly told: Notice[] = [];
  private late: Refusal[] = [];
  private refusal: Refusal | null = null;
  private since: number | null = null;
  private counter = 0;

  constructor(
    private readonly server: Server,
    readonly me: Person,
    /** sends the whole drawing after a break instead of what was missed */
    private readonly forgetful: boolean,
  ) {
    this.copy = new LiveDoc({
      session: me.id,
      me,
      state: [...server.state],
      seq: server.edits.length,
      send: (edit) => {
        server.received++;
        this.up.push({ type: "edit", ...structuredClone(edit) });
      },
      changed: ({ gone }) => this.store.changedOutside(gone),
      refused: (refusal) => void this.late.push(refusal),
      status: () => {},
    });
    this.store.share(this.shared(), this.copy.doc);
  }

  /** what the store asks */
  private shared(): SharedEdits {
    const { copy } = this;
    const online = (): boolean => this.online;
    return {
      get seq() {
        return copy.seq;
      },
      get paused() {
        return !online();
      },
      get canUndo() {
        return copy.canUndo;
      },
      get canRedo() {
        return copy.canRedo;
      },
      commit: (reason, how) => {
        const outcome = copy.commit(reason, { ...how, since: this.since ?? copy.seq });
        const made = this.took(outcome);
        return outcome.ok ? (made ? "made" : "nothing") : "refused";
      },
      revert: () => copy.revert(),
      undo: () => this.took(copy.undo()),
      redo: () => this.took(copy.redo()),
    };
  }
  private took(outcome: Outcome): boolean {
    if (outcome.ok) return outcome.changed;
    this.refusal = outcome.refusal;
    return false;
  }

  /* what the bench asks */
  doc(): HarnessDoc {
    return this.store.doc;
  }
  open(): number {
    return this.copy.seq;
  }
  edit(mutate: Mutate, label: string, how: { opened?: unknown; anchored?: boolean } = {}): Did {
    this.since = typeof how.opened === "number" ? how.opened : null;
    return this.did(() => this.store.edit(mutate, label, { anchored: how.anchored === true }));
  }
  beginLive(opened: unknown): void {
    this.since = typeof opened === "number" ? opened : null;
    this.store.beginLive();
  }
  live(mutate: Mutate): void {
    this.store.live(mutate);
  }
  endLive(label: string): Did {
    return this.did(() => this.store.endLive(label));
  }
  undo(): Did {
    return this.did(() => this.store.undo());
  }
  redo(): Did {
    return this.did(() => this.store.redo());
  }
  notices(): readonly Notice[] {
    return this.told;
  }
  private queue(): string[] {
    return (this.copy as unknown as { queue: { id: string }[] }).queue.map(({ id }) => id);
  }
  private did(run: () => boolean): Did {
    if (!this.online) return { did: "paused" };
    this.refusal = null;
    const made = run();
    this.since = null;
    if (this.refusal) {
      const id = `${this.me.id} refused ${this.counter++}`;
      this.told.push({ edit: id, text: textOf(this.refusal) });
      return { did: "refused", id };
    }
    if (!made) return { did: "nothing" };
    return { did: "made", id: this.queue().at(-1)! };
  }

  cut(): void {
    this.joined = this.online = false;
    this.up.length = this.down.length = 0;
    this.copy.disconnected();
  }
  back(): void {
    this.server.hear(this, {
      type: "join",
      since: this.forgetful ? -1 : this.copy.seq,
      pending: this.copy.unanswered,
    });
    this.hear(this.down.shift()!);
  }

  hear(message: Down): void {
    const before = this.queue();
    if (message.type === "edit") this.copy.receive(message.edit);
    else if (message.type === "behind") this.copy.behind(message.id);
    else {
      this.copy.rejoin({
        seq: message.seq,
        ...(message.edits ? { edits: message.edits } : {}),
        ...(message.state ? { state: [...message.state] } : {}),
        ...(message.pending ? { pending: message.pending } : {}),
      });
      this.online = true;
    }
    const now = new Set(this.queue());
    const accepted = new Set(this.server.edits.map(({ id }) => id));
    const dropped = before.filter((id) => !now.has(id) && !accepted.has(id));
    const refusals = this.late.splice(0).map(textOf);
    // An edit made on top of one that was refused, such as undoing it, may have nothing left to do.
    // Its author is told once, about the first.
    dropped.forEach((edit, i) => {
      const text = refusals[Math.min(i, refusals.length - 1)];
      if (text) this.told.push({ edit, text });
    });
  }
}

const textOf = (refusal: Refusal): string =>
  `${refusal.what} by ${refusal.by?.name ?? "somebody"}: ${refusal.label} ${refusal.places.join(", ")}`;

class Server implements Project {
  readonly state: State;
  readonly edits: Edit[] = [];
  received = 0;
  private readonly browsers: Browser[] = [];
  private readonly drawings: Accepted[] = [];

  constructor(
    doc: HarnessDoc,
    private readonly forgetful: boolean,
  ) {
    settle(doc);
    this.state = toState(doc);
  }

  hear(browser: Browser, message: Up): void {
    if (message.type === "join") {
      const { pending, since } = message;
      const applied = this.edits.some(({ id }) => id === pending);
      browser.joined = true;
      browser.down.push({
        type: "joined",
        seq: this.edits.length,
        ...(since < 0
          ? { state: structuredClone(this.state) }
          : { edits: structuredClone(this.edits.slice(since)) }),
        ...(pending === null ? {} : { pending: applied ? "applied" : "not-applied" }),
      });
      return;
    }
    if (message.base !== this.edits.length) {
      browser.down.push({ type: "behind", id: message.id });
      return;
    }
    const { id, label, changes } = message;
    const edit: Edit = { seq: this.edits.length + 1, id, by: browser.me, at: 0, label, changes };
    this.edits.push(edit);
    applyTo(this.state, changes);
    const state = structuredClone(this.state);
    this.drawings.push({ seq: edit.seq, id, doc: () => fromState(state) });
    for (const each of this.browsers) {
      if (each.joined) each.down.push({ type: "edit", edit: structuredClone(edit) });
    }
  }

  join(): Browser {
    const n = this.browsers.length;
    const browser = new Browser(this, { id: `p${n}`, name: `Person ${n}` }, this.forgetful);
    this.browsers.push(browser);
    return browser;
  }
  deliver(client: Client, way: "up" | "down"): boolean {
    const browser = client as Browser;
    const message = browser[way].shift();
    if (!message) return false;
    if (way === "up") this.hear(browser, message as Up);
    else browser.hear(message as Down);
    return true;
  }
  tick(): void {}
  sent(): number {
    return this.received;
  }
  log(): readonly Accepted[] {
    return this.drawings;
  }
  close(): void {}
}

const driver = (name: string, forgetful: boolean): Driver => ({
  name,
  inPlace: true,
  start: (doc) => new Server(doc, forgetful),
});

/** The real thing. After a break it is told what it missed. */
export const real = driver("the real thing", false);
/** After a break it is given the whole drawing, as when the server does not have all of what was missed. */
export const realAfresh = driver("the real thing, given the whole drawing after a break", true);
