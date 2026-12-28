/**
 * Branch lengths worked out from the wires.
 *
 * What gets measured on a car is often the whole wire, from one connector to
 * the other, and not where the bundle forks on the way. So a drawing can hold
 * the totals, and the branches are given lengths that add up to them. The
 * totals say nothing about where a breakout sits: that part is an estimate, is
 * marked as one (`est`), and is what sliding a breakout changes.
 *
 * A length typed on a branch is a measurement: it is never touched, and the
 * estimates go round it.
 */
import { cavityTables, cell, findNode, findSegment, nodeDegree, segmentPath } from "./doc";
import { polylineLength } from "./geometry";
import { parseLengthMm } from "./length";
import { pinInfo } from "./pininfo";
import {
  addsUp,
  branchLengthMm,
  crossesJoint,
  findPath,
  namedNodes,
  pathLengthMm,
  totalFor,
} from "./routing";
import { SQUARE, applyScale, swingNode } from "./scale";
import type { HarnessDoc, Point, Segment, WireTotal } from "./types";

/** The shortest an estimated branch gets: a branch of no length would read as one nobody filled in. */
const MIN = 1;
/** How far off the line of its branch a breakout is still taken to be sliding along it. */
const ALONG = 10;

/* ---------------- the list ---------------- */

/** The totals read from a file: between two connectors it still has, once for each pair. */
export function normalizeTotals(raw: unknown, doc: HarnessDoc): WireTotal[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: WireTotal[] = [];
  for (const item of raw as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const { a, b, mm } = item as Record<string, unknown>;
    if (typeof a !== "string" || typeof b !== "string" || typeof mm !== "number") continue;
    if (!(mm > 0) || !Number.isFinite(mm)) continue;
    if (isEnd(doc, a) && isEnd(doc, b) && a !== b && !totalFor(out, a, b)) out.push({ a, b, mm });
  }
  return out.length ? out : undefined;
}

const isEnd = (doc: HarnessDoc, id: string): boolean => {
  const node = findNode(doc, id);
  return node?.kind === "connector" && node.style !== "splice" && !!node.name.trim();
};

/** Says how long the wires between two connectors are; null takes it off the list. */
export function setTotal(doc: HarnessDoc, a: string, b: string, mm: number | null): void {
  if (a === b) return;
  const list = doc.totals ?? [];
  const known = totalFor(list, a, b);
  if (mm === null) doc.totals = list.filter((t) => t !== known);
  else if (known) known.mm = mm;
  else doc.totals = [...list, { a, b, mm }];
  if (!doc.totals?.length) delete doc.totals;
}

export type TotalState =
  /** the branches add up to it */
  | "ok"
  /** no branches join the two */
  | "apart"
  /** two mated connectors lie on the way, so it is two wires */
  | "joint"
  /** a branch on the way says something that is not a length */
  | "text"
  /** measured branches or other totals leave no way to reach it */
  | "conflict";

export function totalState(doc: HarnessDoc, total: WireTotal): TotalState {
  const path = findPath(doc, total.a, total.b);
  if (!path) return "apart";
  if (crossesJoint(doc, total.a, path)) return "joint";
  if (path.some((id) => holdsText(doc, findSegment(doc, id)))) return "text";
  return addsUp(pathLengthMm(doc, path), total.mm) ? "ok" : "conflict";
}

const holdsText = (doc: HarnessDoc, seg: Segment | undefined): boolean =>
  !!seg?.len.trim() && branchLengthMm(doc, seg) === null;

/* ---------------- working the branches out ---------------- */

interface Run {
  mm: number;
  path: Segment[];
}

/** The totals that can be worked with, and the branches each runs along. */
function runsOf(doc: HarnessDoc): Run[] {
  const byId = new Map(doc.segments.map((s) => [s.id, s]));
  return (doc.totals ?? []).flatMap((total) => {
    const state = totalState(doc, total);
    if (state !== "ok" && state !== "conflict") return [];
    return [{ mm: total.mm, path: findPath(doc, total.a, total.b)!.map((id) => byId.get(id)!) }];
  });
}

const write = (seg: Segment, mm: number): void => {
  seg.len = `${Number(mm.toFixed(3))} mm`;
  seg.est = true;
};

const drawn = (doc: HarnessDoc, seg: Segment): number =>
  Math.max(1, polylineLength(segmentPath(doc, seg) ?? []));

