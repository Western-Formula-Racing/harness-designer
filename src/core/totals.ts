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
  // one a branch was drawn through is a junction for now, and still where wires end
  return !!node && node.style !== "splice" && !!node.name.trim();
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
  const stubs = spliceStubs(doc, onRun);
  for (const seg of doc.segments) {
    // an estimate stands on a total, and goes when the total does
    if (seg.est && !onRun.has(seg) && !stubs.has(seg)) clear(seg);
    if (stubs.has(seg) && !seg.len.trim()) write(seg, 0);
  }

  const settled = (r: Run): boolean =>
    addsUp(
      r.path.reduce((sum, s) => sum + (branchLengthMm(doc, s) ?? NaN), 0),
      r.mm,
    );
  if (runs.every(settled)) return;

  // a branch squeezed to nothing by a total since put right gets its drawn length back
  const squeezed = (s: Segment): boolean => (branchLengthMm(doc, s) ?? 0) <= 2 * MIN;
  const free = [...onRun].filter((s) => s.est || !s.len.trim());
  const ratios = runs
    .map((r) => r.mm / r.path.reduce((sum, s) => sum + drawn(doc, s), 0))
    .sort((a, b) => a - b);
  const ratio = ratios[Math.floor(ratios.length / 2)]!;
  // the starting point: what a branch is estimated at now, or how long it looks
  const start = new Map(
    free.map(
      (s) => [s, Math.max(MIN, squeezed(s) ? drawn(doc, s) * ratio : branchLengthMm(doc, s)!)] as const,
    ),
  );
  const fixed = (s: Segment): number => branchLengthMm(doc, s) ?? 0;

  // told apart by what the answer rests on, so a drawing left with a contradiction is not worked out at every edit
  const key = JSON.stringify([doc.totals, doc.segments.map((s) => [s.id, s.a, s.b, s.len, s.est])]);
  if (key === hopeless) return;

  let found = solve(runs, start, fixed);
  if (!found) {
    // some totals cannot be true together: those that are stay, and of the rest as many as can be, in order
    const kept = runs.filter(settled);
    found = new Map(
      kept.flatMap((r) => r.path).flatMap((s) => (start.has(s) ? [[s, branchLengthMm(doc, s)!]] : [])),
    );
    for (const run of runs) {
      if (kept.includes(run)) continue;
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
  if (!runs.every(settled))
    hopeless = JSON.stringify([doc.totals, doc.segments.map((s) => [s.id, s.a, s.b, s.len, s.est])]);
}

/** The last drawing whose totals could not all be met, once as many as could be were. */
let hopeless = "";

/** Forgets where breakouts were estimated or slid to: they are worked out again from the drawing. */
export function estimateAfresh(doc: HarnessDoc): void {
  for (const seg of doc.segments) clear(seg);
}

/** Whether a total has a say in how long a branch is. */
export const onTotal = (doc: HarnessDoc, seg: Segment): boolean =>
  runsOf(doc).some((r) => r.path.includes(seg));

function clear(seg: Segment): void {
  if (seg.est) seg.len = "";
  delete seg.est;
}

/**
 * The stubs that show a splice beside the bundle, which are no length of wire.
 * Only a splice that wires of two connectors meet at is one: anything else at the
 * end of a branch may be where the wire really goes, and how far is not known.
 */
function spliceStubs(doc: HarnessDoc, onRun: ReadonlySet<Segment>): Set<Segment> {
  const nodes = new Set([...onRun].flatMap((s) => [s.a, s.b]));
  const comeTo = new Map<string, Set<string>>();
  for (const { table, cols, owner } of cavityTables(doc)) {
    for (const row of table.rows) {
      const to = cell(row, cols.dest);
      comeTo.set(to, (comeTo.get(to) ?? new Set()).add(owner));
    }
  }
  const isStub = (end: string, other: string): boolean => {
    const node = findNode(doc, end);
    if (node?.style !== "splice" || nodeDegree(doc, end) !== 1 || !nodes.has(other)) return false;
    return (comeTo.get(node.name.trim())?.size ?? 0) > 1;
  };
  return new Set(doc.segments.filter((s) => !onRun.has(s) && (isStub(s.a, s.b) || isStub(s.b, s.a))));
}

/** Good enough that no tape measure could tell. */
const CLOSE = 0.001;
const ROUNDS = 80;

/**
 * The lengths nearest to the starting ones, in proportion, that make every run
 * add up and leave no branch shorter than `MIN`; null when there are none.
 *
 * Each run has one multiplier, and a branch changes by the sum of those of the
 * runs through it. The right multipliers are where a convex function is lowest,
 * which Newton's method finds in a few rounds however the runs overlap. When the
 * totals contradict each other there is no lowest point, and it never arrives.
 */
function solve(
  runs: readonly Run[],
  from: ReadonlyMap<Segment, number>,
  fixed: (seg: Segment) => number,
): Map<Segment, number> | null {
  const segs = [...new Set(runs.flatMap((r) => r.path))].filter((s) => from.has(s));
  const base = segs.map((s) => from.get(s)!);
  const index = new Map(segs.map((s, i) => [s, i]));
  const parts = runs.map((run) => ({
    free: run.path.flatMap((s) => index.get(s) ?? []),
    mm: run.mm - run.path.reduce((sum, s) => sum + (index.has(s) ? 0 : fixed(s)), 0),
  }));
  if (parts.some((p) => (p.free.length ? p.mm < p.free.length * MIN - CLOSE : !addsUp(p.mm, 0)))) return null;
  const open = parts.filter((p) => p.free.length);

  const shift = (by: readonly number[]): number[] => {
    const out = segs.map(() => 0);
    open.forEach((p, r) => p.free.forEach((i) => (out[i]! += by[r]!)));
    return out;
  };
  const lengths = (by: readonly number[]): number[] =>
    shift(by).map((z, i) => Math.max(MIN, base[i]! * (1 + z)));
  /** What is lowest where every run adds up: its slope along each multiplier is how far off that run is. */
  const height = (by: readonly number[]): number =>
    shift(by).reduce((sum, z, i) => {
      const g = base[i]!;
      const floor = MIN / g - 1;
      return (
        sum + (z > floor ? g * (z + (z * z) / 2) : g * (floor + (floor * floor) / 2) + MIN * (z - floor))
      );
    }, 0) - open.reduce((sum, p, r) => sum + by[r]! * p.mm, 0);

  let by = open.map(() => 0);
  for (let round = 0; round < ROUNDS; round++) {
    const now = lengths(by);
    const off = open.map((p) => p.free.reduce((sum, i) => sum + now[i]!, 0) - p.mm);
    if (off.every((mm) => Math.abs(mm) < CLOSE)) {
      return tidy(runs, new Map(segs.map((s, i) => [s, now[i]!])), fixed);
    }
    const through = open.map((p) => new Set(p.free.filter((i) => now[i]! > MIN)));
    const slope = through.map((a) =>
      through.map((b) => [...a].reduce((sum, i) => sum + (b.has(i) ? base[i]! : 0), 0)),
    );
    const step = solveLinear(slope, off);
    const down = step.reduce((sum, d, r) => sum + d * off[r]!, 0);
    const at = height(by);
    let part = 1;
    const moved = (): number[] => by.map((v, r) => v - part * step[r]!);
    while (part > 1e-12 && height(moved()) > at - 1e-4 * part * down) part /= 2;
    if (part <= 1e-12) {
      // too near the bottom for the height to tell, where the full step is the right one
      part = 1;
    }
    by = moved();
  }
  return null;
}

/** Solves a symmetric system by elimination, leaning a little to small answers where it has many. */
function solveLinear(matrix: readonly (readonly number[])[], right: readonly number[]): number[] {
  const n = right.length;
  const lean = 1e-9 * Math.max(1, ...matrix.map((row, i) => row[i]!));
  const rows = matrix.map((row, i) => [...row.map((v, j) => (i === j ? v + lean : v)), right[i]!]);
  for (let col = 0; col < n; col++) {
    let best = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(rows[r]![col]!) > Math.abs(rows[best]![col]!)) best = r;
    [rows[col], rows[best]] = [rows[best]!, rows[col]!];
    const pivot = rows[col]!;
    for (let r = col + 1; r < n; r++) {
      const row = rows[r]!;
      const times = row[col]! / pivot[col]!;
      if (times) for (let c = col; c <= n; c++) row[c]! -= times * pivot[c]!;
    }
  }
  const out = right.map(() => 0);
  for (let r = n - 1; r >= 0; r--) {
    const row = rows[r]!;
    let sum = row[n]!;
    for (let c = r + 1; c < n; c++) sum -= row[c]! * out[c]!;
    out[r] = sum / row[r]!;
  }
  return out;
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
  const at = runsOf(doc)
    .map((r) => r.path.filter((s) => s.a === id || s.b === id))
    .filter((touching) => touching.length);
  // where a total ends there is nothing past it to give
  if (at.some((touching) => touching.length === 1)) return null;
  const pairs = at;
  const first = pairs[0];
  if (!first) return null;
  const shared = first.filter((s) => pairs.every((pair) => pair.includes(s)));
  // with one way through, either end would do: it is measured from the end the total was given from
  const along = shared[0];
  if (!along) return null;
  const others = [...new Set(pairs.flat())].filter((s) => s !== along);
  return [along, ...others].every((s) => s.est) ? { along, others } : null;
}

