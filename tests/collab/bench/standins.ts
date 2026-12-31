/**
 * Stand-ins for live editing, to test the bench with.
 *
 * They all run on one small imitation of a server and its browsers, which sends whole
 * drawings. What sets them apart is how each one works an edit out again when
 * somebody else was first. Three are honest, and every other one has one fault that
 * the oracle has to find.
 */
import { fieldColumn } from "@/core/catalog";
import { cloneDoc } from "@/core/doc";
import type { HarnessDoc } from "@/core/types";
import type { Accepted, Client, Did, Driver, Mutate, Notice, Project } from "./driver";
import { facts, stable } from "./facts";
import { asStore, markColumn } from "./marks";
import { isSettled, problems } from "./problems";

interface Own {
  id: string;
  label: string;
  mutate: Mutate;
  before: string;
  after: string;
  /** the entry of the undo list this takes back, when it is an undo or a redo */
  of?: Own;
}

type Rebase = (mine: Own, now: HarnessDoc) => HarnessDoc | null;

interface Rules {
  /** everything is delivered at once, so everybody always looks at the newest drawing */
  lock?: boolean;
  rebase: Rebase;
  /** a menu that was opened before somebody else's edit may still be used */
  oldMenus?: boolean;
  /** undo puts back the whole drawing as it was, or works out the difference */
  undo?: "whole" | "difference";
  fault?:
    | "forgets to tell"
    | "tells the wrong person"
    | "works values out twice"
    | "answers every edit with one of its own"
    | "loses a message"
    | "sends again after a break"
    | "gives a new window an old drawing"
    | "replaces the document";
}

type Down = { type: "edit"; seq: number; id: string } | { type: "behind"; id: string };

const read = (json: string): HarnessDoc => JSON.parse(json) as HarnessDoc;

class Sim implements Project {
  readonly drawings: string[];
  readonly taken: Accepted[] = [];
  readonly windows: Window[] = [];
  count = 0;

  constructor(
    start: HarnessDoc,
    readonly rules: Rules,
  ) {
    this.drawings = [JSON.stringify(start)];
  }

  get seq(): number {
    return this.drawings.length - 1;
  }

  join(): Client {
    const old = this.rules.fault === "gives a new window an old drawing" && this.windows.length > 1;
    const seq = old ? Math.max(0, this.seq - 1) : this.seq;
    const made = new Window(this, this.windows.length, seq);
    made.seq = this.seq;
    this.windows.push(made);
    return made;
  }

  /** The one thing a server does. */
  receive(from: Window, id: string, base: number, drawing: string): void {
    if (base !== this.seq) {
      from.down.push({ type: "behind", id });
      return;
    }
    this.drawings.push(drawing);
    const seq = this.seq;
    this.taken.push({ seq, id, doc: () => read(drawing) });
    for (const window of this.windows) if (window.online) window.down.push({ type: "edit", seq, id });
  }

  deliver(client: Client, way: "up" | "down"): boolean {
    const window = client as Window;
    if (way === "up") {
      const message = window.up.shift();
      message?.();
      return !!message;
    }
    const message = window.down.shift();
    if (message) window.hear(message);
    return !!message;
  }

  /** The lock: whatever is on its way arrives before anybody does anything else. */
  settle(): void {
    if (!this.rules.lock) return;
    while (this.windows.some((w) => this.deliver(w, "up") || this.deliver(w, "down")));
  }

  tick(): void {
    // no stand-in waits for anything
  }

  sent(): number {
    return this.count;
  }

  log(): readonly Accepted[] {
    return this.taken;
  }

  close(): void {
    // nothing is held
  }
}

class Window implements Client {
  readonly up: (() => void)[] = [];
  readonly down: Down[] = [];
  online = true;
  private live_: HarnessDoc;
  private confirmed: string;
  private waiting: Own[] = [];
  private inFlight: string | null = null;
  private readonly told: Notice[] = [];
  private undoList: Own[] = [];
  private redoList: Own[] = [];
  private drag: { before: string; opened: unknown; steps: Mutate[] } | null = null;
  private made = 0;

