/** Where along a line a splice goes, from what is measured of the branches the line runs through. */
import { cutLength, type Line } from "./cansplice";
import { findSegment } from "./doc";
import { mmText, parseLengthMm } from "./length";
import { branchLengthMm, endpointConnector, namedNodes, pathNodes, routeWires } from "./routing";
import type { HarnessDoc } from "./types";
import { wireKey } from "./wirekey";

/** A point of a branch, from 0 to 1 along it as it is drawn. */
export interface Spot {
  segment: string;
  share: number;
}

/**
 * Where a branch is cut for a splice, with what its two halves measure in the order
 * it is drawn, or a point of the bundle that is there already.
 */
export type SplicePlace = (
  { segment: string; share: number; lengths: readonly [string, string] } | { node: string }
) & {
  /** another branch, whose length is known now from that of the whole line */
  measured?: { segment: string; len: string };
};

interface Step {
  segment: string;
  len: string;
  /** null when it is not measured */
  mm: number | null;
  /** it is drawn the way the line goes */
  forward: boolean;
  /** the node at its far end */
  to: string;
}

/** The branches a line runs through, from the first of its ends. */
function stepsOf(doc: HarnessDoc, line: Line): Step[] {
  const [a, b] = Object.values(line.wires)[0] ?? ["", ""];
  const route = routeWires(doc).find(({ wire }) => wireKey(wire.from, wire.to) === wireKey(a, b));
  const start = namedNodes(doc).get(endpointConnector(a));
  if (!route || !start) return [];
  const path = route.wire.from === a ? route.path : [...route.path].reverse();
  const nodes = pathNodes(doc, start.id, path);
  return path.flatMap((segment, i) => {
    const seg = findSegment(doc, segment);
    const forward = seg?.a === nodes[i];
    return seg
      ? [{ segment, len: seg.len, mm: branchLengthMm(doc, seg), forward, to: forward ? seg.b : seg.a }]
      : [];
  });
}

const sum = (steps: readonly Step[]): number | null =>
  steps.reduce<number | null>((mm, step) => (mm === null || step.mm === null ? null : mm + step.mm), 0);

export interface LineMeasure {
  /** millimetres of the branches before the one pointed at, and after it */
  from: number | null;
  after: number | null;
  /** how far along the line the point is, and how long the line is */
  at: number | null;
  total: number | null;
}

/** What is known of a line and a point of it. Null is for what a branch that is not measured leaves unknown. */
export function measureLine(doc: HarnessDoc, line: Line, spot: Spot): LineMeasure {
  const steps = stepsOf(doc, line);
  const i = steps.findIndex(({ segment }) => segment === spot.segment);
  const here = steps[i];
  if (!here) return { from: null, after: null, at: null, total: null };
  const from = sum(steps.slice(0, i));
  const halves = cutLength(here.len, spot.share).map(parseLengthMm);
  const near = here.forward ? halves[0]! : halves[1]!;
  return {
    from,
    after: sum(steps.slice(i + 1)),
    at: from === null || near === null ? null : from + near,
    total: sum(steps),
  };
}

/**
 * Where a splice goes: that many millimetres along the line, on whichever branch that
 * is, or at the point itself when nobody said. `total` is how long the whole line is,
 * which gives the branch pointed at its length when it is the only one without. Null
 * when it is not on the line.
 */
export function placeOn(
  doc: HarnessDoc,
  line: Line,
  spot: Spot,
  at: number | null,
  total: number | null = null,
): SplicePlace | null {
  const steps = stepsOf(doc, line);
  const here = steps.find(({ segment }) => segment === spot.segment);
  if (!here) return null;
  let measured: SplicePlace["measured"];
  if (here.mm === null && total !== null) {
    const others = sum(steps.filter((step) => step !== here));
    if (others === null || others >= total) return null;
    here.mm = total - others;
    here.len = `${mmText(here.mm)} mm`;
    measured = { segment: here.segment, len: here.len };
  }
  if (at === null) return { ...spot, lengths: cutLength(here.len, spot.share) };
  if (at <= 0) return null;

  let left = at;
  // the branch that shows a splice at either end is no part of the way
  const way = steps.filter((step) => step.mm !== 0);
  for (const [i, step] of way.entries()) {
    const other = measured && step !== here ? { measured } : {};
    if (step.mm === null) {
      const near = `${mmText(left)} mm`;
      return step === here ? { ...spot, lengths: step.forward ? [near, ""] : ["", near] } : null;
    }
    // to the tenth, as lengths in inches do not add up to a round number
    if (Math.abs(left - step.mm) < 0.05)
      return i < way.length - 1 ? { node: step.to, ...(measured ? { measured } : {}) } : null;
    if (left < step.mm) {
      const share = step.forward ? left / step.mm : 1 - left / step.mm;
      return { segment: step.segment, share, lengths: cutLength(step.len, share, true), ...other };
    }
    left -= step.mm;
  }
  return null;
}