/**
 * Brings the estimated branches in step with the totals. Does nothing when they
 * already add up, so what somebody has slid into place stays there; when they do
 * not, they change as little as will do.
 */
export function syncTotals(doc: HarnessDoc): void {
  if (doc.totals) {
    doc.totals = doc.totals.filter((t) => isEnd(doc, t.a) && isEnd(doc, t.b));
    if (!doc.totals.length) delete doc.totals;
  }
  if (!doc.totals && !doc.segments.some((s) => s.est)) return;

  const runs = runsOf(doc);
  const onRun = new Set(runs.flatMap((r) => r.path));
  // an estimate stands on a total, and goes when the total does
  for (const seg of doc.segments) if (seg.est && !onRun.has(seg)) clear(seg);
  zeroSpliceStubs(doc, onRun);

  const settled = (r: Run): boolean =>
    addsUp(
      r.path.reduce((sum, s) => sum + (branchLengthMm(doc, s) ?? NaN), 0),
      r.mm,
    );
  if (runs.every(settled)) return;

  const free = [...onRun].filter((s) => s.est || !s.len.trim());
  const ratios = runs
    .map((r) => r.mm / r.path.reduce((sum, s) => sum + drawn(doc, s), 0))
    .sort((a, b) => a - b);
  const ratio = ratios[Math.floor(ratios.length / 2)]!;
  // the starting point: what a branch is estimated at now, or how long it looks
  const start = new Map(
    free.map((s) => [s, Math.max(MIN, branchLengthMm(doc, s) ?? drawn(doc, s) * ratio)] as const),
  );
  const fixed = (s: Segment): number => branchLengthMm(doc, s) ?? 0;

  let found = solve(runs, start, fixed);
  if (!found) {
    // some totals cannot be true together: as many as can be are kept, in order
    const kept: Run[] = [];
    found = new Map();
    for (const run of runs) {
      const next = solve([...kept, run], start, fixed);
      if (!next) continue;
      kept.push(run);
      found = next;
    }
  }
  for (const seg of free) {
    const mm = found.get(seg);
    if (mm !== undefined) write(seg, mm);
    else clear(seg);
  }
}

function clear(seg: Segment): void {
  if (seg.est) seg.len = "";
  delete seg.est;
}

/** The stub that shows a splice beside the bundle is no length of wire. */
function zeroSpliceStubs(doc: HarnessDoc, onRun: ReadonlySet<Segment>): void {
  const nodes = new Set([...onRun].flatMap((s) => [s.a, s.b]));
  for (const seg of doc.segments) {
    if (onRun.has(seg) || seg.len.trim()) continue;
    for (const [end, other] of [
      [seg.a, seg.b],
      [seg.b, seg.a],
    ] as const) {
      const node = findNode(doc, end);
      if (node?.style === "splice" && node.name.trim() && nodeDegree(doc, end) === 1 && nodes.has(other))
        seg.len = "0 mm";
    }
  }
}

/** Good enough that no tape measure could tell. */
const CLOSE = 0.001;
const ROUNDS = 4000;

/**
 * The lengths nearest to the starting ones, in proportion, that make every run
 * add up and leave no branch shorter than `MIN`; null when there are none.
 *
 * Each run has one multiplier, and a branch moves by the sum of those of the
 * runs through it. Setting one so that its run comes out right disturbs the
 * others a little less every time round, until they all do.
 */
function solve(
  runs: readonly Run[],
  from: ReadonlyMap<Segment, number>,
  fixed: (seg: Segment) => number,
): Map<Segment, number> | null {
  const start = new Map(runs.flatMap((r) => r.path).flatMap((s) => (from.has(s) ? [[s, from.get(s)!]] : [])));
  const moved = new Map<Segment, number>([...start.keys()].map((s) => [s, 0]));
  const at = (s: Segment, more = 0): number => Math.max(MIN, start.get(s)! * (1 + moved.get(s)! + more));
  const parts = runs.map((run) => {
    const free = run.path.filter((s) => start.has(s));
    const rest = run.path.filter((s) => !start.has(s)).reduce((sum, s) => sum + fixed(s), 0);
    return { free, mm: run.mm - rest };
  });
  if (parts.some((p) => (p.free.length ? p.mm < p.free.length * MIN - CLOSE : !addsUp(p.mm, 0)))) return null;

  const open = parts.filter((p) => p.free.length);
  for (let round = 0; round < ROUNDS; round++) {
    let worst = 0;
    for (const { free, mm } of open) {
      const off = free.reduce((sum, s) => sum + at(s), 0) - mm;
      worst = Math.max(worst, Math.abs(off));
      if (Math.abs(off) < CLOSE / 10) continue;
      const by = multiplier(free, at, start, mm);
      for (const s of free) moved.set(s, moved.get(s)! + by);
    }
    if (worst < CLOSE) return tidy(runs, new Map([...start.keys()].map((s) => [s, at(s)])), fixed);
  }
  return null;
}