  constructor(
    private readonly sim: Sim,
    private readonly number: number,
    public seq: number,
  ) {
    this.confirmed = sim.drawings[seq]!;
    this.live_ = read(this.confirmed);
  }

  doc(): HarnessDoc {
    return this.live_;
  }

  notices(): readonly Notice[] {
    return this.told;
  }

  open(): number {
    return this.seq;
  }

  edit(mutate: Mutate, label: string, how: { opened?: unknown } = {}): Did {
    if (!this.online) return { did: "paused" };
    const id = `${this.number}-${++this.made}`;
    if (how.opened !== undefined && how.opened !== this.seq && !this.sim.rules.oldMenus) {
      if (this.othersSince(how.opened as number)) {
        this.tell(id, label);
        return { did: "refused", id };
      }
    }
    const before = JSON.stringify(this.live_);
    asStore(this.live_, mutate);
    return this.keep({ id, label, mutate, before, after: JSON.stringify(this.live_) });
  }

  private keep(own: Own): Did {
    if (own.before === own.after) return { did: "nothing" };
    this.waiting.push(own);
    if (!own.of) {
      this.undoList.push(own);
      this.redoList = [];
    }
    this.sendNext();
    this.sim.settle();
    return { did: "made", id: own.id };
  }

  private othersSince(seq: number): boolean {
    return this.sim.taken.slice(seq, this.seq).some((entry) => !entry.id.startsWith(`${this.number}-`));
  }

  beginLive(opened: unknown): void {
    if (this.online) this.drag = { before: JSON.stringify(this.live_), opened, steps: [] };
  }

  live(mutate: Mutate): void {
    if (!this.drag) return;
    this.drag.steps.push(mutate);
    mutate(this.live_);
  }

  endLive(label: string): Did {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return { did: "paused" };
    // what was dragged is taken off the screen and done again as one edit
    this.show(this.waiting[this.waiting.length - 1]?.after ?? this.confirmed);
    return this.edit((doc) => drag.steps.forEach((step) => step(doc)), label, { opened: drag.opened });
  }

  private tell(edit: string, label: string): void {
    const { fault } = this.sim.rules;
    if (fault === "forgets to tell") return;
    const to = fault === "tells the wrong person" ? this.sim.windows.find((w) => w !== this) : this;
    to?.told.push({ edit, text: `Not applied: ${label}` });
  }

  private sendNext(): void {
    const next = this.waiting[0];
    if (this.inFlight || !next || !this.online) return;
    this.inFlight = next.id;
    this.sim.count++;
    const [base, { id, after }] = [this.seq, next];
    this.up.push(() => this.sim.receive(this, id, base, after));
  }

  hear(message: Down): void {
    if (message.type === "behind") {
      this.inFlight = null;
      this.sendNext();
      return;
    }
    const { fault } = this.sim.rules;
    this.seq = message.seq;
    if (fault === "loses a message" && message.seq === 2 && this.number === 1) return;
    this.confirmed = this.sim.drawings[message.seq]!;
    if (this.waiting[0]?.id === message.id) {
      this.waiting.shift();
      this.inFlight = null;
    } else {
      const now = read(this.confirmed);
      if (fault === "works values out twice") countAgain(now);
      const [was, sum] = [this.waiting, JSON.stringify(now)];
      this.waiting = [];
      const gone = new Set<Own>();
      let at = sum;
      for (const own of was) {
        // what never went in cannot be taken back: that would take back somebody else's
        const next = own.of && gone.has(own.of) ? null : this.sim.rules.rebase(own, read(at));
        const after = next && JSON.stringify(next);
        // when nothing is left of it, somebody else has done the very same
        if (after === null || after === at) {
          if (after === null) this.tell(own.id, own.label);
          gone.add(own);
          continue;
        }
        Object.assign(own, { before: at, after });
        this.waiting.push(own);
        at = after;
      }
      this.undoList = this.undoList.filter((own) => !gone.has(own));
      this.redoList = this.redoList.filter((own) => !gone.has(own));
      this.show(at);
      if (fault === "answers every edit with one of its own" && this.waiting.length === 0) {
        this.edit((doc) => {
          for (const node of doc.nodes) node.x += 1;
        }, "echo");
      }
    }
    this.sendNext();
  }

