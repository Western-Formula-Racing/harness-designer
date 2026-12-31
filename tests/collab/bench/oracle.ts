/**
 * Decides whether what live editing made of people's edits is right.
 *
 * The rule everything follows from: **an edit that goes in does to the drawing what
 * it did on the screen of whoever made it, and nothing else.** It is asked of every
 * edit at its own number in the list, so an edit that writes over another one is only
 * right when its author had that other one on the screen.
 */
import type { HarnessDoc } from "@/core/types";
import type { Accepted, Did, Notice } from "./driver";
import { connectorOf, facts, withPlainIds, type Facts } from "./facts";
import { isMarked } from "./marks";
import { isSettled, problems, sent } from "./problems";

/** One thing somebody did, and what it looked like to them. */
export interface Act {
  /** number of the client */
  by: number;
  kind: "edit" | "undo" | "redo";
  words: string;
  did: Did;
  /** what was on the screen when the menu or the editor opened, and what the edit makes of exactly that */
  before: HarnessDoc;
  after: HarnessDoc;
  /** how many edits the server had taken when it was committed */
  known: number;
  /** the connection was broken at the time */
  offline: boolean;
  /** on the screen itself, just before and after it was committed */
  screen: { before: string; after: string };
  /** the drawing on the screen once it was committed, with what others did since `before` */
  own?: HarnessDoc;
  /** others changed the drawing between opening the menu and doing what it says */
  overtaken?: boolean;
}

export interface Evidence {
  start: HarnessDoc;
  acts: readonly Act[];
  log: readonly Accepted[];
  notices: readonly (readonly Notice[])[];
}

/** A drawing with everything the oracle reads from it, each worked out once. */
class Sheet {
  private known: { facts?: Facts; problems?: Set<string>; sent?: string } = {};
  constructor(readonly doc: HarnessDoc) {}
  get facts(): Facts {
    return (this.known.facts ??= facts(this.doc));
  }
  get problems(): Set<string> {
    return (this.known.problems ??= problems(this.doc));
  }
  get sent(): string {
    return (this.known.sent ??= sent(this.doc));
  }
}

/** The most that is said about one edit: the first few already tell what went wrong. */
const TOLD = 6;

export function judge({ start, acts, log, notices }: Evidence): string[] {
  const wrong: string[] = [];
  const sheets = [new Sheet(start), ...log.map((entry) => new Sheet(entry.doc()))];
  const byId = new Map<string, Act>();
  for (const act of acts) if (act.did.did === "made" || act.did.did === "refused") byId.set(act.did.id, act);

  const settledAtStart = isSettled(start);
  const seen = new Set<string>();
  const done = new Map<number, Done[]>();
  log.forEach((entry, i) => {
    const act = byId.get(entry.id);
    const who = act ? `#${entry.seq} ${name(act)}` : `#${entry.seq}`;
    const say = (list: readonly string[]): void => {
      for (const line of list.slice(0, TOLD)) wrong.push(`${who}: ${line}`);
      if (list.length > TOLD) wrong.push(`${who}: and ${list.length - TOLD} more like it`);
    };
    if (entry.seq !== i + 1) say([`has number ${entry.seq} and is number ${i + 1} in the list`]);
    if (!act) {
      say(["is in the list and nobody made it"]);
      return;
    }
    if (seen.has(entry.id)) say(["went in twice"]);
    seen.add(entry.id);
    if (act.did.did === "refused") say(["went in after it was turned down"]);
    const [was, now] = [sheets[i]!, sheets[i + 1]!];
    // an edit and its undo with nothing in between leave the drawing as it was, whatever half of
    // the edit somebody else had done as well
    const nothing =
      act.kind !== "edit" &&
      byId.get(log[i - 1]?.id ?? "")?.by === act.by &&
      now.sent === sheets[i - 1]!.sent;
    const stretched = sheets.slice(act.known, i + 1).some(({ facts: f }) => f.layout.has("doc/scale"));
    const undo = judgeUndo(act, was, now, done, entry.id);
    // of an edit that somebody else had done a part of, only the rest was there to be taken back
    const rest = act.kind !== "edit" && !undo.length && done.get(act.by)!.at(-1)!.partly;
    if (!nothing && !rest) say(judgeStep(was, now, act, { alone: act.known === i, stretched }));
    if (settledAtStart && !isSettled(now.doc)) say(["leaves worked-out values that are out of date"]);
    say(undo);
  });

  acts.forEach((act) => wrong.push(...judgeOutcome(act, { acts, sheets, seen, notices })));
  for (const act of acts) {
    const id = "id" in act.did ? act.did.id : undefined;
    const refused = notices[act.by]?.some((notice) => notice.edit === id);
    if (refused && log.every((entry) => (byId.get(entry.id)?.by ?? act.by) === act.by)) {
      wrong.push(`${name(act)}: was turned down, and nobody else had done anything`);
    }
  }
  notices.forEach((list, client) => {
    for (const notice of list) {
      if (byId.get(notice.edit)?.by !== client)
        wrong.push(`client ${client} was told about an edit that is not theirs`);
      if (seen.has(notice.edit))
        wrong.push(`client ${client} was told that an edit did not go in, and it did`);
      if (!notice.text.trim()) wrong.push(`client ${client} got a notice that says nothing`);
    }
  });
  return wrong;
}