/** By how much the multiplier of a run has to change for its branches to come to `mm`. */
function multiplier(
  free: readonly Segment[],
  at: (s: Segment, more?: number) => number,
  start: ReadonlyMap<Segment, number>,
  mm: number,
): number {
  // from where every branch is longer than it need be, Newton comes down without overshooting
  let by = Math.max(0, ...free.map((s) => (mm - at(s)) / start.get(s)!)) + 1;
  while (free.some((s) => at(s, by) <= MIN)) by = by * 2 + 1;
  for (let i = 0; i < 100; i++) {
    const over = free.reduce((sum, s) => sum + at(s, by), 0) - mm;
    if (over < CLOSE / 100) break;
    const slope = free.reduce((sum, s) => sum + (at(s, by) > MIN ? start.get(s)! : 0), 0);
    if (!slope) break;
    by -= over / slope;
  }
  return by;
}

/**
 * Whole millimetres where the totals allow. It is the distances from one end
 * that are rounded and not the branches, whose errors would add up.
 */
function tidy(
  runs: readonly Run[],
  found: Map<Segment, number>,
  fixed: (seg: Segment) => number,
): Map<Segment, number> {
  const length = (s: Segment): number => found.get(s) ?? fixed(s);
  const segs = [...new Set(runs.flatMap((r) => r.path))];
  const beside = new Map<string, Segment[]>();
  for (const s of segs) for (const end of [s.a, s.b]) beside.set(end, [...(beside.get(end) ?? []), s]);
  const away = new Map<string, number>();
  for (const s of segs) {
    if (away.has(s.a)) continue;
    // from an end and not from a fork, so that the totals themselves come out whole
    const root = [...reachOf(s.a, beside)].find((n) => beside.get(n)!.length === 1) ?? s.a;
    away.set(root, 0);
    const queue = [root];
    for (const node of queue) {
      for (const next of beside.get(node)!) {
        const to = next.a === node ? next.b : next.a;
        if (away.has(to)) continue;
        away.set(to, away.get(node)! + length(next));
        queue.push(to);
      }
    }
  }
  const whole = (n: string): number => Math.round(Number(away.get(n)!.toFixed(2)));
  const round = new Map([...found.keys()].map((s) => [s, Math.abs(whole(s.a) - whole(s.b))] as const));
  const fits =
    [...round.values()].every((mm) => mm >= MIN) &&
    runs.every((r) =>
      addsUp(
        r.path.reduce((sum, s) => sum + (round.get(s) ?? fixed(s)), 0),
        r.mm,
      ),
    );
  return fits ? round : found;
}

function reachOf(from: string, beside: ReadonlyMap<string, Segment[]>): Set<string> {
  const seen = new Set([from]);
  for (const node of seen) for (const s of beside.get(node) ?? []) seen.add(s.a === node ? s.b : s.a);
  return seen;
}

/* ---------------- sliding a breakout ---------------- */

/**
 * The branch a breakout slides along, and the ones that give what it takes: a
 * breakout can slide when every total through it comes in by the same branch,
 * and when none of the branches concerned was measured.
 */
function slideOf(doc: HarnessDoc, id: string): { along: Segment; others: Segment[] } | null {
  const pairs = runsOf(doc)
    .map((r) => r.path.filter((s) => s.a === id || s.b === id))
    .filter((pair) => pair.length === 2);
  const first = pairs[0];
  if (!first) return null;
  const shared = first.filter((s) => pairs.every((pair) => pair.includes(s)));
  // with one way through, either end would do: it is measured from the end the total was given from
  const along = shared[0];
  if (!along) return null;
  const others = [...new Set(pairs.flat())].filter((s) => s !== along);
  return [along, ...others].every((s) => s.est) ? { along, others } : null;
}

export const canSlide = (doc: HarnessDoc, id: string): boolean => slideOf(doc, id) !== null;

