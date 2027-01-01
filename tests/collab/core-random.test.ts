/**
 * Three to five people doing whatever comes to mind on one drawing, with
 * messages that take their time and connections that drop. After every edit the
 * server takes, the drawing is looked at by code that knows nothing of how it
 * was put together: is each wire where its author saw it?
 *
 * A failure gives the seed. `SEED=17 npx vitest run tests/collab/core-random.test.ts`
 * starts there, and `RUNS=500` makes it go on for longer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Outcome } from "@/collab/livedoc";
import { setWireCable } from "@/core/cables";
import { spliceLine, wireLines } from "@/core/cansplice";
import { placeOn } from "@/core/lineplace";
import { connectEnds } from "@/core/rewire";
import { rules } from "@/collab/rebase";
import { settle } from "@/core/settled";
import { applyTo, between, fromState, isLayout, toState } from "@/collab/state";
import type { Change, State } from "@/collab/types";
import { syncBeyond } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { workshop } from "./core-drawings";
import { operations, pick, randomOf, type Doing } from "./core-operations";
import { changedRows, copyOf, faultsOf, look, restless, type Seen } from "./core-oracle";
import { Project, Someone } from "./core-people";

/** An edit as it was on the screen of whoever made it. */
interface Made {
  label: string;
  before: Seen;
  after: Seen;
  changes: Change[];
  /** the drawing was at rest there */
  rested: boolean;
  accepted: boolean;
}

/** A menu that is open or a drag that is not over: what was decided, and what that does if nobody is in the way. */
interface Hold {
  name: string;
  since: number;
  doing: Doing;
  doc: HarnessDoc;
  before: Seen;
  meant: Map<string, string | undefined>;
  /** the connectors it adds */
  adds: string[];
  /** it is done when it ends, and not from the start */
  atOnce: boolean;
}

interface Player {
  who: Someone;
  made: Made[];
  /** edits that turned out to be in the drawing already, or to take back one that never got in */
  needless: number;
  hold: Hold | null;
  /** edits that got in, and of which the server could not say so afterwards */
  doubts: number;
}

const tally = { made: 0, accepted: 0, refused: 0, needless: 0, undone: 0, held: 0, moved: 0 };
const names = Object.keys(operations);
/** How often a termination is used and where. Like where things sit on a drawing to scale, it is worked out. */
const COUNTED = /^table\/tT\/row\/[^/]+\/[45]$/;
const text = JSON.stringify;

/** What people do around a splice in a wire: among everything else there is, two of them rarely meet at one. */
const AROUND_SPLICES = [
  ...["put a splice into a wire", "connect to a splice in a wire"].flatMap((name) => [
    name,
    name,
    name,
    name,
  ]),
  ...["delete a splice in a wire", "type a length", "put a wire in a cable"].flatMap((name) => [name, name]),
  "wire two pins",
  "move a wire",
  "take a wire out",
  "crimp a second wire",
  "move a pin",
  "clear a pin",
  "insert a row",
  "delete a row",
  "type a colour",
  "type a net",
  "type a cable",
  "rename a net",
  "rename a cable",
  "rename a connector",
  "delete a connector",
  "delete a table",
  "split a branch",
  "delete a branch",
  "merge two nodes",
  "join a net",
  "import a table",
];

/** The names of the connectors in one drawing that are not in another. */
const added = (doc: HarnessDoc, before: HarnessDoc): string[] => {
  const there = new Set(before.nodes.map(({ id }) => id));
  return doc.nodes.filter(({ id, name }) => name && !there.has(id)).map(({ name }) => name);
};

/** The workshop with a splice of three wires in one wire, and a cable of two. */
function splicedWorkshop(): HarnessDoc {
  const doc = workshop();
  connectEnds(doc, "C4.2", "C5.2");
  setWireCable(doc, ["C4.2", "C5.2"], "W1");
  const line = wireLines(doc, "b0").find(({ wires }) => wires["1"]!.includes("C1.1"))!;
  const at = placeOn(doc, line, { segment: "b0", share: 0.5 }, null)!;
  const node = { connector: "C3", pins: { "1": "2" }, stub: "150" };
  expect(spliceLine(doc, t, at, line, [node]).ok).toBe(true);
  return doc;
}

interface Scene {
  /** false when nothing stays open while others work */
  menus?: boolean;
  start?: () => HarnessDoc;
  what?: readonly string[];
}