const name = (act: Act): string => `client ${act.by} "${act.words}"`;

/* ------------------------------ one edit going in ------------------------------ */

/**
 * `alone`: nothing went in between this edit and what its author had on the screen.
 * `stretched`: the drawing was to scale at some moment in between, if only until that was undone.
 */
function judgeStep(
  was: Sheet,
  now: Sheet,
  act: Act,
  { alone, stretched }: { alone: boolean; stretched: boolean },
): string[] {
  const out: string[] = [];
  const plain = act.kind === "edit";
  const s0 = new Sheet(act.before);
  const s1 = new Sheet(plain ? withPlainIds(act.before, act.after) : act.after);
  const renamed = plain ? withPlainIds(was.doc, now.doc) : now.doc;
  const d1 = renamed === now.doc ? now : new Sheet(renamed);

  // nobody else did anything in between: then every last cell has to be as on the screen.
  // Without marks two rows that were swapped can look like two cells that were. What was there
  // for a while when it was done, and is taken back by now, it may have made use of
  if (was.sent === s0.sent && (alone || (isMarked(was.doc) && !act.overtaken))) {
    if (d1.sent !== s1.sent) out.push(`is not what was on the screen: ${firstDifference(s1.sent, d1.sent)}`);
  }
  const own = act.own && new Sheet(act.own);
  for (const problem of d1.problems) {
    if ([was, s1, s0].some((sheet) => sheet.problems.has(problem)) || own?.problems.has(problem)) continue;
    out.push(`makes a fault that nobody's screen had: ${problem}`);
  }
  out.push(
    ...sameChange(was.facts, d1.facts, s0.facts, s1.facts, { overtaken: act.overtaken === true, stretched }),
  );
  const twins = [...was.problems].some((problem) => problem.startsWith("two connectors are called"));
  out.push(
    ...sameSurroundings(was.facts, d1.facts, s0.facts, s1.facts, {
      overtaken: act.overtaken === true,
      twins,
    }),
  );
  return out;
}

const shown = (value: unknown): string => (value === undefined ? "nothing" : `'${String(value)}'`);