/** Whether dragging a breakout can slide it. */
export const canSlide = (doc: HarnessDoc, id: string): boolean => slideOf(doc, id) !== null;

/** A breakout as it was when it was taken hold of. */
export interface Hold {
  /** the branch it slides along */
  along: string;
  mm: number;
  /** how far apart the ends of that branch were drawn */
  span: number;
}

const spanOf = (doc: HarnessDoc, seg: Segment, from: Point, to: Point): number =>
  doc.square && !seg.points?.length
    ? Math.abs(to.x - from.x) + Math.abs(to.y - from.y)
    : Math.hypot(to.x - from.x, to.y - from.y);

/** Takes hold of a breakout to slide it; null when it cannot, or the drawing is not to scale. */
export function holdBreakout(doc: HarnessDoc, id: string): Hold | null {
  const slide = doc.scale?.on ? slideOf(doc, id) : null;
  if (!slide) return null;
  const { along } = slide;
  const [a, b] = [findNode(doc, along.a)!, findNode(doc, along.b)!];
  return { along: along.id, mm: branchLengthMm(doc, along)!, span: spanOf(doc, along, a, b) };
}

/**
 * Slides a breakout to a point, in a drawing to scale: the branch it comes from
 * changes by as much as the hand has moved since `hold`, the ones past it give or
 * take the difference, and no total changes. It goes by the change and not by how
 * long the branch is drawn, which for a short one is longer than it is. False
 * when it cannot slide, and nothing is done.
 */