/**
 * Slides a breakout to a point, in a drawing to scale: the branch it comes from
 * gets as long as it is now drawn, the ones past it give or take the difference,
 * and no total changes. False when it cannot slide, and nothing is done.
 */
export function slideBreakout(doc: HarnessDoc, id: string, to: Point): boolean {
  const slide = doc.scale?.on ? slideOf(doc, id) : null;
  const node = findNode(doc, id);
  if (!slide || !node || !doc.scale) return false;
  const { along, others } = slide;
  const from = findNode(doc, along.a === id ? along.b : along.a)!;

  const way = { x: node.x - from.x, y: node.y - from.y };
  const chord = Math.hypot(way.x, way.y);
  if (chord < 1) return false;
  const u = { x: way.x / chord, y: way.y / chord };
  const pull = { x: to.x - from.x, y: to.y - from.y };
  let spot = to;
  // a hand is never quite steady: near the line of the branch, it is the line that is meant
  if (Math.abs(pull.x * u.y - pull.y * u.x) < ALONG) {
    const far = Math.max(1, pull.x * u.x + pull.y * u.y);
    spot = { x: from.x + u.x * far, y: from.y + u.y * far };
  }
  const span = (p: Point): number =>
    doc.square && !along.points?.length
      ? Math.abs(p.x - from.x) + Math.abs(p.y - from.y)
      : Math.hypot(p.x - from.x, p.y - from.y);
  // a branch with bends is longer than from end to end, and stays so in proportion
  const winding = drawn(doc, along) / Math.max(1, span(node));
  const mm = (span(spot) * winding * doc.scale.mmPerSquare) / SQUARE;

  const now = branchLengthMm(doc, along)!;
  const spare = Math.min(...others.map((s) => branchLengthMm(doc, s)!)) - MIN;
  const by = Math.round(Math.min(spare, Math.max(MIN - now, mm - now)));
  // rounding must not take the last of a branch
  const change = by > spare || now + by < MIN ? 0 : by;
  if (change) {
    write(along, now + change);
    for (const s of others) write(s, branchLengthMm(doc, s)! - change);
  }
  swingNode(doc, id, spot, false, along.id);
  applyScale(doc, from.id);
  return true;
}

/* ---------------- reading them from the tables ---------------- */

const LENGTH_HEAD = /^(cut |wire )?length\b|^(lunghezza|len)\b/i;
const NOTES_HEAD = /^(notes?|note)$/i;

export interface TotalsImport {
  /** totals read, one for each pair of connectors */
  read: number;
  /** pairs whose rows give different lengths, left as they were */
  differ: string[];
  /** rows with a length whose wire goes to no one connector */
  loose: number;
}

/**
 * Reads the totals out of a Length column of the pin tables, or the Notes column
 * of a table without one. A wire to a splice counts to the connector past it.
 */
export function importTotals(doc: HarnessDoc): TotalsImport {
  const names = namedNodes(doc);
  const info = pinInfo(doc);
  const pairs = new Map<string, { a: string; b: string; lengths: Set<number>; label: string }>();
  let loose = 0;
  for (const { table, cols, owner } of cavityTables(doc)) {
    const heads = table.head ?? [];
    const ordered = [LENGTH_HEAD, NOTES_HEAD].map((re) => heads.findIndex((h) => re.test(h.trim())));
    const col = ordered.find((i) => i >= 0);
    const own = names.get(owner);
    if (col === undefined || !own) continue;
    for (const row of table.rows) {
      const mm = parseLengthMm(cell(row, col));
      if (mm === null) continue;
      const ends = info(table, cell(row, cols.cavity)).to;
      const far = ends.length === 1 ? names.get(ends[0]!) : undefined;
      if (!far || far.id === own.id || !isEnd(doc, far.id) || !isEnd(doc, own.id)) {
        loose++;
        continue;
      }
      const key = [own.id, far.id].sort().join("|");
      const pair = pairs.get(key) ?? {
        // a table gives the lengths of the wires that come to it
        a: far.id,
        b: own.id,
        lengths: new Set<number>(),
        label: `${far.name.trim()} – ${own.name.trim()}`,
      };
      pair.lengths.add(mm);
      pairs.set(key, pair);
    }
  }
  const out: TotalsImport = { read: 0, differ: [], loose };
  for (const { a, b, lengths, label } of pairs.values()) {
    if (lengths.size > 1) out.differ.push(label);
    else {
      setTotal(doc, a, b, [...lengths][0]!);
      out.read++;
    }
  }
  return out;
}