/** Whether the drawing changed as the screen did. */
function sameChange(
  d0: Facts,
  d1: Facts,
  s0: Facts,
  s1: Facts,
  { overtaken, stretched }: { overtaken: boolean; stretched: boolean },
): string[] {
  const out: string[] = [];
  const adopts = overtaken && adoptsNets(s0, s1);
  const doubled = new Set([d0, d1, s0, s1].flatMap((f) => [...f.doubled]));
  // two pins that change places take along what is written on them, also what somebody has just written
  const swapped = (key: string): boolean => {
    const table = /^(table\/[^/]*\/cavity )[^/]*\/text /.exec(key)?.[1];
    return !!table && swapsPins(s0, s1, table) && swapsPins(d0, d1, table);
  };
  for (const key of new Set([...d0.said.keys(), ...d1.said.keys(), ...s0.said.keys(), ...s1.said.keys()])) {
    // a row of these goes by its pin on one drawing and by all of its text on the other
    const table = doubled.size ? /^(table\/[^/]*)\/(?:cavity |a row saying )/.exec(key)?.[1] : undefined;
    if (table && doubled.has(table)) continue;
    const [a, b, c, d] = [d0.said.get(key), d1.said.get(key), s0.said.get(key), s1.said.get(key)];
    // the last one to go takes it along, and here it was not the last one any more
    if (AS_NEEDED.test(key) && (overtaken || a === undefined || d === undefined)) continue;
    if (adopts && /^net\/|\/(?:net|color|section)$/.test(key)) continue;
    // the first cable makes cables of all the names that are on wires, and this one is on none by now
    const cable = /^cable\/([^/]*)/.exec(key)?.[1];
    if (cable !== undefined && overtaken && a === undefined && b === undefined && adoptsCables(s0, s1)) {
      if (![...d1.said].some(([at, value]) => at.endsWith("/cable") && value === cable)) continue;
    }
    // it also writes them at the other ends of these wires, which can be others by now
    if (overtaken && a === b && key.endsWith("/cable") && adoptsCables(s0, s1)) continue;
    // it would have made a net of this name, and somebody already had: the net is as they made it
    if (key.startsWith("net/") && c === undefined && a !== undefined && a === b) continue;
    if (overtaken && (PICKED.test(key) || (a === b && FOLLOWS.test(key)))) continue;
    if (overtaken && a === undefined && c === d && nextFree(key, d0, s0, s1)) continue;
    if (counts(a) && counts(b) && counts(c) && counts(d)) {
      const [real, meant] = [(b ?? 0) - (a ?? 0), (d ?? 0) - (c ?? 0)];
      // both did the same thing or a part of it, and the second one found that done
      if (real !== meant && !(b === d && Math.abs(real) < Math.abs(meant)) && !swapped(key))
        out.push(
          `${key}: ${real > 0 ? "+" : ""}${real}, and ${meant > 0 ? "+" : ""}${meant} on the author's screen`,
        );
      continue;
    }
    if (c === d) {
      if (a !== b) out.push(`${key} went from ${shown(a)} to ${shown(b)}, which its author did not do`);
    } else if (b !== d) out.push(`${key} is ${shown(b)}, and its author made it ${shown(d)}`);
    else if (a !== c && a !== d)
      out.push(`${key} was ${shown(a)} and is written over by somebody who saw ${shown(c)}`);
  }
  const free = stretched || follows(d1);
  // a connector that was mated while the drag went on comes along
  const mated = new Set<string | undefined>();
  for (const [key, mate] of d0.said) {
    const node = /^node\/([^/]*)\/mate$/.exec(key)?.[1];
    if (node && s0.said.get(key) !== mate) mated.add(node).add(String(mate).replace(/"/g, ""));
  }
  for (const [key, value] of d1.layout) {
    // a folded table is where its connector is
    const folded = d1.layout.has(key.replace(/\/[xy]$/, "/collapsed"));
    if (
      d0.layout.get(key) !== value &&
      s1.layout.get(key) !== value &&
      !free &&
      !folded &&
      !mated.has(key.split("/")[1])
    ) {
      // a label that came while the menu was open goes along when its branch is split
      const unseen = !s0.layout.has(key) && /^(?:inline\/|segment\/new )/.test(key);
      if (s0.layout.get(key) === s1.layout.get(key) && !unseen)
        out.push(`${key} moved, and its author did not move it`);
    }
  }
  return out;
}

/** Whether all that changed in the words of a table is that two pins have each other's. */
function swapsPins(before: Facts, after: Facts, table: string): boolean {
  const words = (f: Facts): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [key, count] of [...f.said].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const [, pin, text] =
        /^([^/]*)\/text (.*)$/s.exec(key.startsWith(table) ? key.slice(table.length) : "") ?? [];
      if (pin !== undefined) out.set(pin, `${out.get(pin) ?? ""}${JSON.stringify([text, count])}`);
    }
    return out;
  };
  const [was, is] = [words(before), words(after)];
  const other = [...new Set([...was.keys(), ...is.keys()])].filter((pin) => was.get(pin) !== is.get(pin));
  const [p, q] = other as [string, string];
  return other.length === 2 && was.get(p) === is.get(q) && was.get(q) === is.get(p);
}

/** A list and a column that are there when something needs them, whoever that was. */
const AS_NEEDED = /^doc\/(?:nets|cables|modules)$|\/heading Cable$/;