  /** Puts a drawing on the screen, in the objects that are there already. */
  private show(json: string): void {
    if (this.sim.rules.fault === "replaces the document") this.live_ = read(json);
    else intoPlace(this.live_, read(json));
  }

  undo(): Did {
    return this.back_(this.undoList, this.redoList, "Undo");
  }

  redo(): Did {
    return this.back_(this.redoList, this.undoList, "Redo");
  }

  private back_(from: Own[], to: Own[], label: string): Did {
    if (!this.online) return { did: "paused" };
    const last = from.pop();
    if (!last) return { did: "nothing" };
    const id = `${this.number}-${++this.made}`;
    const now = JSON.stringify(this.live_);
    const back: Own = { ...last, before: last.after, after: last.before };
    const { undo } = this.sim.rules;
    const next =
      stable(read(now)) === stable(read(last.after))
        ? last.before
        : undo === "whole"
          ? last.before
          : undo
            ? JSON.stringify(overlay(back, read(now), "mark"))
            : null;
    if (next === null) {
      this.tell(id, label);
      return { did: "refused", id };
    }
    const own: Own = { id, label, mutate: () => undefined, before: now, after: next, of: last };
    to.push(own);
    this.show(next);
    return this.keep(own);
  }

  cut(): void {
    this.online = false;
    this.up.length = 0;
    this.down.length = 0;
  }

  back(): void {
    const again = this.sim.rules.fault === "sends again after a break" && this.inFlight;
    const own = this.waiting[0];
    this.online = true;
    while (this.seq < this.sim.seq) {
      const seq = this.seq + 1;
      this.hear({ type: "edit", seq, id: this.sim.taken[seq - 1]!.id });
    }
    if (again && own && !this.waiting.includes(own)) this.waiting.unshift(own);
    this.up.length = 0;
    this.inFlight = null;
    this.sendNext();
  }
}

/** The counts of the catalogues, added up once more by somebody who already has them. */
function countAgain(doc: HarnessDoc): void {
  for (const table of doc.tables) {
    if (table.kind !== "housings" && table.kind !== "terminations") continue;
    const at = fieldColumn(table.kind, "quantity");
    for (const row of table.rows) {
      const n = Number(row[at]);
      if (n > 0) row[at] = String(n * 2);
    }
  }
}

/** Makes `doc` read as `next`, keeping every object, table row and id that both have. */
function intoPlace(doc: HarnessDoc, next: HarnessDoc): void {
  const known = new Map<string, Record<string, unknown>>();
  const lists = (d: HarnessDoc): { id: string }[] => [
    ...d.nodes,
    ...d.segments,
    ...d.inlines,
    ...d.tables,
    ...(d.modules ?? []),
  ];
  for (const entity of lists(doc)) known.set(entity.id, entity);
  const rows = new Map<string, string[]>();
  for (const table of doc.tables)
    for (const [i, row] of table.rows.entries()) rows.set(rowKey(table, row, i), row);
  const keep = (entity: { id: string }): { id: string } => {
    const mine = known.get(entity.id);
    const table = entity as HarnessDoc["tables"][number];
    if (table.rows) {
      table.rows = table.rows.map((row, i) => {
        const own = rows.get(rowKey(table, row, i));
        if (!own) return row;
        own.splice(0, own.length, ...row);
        return own;
      });
    }
    if (!mine) return entity;
    for (const key of Object.keys(mine)) if (!(key in entity)) delete mine[key];
    return Object.assign(mine, entity);
  };
  for (const list of [next.nodes, next.segments, next.inlines, next.tables, next.modules ?? []] as {
    id: string;
  }[][]) {
    list.splice(0, list.length, ...list.map(keep));
  }
  const own = doc as unknown as Record<string, unknown>;
  for (const key of Object.keys(own)) if (!(key in next)) delete own[key];
  Object.assign(own, next);
}