function run(
  seed: number,
  steps: number,
  { menus = true, start = workshop, what = names }: Scene = {},
): void {
  const random = randomOf(seed);
  const log: string[] = [];
  const fail = (what: string): never => {
    throw new Error(`seed ${seed}: ${what}\n${log.slice(-60).join("\n")}`);
  };
  const project = new Project(start());
  const players = ["Ada", "Bo", "Cy", "Di", "Ed"]
    .slice(0, 3 + Math.floor(random() * 3))
    .map((name): Player => ({
      who: new Someone(project, name),
      made: [],
      needless: 0,
      hold: null,
      doubts: 0,
    }));

  let was = look(project.doc);
  project.took = (edit) => {
    const is = look(project.doc);
    const player = players.find(({ who }) => who.person.id === edit.by.id)!;
    const made = madeOf(player, edit.id);
    made.accepted = true;
    log.push(`      ${edit.seq}: ${made.label} of ${edit.by.name}`);
    const faults = faultsOf(was, is, made.before, made.after);
    if (made.rested) faults.push(...restless(project.state));
    if (faults.length) {
      const said = [made.changes, edit.changes].map((changes) => text(changes).slice(0, 1500));
      fail(`${made.label} of ${edit.by.name}, as ${edit.seq}:\n  ${[...faults, ...said].join("\n  ")}`);
    }
    was = is;
  };

  /** An edit goes by the number its window gave it, however often it is worked out again. */
  const madeOf = (player: Player, id: string): Made => player.made[parseInt(id.split("-").at(-1)!, 36)]!;

  /**
   * News arrives, and the edits that wait are worked out again. Some of what an
   * edit did may have happened already, and it gets smaller. What it did on the
   * screen before it has to do now as well, and from then on it is held to that.
   */
  const listen = (player: Player, news: () => void): void => {
    const { live, refusals } = player.who;
    const before = live["queue"].map((edit) => {
      return { edit, id: edit.id, changes: edit.changes, of: edit.of?.edit };
    });
    const told = refusals.length;
    const seq = live.seq;
    news();
    if (live.seq === seq && before.length === live["queue"].length) return;
    const now = new Map(live["confirmed"]);
    const left = new Map(live["queue"].map((edit) => [edit.id, edit.changes]));
    let missing = told - refusals.length;
    let done = 0;
    const lost: string[] = [];
    const dropped = new Set<unknown>();
    for (const { edit, id, changes, of } of before) {
      const stays = left.get(id);
      if (!stays) {
        if (project.edits.some((edit) => edit.id === id && edit.seq <= live.seq)) continue;
        missing++;
        dropped.add(edit);
        const later = new Set([...left.values()].flat().map(({ key }) => key));
        const there = ({ key, value }: Change): boolean =>
          isLayout(key) || COUNTED.test(key) || later.has(key) || text(now.get(key)) === text(value);
        // what never went in has nothing to take back
        if (dropped.has(of) || changes.every(there)) done++;
        else lost.push(`${madeOf(player, id).label}: ${text(changes.filter((change) => !there(change)))}`);
        continue;
      }
      const was = new Map(now);
      applyTo(now, stays);
      if (stays.length === changes.length) continue;
      const made = madeOf(player, id);
      const [a, b] = [look(fromState(was)), look(fromState(now))];
      // an undo takes back what its edit did, and not what somebody else did as well
      const theirs = new Set(
        project.edits
          .filter(
            (edit) => of && edit.seq > seq && edit.seq <= live.seq && edit.by.id !== player.who.person.id,
          )
          .flatMap((edit) => edit.changes.map(({ key }) => key)),
      );
      const kept = changes.filter(
        ({ key }) => theirs.has(key) && !stays.some((change) => change.key === key),
      );
      for (const [row, wire] of changedRows(made.before, made.after)) {
        const [table, name] = row.split("/");
        const cells = `table/${table}/row/${name}/`;
        if (kept.some(({ key }) => key.startsWith(cells))) {
          const rest = changes.filter((change) => change.key.startsWith(cells) && !kept.includes(change));
          if (rest.every(({ key, value }) => text(now.get(key)) === text(value))) continue;
        }
        if (b.wires.get(row) !== wire)
          fail(
            `${made.label} of ${player.who.person.name} was to make ${row} ${wire}, now ${b.wires.get(row)}`,
          );
      }
      Object.assign(made, { before: a, after: b });
    }
    if (missing > done) fail(`${player.who.person.name} lost ${lost.join("\n")} without being told`);
    player.needless += missing;
  };

  /** The document without what is being dragged. */
  const committed = ({ who }: Player): State => new Map(who.live["live"]);

  const act = (player: Player, name: string, how: (label: string) => Outcome): boolean => {
    const { who, made } = player;
    const today = committed(player);
    const label = `${name} (${made.length})`;
    const at = `${who.person.name} at ${who.live.seq}+${who.live.waiting}: ${label}`;
    let outcome: Outcome;
    try {
      outcome = how(label);
    } catch (error) {
      return fail(`${at} threw ${(error as Error).stack}`);
    }
    log.push(
      at + (outcome.ok ? (outcome.changed ? "" : ", nothing") : `, refused: ${text(outcome.refusal)}`),
    );
    compare(who);
    if (!outcome.ok || !outcome.changed) return false;
    const now = committed(player);
    made.push({
      label,
      before: look(fromState(today)),
      after: look(fromState(now)),
      changes: between(today, now),
      rested: !restless(now).length,
      accepted: false,
    });
    return true;
  };

  /** Ends what was begun when the drawing was another one. It has to do what it would have done then. */
  const finish = (player: Player, hold: Hold): void => {
    const { name, since, doing, doc, before, meant, adds, atOnce } = hold;
    const { who, made } = player;
    const found = fromState(committed(player));
    tally.held++;
    if (!act(player, `${name}, begun at ${since}`, (label) => who.do(doing, { since, label, atOnce }))) {
      tally.moved++;
      return;
    }
    const { before: today, after: now, changes } = made.at(-1)!;
    const after = look(who.doc, doc);
    log.push(`      ${text(changes).slice(0, 600)}`);
    // the net a pin gets with its wire is worked out, and may be another one by now
    const part = (wire: string | undefined): string | undefined =>
      /(type|pick) a /.test(name) ? wire : wire?.split(" | ")[0];
    // so is the name of a new connector, when somebody took the free one in the meantime
    const calledNow = new Map(added(who.doc, found).map((name, i) => [adds[i], name]));
    const taken = new Set(found.nodes.map(({ name }) => name));
    for (const [row, then] of meant) {
      const wire = then?.replace(/\bnew ([^.]+)/g, (all, name: string) =>
        taken.has(name) && calledNow.has(name) ? `new ${calledNow.get(name)}` : all,
      );
      if (before.wires.has(row) && part(after.wires.get(row)) !== part(wire))
        fail(`${name} meant ${row} to be ${wire ?? "gone"}, and it is ${after.wires.get(row) ?? "gone"}`);
    }
    for (const row of changedRows(today, now).keys()) {
      if (before.wires.has(row) && !meant.has(row))
        fail(`${name} was not to touch ${row}: ${today.wires.get(row)} is ${now.wires.get(row) ?? "gone"}`);
    }
  };

  const begin = (player: Player, name: string, doing: Doing): void => {
    const { who } = player;
    const doc = copyOf(who.doc);
    const before = look(doc);
    const then = copyOf(who.doc);
    doing(then);
    settle(then);
    const hold = {
      name,
      since: who.live.seq,
      doing,
      doc,
      before,
      meant: changedRows(before, look(then, doc)),
      adds: added(then, doc),
      atOnce: random() >= 0.4,
    };
    log.push(`${who.person.name} at ${who.live.seq}+${who.live.waiting} begins: ${name}`);
    player.hold = hold;
    // a drag is in the document from the start, and what others do comes in under it
    if (!hold.atOnce) {
      doing(who.doc);
      hold.name = `drag to ${name}`;
      hold.doing = () => undefined;
    }
  };

  /** What is on the screen has to be the drawing with the own edits on top, to the last letter. */
  const compare = (who: Someone): void => {
    const doc = fromState(who.live["live"]);
    syncBeyond(doc);
    if (text(who.doc) === text(doc)) return;
    const other = between(toState(doc), toState(who.doc));
    const [a, b] = [text(doc), text(who.doc)];
    let i = 0;
    while (a[i] === b[i]) i++;
    fail(
      `${who.person.name} looks at something else: ${text(other).slice(0, 1500)}, ${b.slice(i - 100, i + 200)} and not ${a.slice(i - 100, i + 200)}`,
    );
  };

  const step = (): void => {
    const player = pick(random, players)!;
    const { who, hold } = player;
    const dice = random();
    if (dice < 0.3) return void who.sends();
    if (dice < 0.62) {
      listen(player, () => who.hears());
      if (!hold) compare(who);
      return;
    }
    if (dice < 0.65) {
      if (!who.online) return;
      log.push(`${who.person.name} is cut off`);
      return who.drops(random() < 0.5);
    }
    if (dice < 0.7) {
      if (who.online) return;
      const how = pick(random, ["edits", "state", "unknown"] as const)!;
      log.push(`${who.person.name} is back with ${how}`);
      if (how === "unknown" && project.edits.some(({ id }) => id === who.live.unanswered)) player.doubts++;
      return listen(player, () => who.returns(how));
    }
    if (hold) {
      if (dice > 0.85) return;
      player.hold = null;
      if (dice < 0.72) return who.live.revert();
      return finish(player, hold);
    }
    if (dice < 0.75) {
      const back = random() < 0.7;
      if (act(player, back ? "undo" : "redo", () => (back ? who.live.undo() : who.live.redo())))
        tally.undone++;
      return;
    }
    const name = pick(random, what)!;
    const doing = operations[name]!(who.doc, random);
    if (!doing) return;
    if (menus && dice < 0.83) begin(player, name, doing);
    else act(player, name, (label) => who.do(doing, { label }));
  };

  const guarded = (what: () => void): void => {
    try {
      what();
    } catch (error) {
      if ((error as Error).message.startsWith("seed ")) throw error;
      fail((error as Error).stack ?? "");
    }
  };
  for (let i = 0; i < steps; i++) guarded(step);

  // everybody lets go, comes back and hears everything
  for (const player of players) {
    if (player.hold) player.who.live.revert();
    if (!player.who.online) guarded(() => listen(player, () => player.who.returns()));
  }
  for (let busy = true, rounds = 0; busy; rounds++) {
    if (rounds > 2000) fail("they never stop sending");
    busy = false;
    for (const player of players) {
      busy = player.who.sends() || busy;
      guarded(() => listen(player, () => (busy = player.who.hears() || busy)));
    }
  }
  const late = new Someone(project, "Late");
  if (text(late.doc) !== text(project.doc)) fail("somebody who comes later has another drawing");
  for (const { who, made, doubts, needless } of players) {
    if (who.live.waiting) fail(`${who.person.name} still has ${who.live.waiting} to send`);
    if (text(who.doc) !== text(late.doc)) fail(`${who.person.name} has another drawing`);
    const accepted = made.filter((edit) => edit.accepted).length;
    const missing = made.length - accepted - who.refusals.length - needless;
    if (Math.abs(missing) > doubts) fail(`${who.person.name} has ${missing} edits nobody knows about`);
    tally.made += made.length;
    tally.accepted += accepted;
    tally.refused += who.refusals.length;
    tally.needless += needless;
  }
}