/** The first net makes nets of all the names that are on wires by then, which can be others than when the menu opened. */
const adoptsNets = (s0: Facts, s1: Facts): boolean => {
  const has = (f: Facts): boolean => [...f.said.keys()].some((key) => key.startsWith("net/"));
  return !has(s0) && has(s1);
};

const adoptsCables = (s0: Facts, s1: Facts): boolean => {
  const has = (f: Facts): boolean => [...f.said.keys()].some((key) => key.startsWith("cable/"));
  return !has(s0) && has(s1);
};

/** A name that is still free when a thing is made: it was not chosen by anybody. */
const PICKED = /^node\/new [^/]*\/name$|^table\/new [^/]*\/title$/;
/** Whether this is a new row that has the next number, as the one its author would have given is taken by now. */
function nextFree(key: string, now: Facts, before: Facts, after: Facts): boolean {
  const [, rows] = /^(table\/[^/]*\/cavity )[^/]*(?:\/cavity)?$/.exec(key) ?? [];
  const isNew = (other: string): boolean =>
    other.startsWith(rows!) && !other.slice(rows!.length).includes("/") && !before.said.has(other);
  return !!rows && [...after.said.keys()].some((other) => isNew(other) && now.said.has(other));
}

/**
 * What an edit brings with it when the drawing has the occasion for it: the net of what a pin is
 * wired to, and the branch that a splice is put on. It may do without, and not bring another one.
 */
const FOLLOWS = /^segment\/new |\/(?:net|color|section)$/;

const counts = (value: unknown): value is number | undefined =>
  value === undefined || typeof value === "number";

/** Whether where things are drawn follows from other things, so that moving one moves others. */
const follows = (f: Facts): boolean =>
  f.layout.has("doc/scale") || [...f.said.keys()].some((key) => key.startsWith("module/"));

/** A net without a colour and a size gives a wire as much as no net does. */
const saysNothing = (net: string): string => (net === "|" ? "" : net);