export function slideBreakout(
  doc: HarnessDoc,
  id: string,
  to: Point,
  hold: Hold | null = holdBreakout(doc, id),
): boolean {
  const slide = hold && doc.scale?.on ? slideOf(doc, id) : null;
  const node = findNode(doc, id);
  if (!hold || !slide || !node || !doc.scale || slide.along.id !== hold.along) return false;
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
  // a branch with bends is longer than from end to end, and stays so in proportion
  const winding = drawn(doc, along) / Math.max(1, spanOf(doc, along, from, node));
  const mm =
    hold.mm + ((spanOf(doc, along, from, spot) - hold.span) * winding * doc.scale.mmPerSquare) / SQUARE;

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
/** Written with a comma for the thousands it would be read as a decimal, a thousand times too short. */
const THOUSANDS = /^\s*\d{1,3}(,\d{3})+(?!\d)/;

/** What a heading such as `Length (cm)` says its bare numbers are in; null when that is not a unit. */
function headingUnit(heading: string): string | null {
  const unit =
    /[([/]\s*([^)\]]*?)\s*[)\]]?\s*$/.exec(heading)?.[1] ??
    /\s(mm|cm|dm|m|in|ft)$/i.exec(heading.trim())?.[1];
  if (unit === undefined) return "mm";
  return parseLengthMm(`1 ${unit}`) === null ? null : unit;
}

export interface TotalsImport {
  /** totals read, one for each pair of connectors */
  read: number;
  /** pairs whose rows give different lengths, left as they were */
  differ: string[];
  /** rows whose length is not clear, or whose wire goes to no one connector */
  loose: number;
}

/**
 * Reads the totals out of a Length column of the pin tables, or the Notes column
 * of a table without one. A wire to a splice counts to the connector past it.
 */
export function importTotals(doc: HarnessDoc): TotalsImport {
  const names = namedNodes(doc);
  const info = pinInfo(doc);
  const pairs = new Map<string, { a: string; b: string; lengths: number[]; label: string }>();
  let loose = 0;
  for (const { table, cols, owner } of cavityTables(doc)) {
    const heads = table.head ?? [];
    const ordered = [LENGTH_HEAD, NOTES_HEAD].map((re) => heads.findIndex((h) => re.test(h.trim())));
    const col = ordered.find((i) => i >= 0);
    const own = names.get(owner);
    if (col === undefined || !own) continue;
    const unit = headingUnit(heads[col] ?? "");
    for (const row of table.rows) {
      const text = cell(row, col);
      const bare = /^[\d.,]+$/.test(text);
      const mm = parseLengthMm(bare ? `${text} ${unit ?? "mm"}` : text);
      if (mm === null && !THOUSANDS.test(text)) continue;
      if (mm === null || THOUSANDS.test(text) || (bare && unit === null)) {
        loose++;
        continue;
      }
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
        lengths: [] as number[],
        label: `${far.name.trim()} – ${own.name.trim()}`,
      };
      if (!pair.lengths.some((known) => addsUp(known, mm))) pair.lengths.push(mm);
      pairs.set(key, pair);
    }
  }
  const out: TotalsImport = { read: 0, differ: [], loose };
  for (const { a, b, lengths, label } of pairs.values()) {
    if (lengths.length > 1) out.differ.push(label);
    else {
      setTotal(doc, a, b, lengths[0]!);
      out.read++;
    }
  }
  return out;
}