const first = Number(process.env["SEED"] ?? 1);
const runs = Number(process.env["RUNS"] ?? (process.env["SEED"] ? 1 : 8));
/** Looking at every result takes its time, and without the rules there are many more to look at. */
const few = process.env["RUNS"] ? runs : Math.ceil(runs / 3);

afterEach(() => void vi.restoreAllMocks());

const without = (...names: (keyof typeof rules)[]): void => {
  for (const name of names) {
    if (name === "audit") {
      vi.spyOn(rules, name).mockImplementation((m, merged) => ({
        changes: between(
          m.to.state,
          merged.state,
          m.mine.map(({ key }) => key),
        ),
        result: merged,
      }));
    } else vi.spyOn(rules, name).mockReturnValue([]);
  }
};

describe("people doing whatever comes to mind", { timeout: 600_000 }, () => {
  it("find every wire where its author put it", () => {
    for (let seed = first; seed < first + runs; seed++) run(seed, 250);
    if (process.env["RUNS"]) console.warn(JSON.stringify(tally));
    // they get in each other's way, and most of the time they do not
    expect(tally.accepted).toBeGreaterThan(tally.refused);
  });

  it("find them so around the splices in a wire as well", () => {
    const scene = { start: splicedWorkshop, what: AROUND_SPLICES };
    for (let seed = first; seed < first + runs; seed++) run(seed, 250, scene);
  });

  it("do so with the last look alone, whatever the rules let through", () => {
    without("gone", "sameKey", "neighbourhood", "structure");
    for (let seed = first; seed < first + few; seed++) run(seed, 250, { menus: false });
  });

  it("do not without the rules and the last look", () => {
    without("gone", "sameKey", "neighbourhood", "structure", "audit");
    let wrong = 0;
    for (let seed = first; seed < first + 5; seed++) {
      try {
        run(seed, 250, { menus: false });
      } catch {
        wrong++;
      }
    }
    expect(wrong).toBe(5);
  });

  it("do not when a menu is trusted, however old it is", () => {
    without("gone", "sameKey", "neighbourhood", "structure", "positions");
    expect(() => {
      for (let seed = first; seed < first + 20; seed++) run(seed, 250);
    }).toThrow(/meant|was not to touch/);
  });
});