/** Whether what an edit was about still is what its author was looking at. */
function sameSurroundings(
  d0: Facts,
  d1: Facts,
  s0: Facts,
  s1: Facts,
  { overtaken, twins }: { overtaken: boolean; twins: boolean },
): string[] {
  const out: string[] = [];
  const touched = new Set<string>();
  for (const key of new Set([...s0.said.keys(), ...s1.said.keys()])) {
    if (s0.said.get(key) === s1.said.get(key)) continue;
    const row = /^(table\/[^/]*\/(?:row|cavity) [^/]*)\/(?!text )/.exec(key)?.[1];
    if (row) touched.add(row);
  }
  const changed = (row: string): boolean =>
    [...d1.said].some(([key, value]) => key.startsWith(`${row}/`) && d0.said.get(key) !== value);
  for (const row of touched) {
    const [real, meant] = [d1.rows.get(row), s1.rows.get(row)];
    if (!real || !meant) continue;
    const without = overtaken && (d0.rows.get(row)?.net ?? "") === real.net;
    // the names in a table that is not tracked any more are its own
    const tracking = `table/${real.table}/autoLink`;
    const untracked = overtaken && s0.said.get(tracking) !== d0.said.get(tracking);
    if (without && !changed(row)) continue;
    for (const [what, a, b] of [
      // which of two connectors of one name a table is of, nobody can say
      ...(twins ? [] : [["is on", real.pin, meant.pin] as const]),
      ["goes to", real.goes, meant.goes],
      ["joins connectors of the types", real.types, meant.types],
      ...(without || untracked || (overtaken && adoptsNets(s0, s1))
        ? []
        : [["is on a net of colour and size", saysNothing(real.net), saysNothing(meant.net)] as const]),
    ] as const) {
      if (a !== b) out.push(`${row} ${what} ${shown(a)}, and for its author it was ${shown(b)}`);
    }
  }
  // a shield is grounded at what is on a pin, and goes where that goes
  const list = (set: ReadonlySet<string> | undefined): string => [...(set ?? [])].sort().join(", ");
  for (const [pin, shields] of s1.grounds) {
    if (list(shields) === list(s0.grounds.get(pin)) || list(d1.grounds.get(pin)) !== list(shields)) continue;
    const [real, meant] = [list(d1.wires.get(pin)), list(s1.wires.get(pin))];
    if (real !== meant)
      out.push(
        `a shield is grounded at ${pin} with ${shown(real)} on it, where its author saw ${shown(meant)}`,
      );
  }
  for (const row of touched) {
    const pin = s0.rows.get(row)?.pin;
    if (!pin || s1.rows.get(row)?.goes === s0.rows.get(row)?.goes) continue;
    // one that is not grounded there any more is not put on another wire
    const known = s0.grounds.get(pin);
    const unseen = [...(d0.grounds.get(pin) ?? [])].filter((shield) => !known?.has(shield));
    if (unseen.length)
      out.push(
        `${row} gets another wire, with ${unseen.join(", ")} grounded at it, which its author did not see`,
      );
  }
  // a new wire on a pin where somebody else has put one
  for (const [pin, ends] of twins ? [] : s1.wires) {
    if (s1.hubs.has(pin) || s1.hubs.has(connectorOf(pin))) continue;
    const had = s0.wires.get(pin);
    if ([...ends].every((end) => had?.has(end))) continue;
    // a connector that is deleted leaves its table, with the wires it had, which are the same ones
    const met = [...ends].some((end) => !had?.has(end) && /^<(?!table ).*>\../.test(end));
    if (!met && ends.size <= (had?.size ?? 0)) continue;
    const others = (f: Facts): string =>
      [...(f.wires.get(pin) ?? [])]
        .filter((end) => !ends.has(end) || had?.has(end))
        .sort()
        .join(", ");
    if (others(d1) !== others(s1))
      out.push(
        `${pin} gets a wire and also has ${shown(others(d1))}, where its author saw ${shown(others(s1))}`,
      );
  }
  const recoloured = new Set<string>();
  for (const key of new Set([...s0.said.keys(), ...s1.said.keys()])) {
    const net = /^net\/(.*)\/(?:color|size)$/.exec(key)?.[1];
    if (
      net &&
      s0.said.has(`net/${net}`) &&
      s1.said.has(`net/${net}`) &&
      s0.said.get(key) !== s1.said.get(key)
    )
      recoloured.add(net);
    const table = /^table\/([^/]*)\/connector type$/.exec(key)?.[1];
    if (
      table &&
      s0.said.get(key) !== s1.said.get(key) &&
      s0.said.has(`table/${table}`) &&
      s1.said.has(`table/${table}`)
    ) {
      const [real, meant] = [d0.tables.get(table) ?? "", s0.tables.get(table) ?? ""];
      if (real !== meant)
        out.push(`table ${table} gets another connector type, with wires its author had not seen`);
    }
  }
  for (const net of recoloured) {
    const on = (f: Facts): string => [...(f.nets.get(net.trim().toLowerCase()) ?? [])].sort().join(", ");
    if (on(d0) !== on(s0))
      out.push(`net ${net} gets another colour or size, with pins on it its author had not seen`);
  }
  return out;
}

/** Where two texts part, with a little of what is around it. */
export function firstDifference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const from = Math.max(0, i - 60);
  return `…${a.slice(from, i + 60)}… became …${b.slice(from, i + 60)}…`;
}

/* ------------------------------ undo ------------------------------ */

/** An edit that is in the drawing and can be taken back, or was taken back and can be done again. */
interface Done {
  id: string;
  words: string;
  was: Sheet;
  now: Sheet;
  /** it was undone, by the edit this now stands for */
  undone: boolean;
  /** some of what its author did had been done by somebody else when it went in */
  partly: boolean;
}

/** Whether an edit changed less in the drawing than on the screen, for that was so already. */
function wasPartlyThere(act: Act, was: Sheet, now: Sheet): boolean {
  const [s0, s1] = [facts(act.before).said, facts(withPlainIds(act.before, act.after)).said];
  const [d0, d1] = [was.facts.said, now.facts.said];
  return [...new Set([...s0.keys(), ...s1.keys()])].some(
    (key) => s0.get(key) !== s1.get(key) && d0.get(key) === d1.get(key) && d1.get(key) === s1.get(key),
  );
}