function rowKey(table: { id: string; kind: string; head?: string[] }, row: string[], index: number): string {
  const mark = markColumn(table as HarnessDoc["tables"][number]);
  return `${table.id} ${mark >= 0 ? row[mark] : index}`;
}

/* ------------------------------ ways to work an edit out again ------------------------------ */

type RowsBy = "table" | "number" | "mark";

/** Puts the difference `mine` made on `now`, piece by piece, with no thought for what the pieces mean. */
function overlay(
  { before, after }: { before: string; after: string },
  now: HarnessDoc,
  by: RowsBy,
): HarnessDoc {
  const blank = Symbol("not there");
  const keyed = (list: unknown[], at: string): Map<string, unknown> | null => {
    if (/\/rows$/.test(at)) {
      if (by === "table") return null;
      return new Map(
        list.map((row, i) => [
          by === "mark" ? ((row as string[]).find((c) => c.startsWith("~")) ?? `${i}`) : `${i}`,
          row,
        ]),
      );
    }
    if (/\/rows\//.test(at)) return new Map(list.map((v, i) => [String(i), v]));
    if (list.every((x) => x && typeof x === "object" && ("id" in x || "name" in x))) {
      return new Map(list.map((x) => [String((x as { id?: string }).id ?? (x as { name: string }).name), x]));
    }
    return null;
  };
  const merge = (a: unknown, b: unknown, c: unknown, at: string): unknown => {
    if (JSON.stringify(a) === JSON.stringify(b)) return c;
    if (JSON.stringify(a) === JSON.stringify(c)) return b;
    if (Array.isArray(a) && Array.isArray(b) && Array.isArray(c)) {
      const [ka, kb, kc] = [keyed(a, at), keyed(b, at), keyed(c, at)];
      if (!ka || !kb || !kc) return b;
      const out: unknown[] = [];
      for (const key of [...kc.keys(), ...[...kb.keys()].filter((k) => !kc.has(k) && !ka.has(k))]) {
        if (ka.has(key) && !kb.has(key)) continue;
        out.push(
          ka.has(key)
            ? merge(ka.get(key), kb.get(key), kc.get(key), `${at}/${key}`)
            : (kc.get(key) ?? kb.get(key)),
        );
      }
      return out;
    }
    const isRecord = (v: unknown): v is Record<string, unknown> =>
      !!v && typeof v === "object" && !Array.isArray(v);
    if (isRecord(a) && isRecord(b) && isRecord(c)) {
      if (by === "table" && "rows" in a) return b;
      const out: Record<string, unknown> = {};
      for (const key of new Set([...Object.keys(c), ...Object.keys(b)])) {
        const own = (r: Record<string, unknown>): unknown => (key in r ? r[key] : blank);
        const [x, y, z] = [own(a), own(b), own(c)];
        const alike = x === y || (typeof x !== "symbol" && JSON.stringify(x) === JSON.stringify(y));
        const value = alike
          ? z
          : typeof x === "symbol" || typeof y === "symbol" || typeof z === "symbol"
            ? y
            : merge(x, y, z, `${at}/${key}`);
        if (value !== blank) out[key] = value;
      }
      return out;
    }
    return b;
  };
  return merge(read(before), read(after), now, "") as HarnessDoc;
}

const refuse: Rebase = () => null;

/**
 * Lets an edit through when it and what came in between are cells of tables that have
 * nothing to do with each other, or only things that were moved. Anything else is
 * refused, so it needs none of the finer rules the real thing has.
 */
const apart: Rebase = (mine, now) => {
  const [before, after] = [read(mine.before), read(mine.after)];
  const [a, b] = [touches(before, after), touches(before, now)];
  if (!a || !b || [...a].some((id) => b.has(id))) return null;
  const merged = overlay(mine, cloneDoc(now), "table");
  if (!isSettled(merged)) return null;
  const known = new Set([...problems(after), ...problems(now)]);
  return [...problems(merged)].every((problem) => known.has(problem)) ? merged : null;
};

/** The tables and nodes two drawings differ in and what those are wired to, or null when they differ in more than that. */
function touches(a: HarnessDoc, b: HarnessDoc): Set<string> | null {
  const out = new Set<string>();
  const rest = (doc: HarnessDoc): string =>
    JSON.stringify({
      ...doc,
      nodes: doc.nodes.map((n) => ({ ...n, x: 0, y: 0 })),
      tables: doc.tables.map((t) => ({
        ...t,
        beyond: undefined,
        rows: t.kind === "table" ? t.rows.map((r) => r.length) : t.rows,
      })),
    });
  if (rest(a) !== rest(b)) return null;
  a.nodes.forEach((n, i) => {
    if (n.x !== b.nodes[i]!.x || n.y !== b.nodes[i]!.y) out.add(`node ${n.id}`);
  });
  if (out.size && (a.scale || a.modules || a.tables.some((t) => t.collapsed))) return null;
  const [fa, fb] = [facts(a), facts(b)];
  a.tables.forEach((table, i) => {
    if (JSON.stringify(table.rows) === JSON.stringify(b.tables[i]!.rows)) return;
    out.add(table.id);
    for (const f of [fa, fb]) {
      for (const row of f.rows.values())
        if (row.table === table.id) out.add(row.goes.replace(/\.[^.]*$/, ""));
      for (const row of f.rows.values())
        if (row.table === table.id && row.pin) out.add(row.pin.replace(/\.[^.]*$/, ""));
    }
  });
  return out;
}

const standIn = (name: string, rules: Rules): Driver => ({
  name,
  inPlace: true,
  start: (doc) => new Sim(doc, rules),
});

/** Nobody can do anything while somebody else is, so nothing is ever worked out again. */
export const lock = standIn("one lock", { lock: true, rebase: refuse });
/** Whoever was second is told so, every time. */
export const refuser = standIn("refuses whoever was second", { rebase: refuse });
/** Two edits that have nothing to do with each other both go in. */
export const careful = standIn("lets through what is far apart", { rebase: apart });

export const honest: readonly Driver[] = [lock, refuser, careful];

const again: Rebase = ({ mutate }, now) => asStore(now, mutate);

export const broken: readonly Driver[] = [
  standIn("the last one to write a table wins", { rebase: (mine, now) => overlay(mine, now, "table") }),
  standIn("goes by the numbers of the rows", { rebase: (mine, now) => overlay(mine, now, "number") }),
  standIn("merges cells without asking what they mean", {
    rebase: (mine, now) => overlay(mine, now, "mark"),
  }),
  standIn("merges cells and works the rest out again", {
    rebase: (mine, now) => asStore(overlay(mine, now, "mark")),
  }),
  standIn("does the same clicks again on the newer drawing", { rebase: again }),
  standIn("lets an old menu be used", { rebase: refuse, oldMenus: true }),
  standIn("undoes by putting the old drawing back", { rebase: refuse, undo: "whole" }),
  standIn("undoes without asking what came after", { rebase: refuse, undo: "difference" }),
  standIn("does not say that an edit was refused", { rebase: refuse, fault: "forgets to tell" }),
  standIn("tells somebody else that an edit was refused", {
    rebase: refuse,
    fault: "tells the wrong person",
  }),
  standIn("works the counts out twice", { rebase: refuse, fault: "works values out twice" }),
  standIn("answers every edit with one of its own", {
    rebase: refuse,
    fault: "answers every edit with one of its own",
  }),
  standIn("loses one message", { rebase: refuse, fault: "loses a message" }),
  standIn("sends an edit again after a break", { rebase: refuse, fault: "sends again after a break" }),
  standIn("gives a new window an old drawing", {
    rebase: refuse,
    fault: "gives a new window an old drawing",
  }),
  standIn("replaces the document and its rows", { rebase: refuse, fault: "replaces the document" }),
];