/** Undo changes back what that person's edit changed, and nothing else. */
function judgeUndo(act: Act, was: Sheet, now: Sheet, done: Map<number, Done[]>, id: string): string[] {
  const own = done.get(act.by) ?? [];
  done.set(act.by, own);
  if (act.kind === "edit") {
    // a new edit is the end of what could be done again
    const partly = wasPartlyThere(act, was, now);
    done.set(act.by, [
      ...own.filter((d) => !d.undone),
      { id, words: act.words, was, now, undone: false, partly },
    ]);
    return [];
  }
  const open = own.filter((d) => d.undone === (act.kind === "redo"));
  const found = [...open].reverse().find((d) => isInverse(d, was, now));
  if (!found) {
    return [
      `changed something else than one of this person's own edits (${open.map((d) => d.words).join("; ") || "there is none"})`,
    ];
  }
  // what stands now is the way back: doing that the other way round is the next step
  Object.assign(found, { was, now, undone: !found.undone });
  // the last one undone is the first one to be done again
  done.set(act.by, [...own.filter((d) => d !== found), found]);
  return [];
}

function isInverse({ was, now }: Done, from: Sheet, to: Sheet): boolean {
  for (const key of new Set([was, now, from, to].flatMap((s) => [...s.facts.said.keys()]))) {
    if (AS_NEEDED.test(key)) continue;
    const [a, b, c, d] = [was, now, from, to].map((s) => s.facts.said.get(key));
    // it was made by that edit, and somebody has taken it away since
    if (a === undefined && c === undefined && d === undefined) continue;
    if (counts(a) && counts(b) && counts(c) && counts(d)) {
      if ((d ?? 0) - (c ?? 0) !== (a ?? 0) - (b ?? 0)) return false;
    } else if (a === b ? c !== d : c !== b || d !== a) return false;
  }
  return true;
}

/* ------------------------------ what became of every edit ------------------------------ */

function judgeOutcome(
  act: Act,
  {
    acts,
    sheets,
    seen,
    notices,
  }: Pick<Evidence, "acts" | "notices"> & { sheets: readonly Sheet[]; seen: ReadonlySet<string> },
): string[] {
  const { did } = act;
  const unchanged = act.screen.before === act.screen.after;
  if (did.did === "paused") {
    if (!act.offline) return [`${name(act)}: was held back though the connection was there`];
    return unchanged ? [] : [`${name(act)}: changed the drawing while editing was paused`];
  }
  if (act.offline && !unchanged) return [`${name(act)}: changed the drawing without a connection`];
  if (did.did === "nothing") {
    if (!unchanged) return [`${name(act)}: changed the drawing and said it did not`];
    // somebody else may have done the same thing since the menu opened, or taken away what it was about
    return act.kind !== "edit" || act.overtaken || isIn(act, sheets)
      ? []
      : [`${name(act)}: did nothing, and nobody was told`];
  }
  const told = (notices[act.by] ?? []).filter((notice) => notice.edit === did.id).length;
  if (told > 1) return [`${name(act)}: was turned down ${told} times`];
  if (did.did === "refused") {
    if (!unchanged) return [`${name(act)}: was turned down and changed the drawing`];
    return told ? [] : [`${name(act)}: was turned down, and nobody was told`];
  }
  if (seen.has(did.id) || told || isIn(act, sheets)) return [];
  // the server can have been further than the screen: an undo by whoever did the same has come since
  const was = sent(act.before);
  const from = sheets.slice(0, act.known + 1).findIndex((sheet) => sheet.sent === was);
  if (from >= 0 && isIn({ ...act, known: from }, sheets)) return [];
  // what never went in, for somebody else did the same, has nothing to take back; it is judged itself
  const earlier = act.kind === "edit" ? [] : acts.slice(0, acts.indexOf(act));
  if (earlier.some(({ by, did: was }) => by === act.by && was.did === "made" && !seen.has(was.id))) return [];
  return [`${name(act)}: is not in the drawing, and its author was not told`];
}

/** Whether all an edit wanted was already so at some moment from when it was made. */
function isIn(act: Act, sheets: readonly Sheet[]): boolean {
  const [s0, s1] = [facts(act.before), facts(withPlainIds(act.before, act.after))];
  const keys = [...new Set([...s0.said.keys(), ...s1.said.keys()])].filter(
    (key) => s0.said.get(key) !== s1.said.get(key) && !AS_NEEDED.test(key),
  );
  return sheets
    .slice(act.known)
    .some(({ facts: f }) => keys.every((key) => f.said.get(key) === s1.said.get(key)));
}
