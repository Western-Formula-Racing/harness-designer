/** Routes are derived from the current branches and cavity tables, never persisted. */
import { CUT_FROM_BRANCHES } from "./cutsource";
import { isSpliceNode } from "./doc";
import { parseLengthMm } from "./length";
import { buildWireList } from "./wirelist";
import type { HarnessDoc, HNode, Segment, WireRow } from "./types";

/** One wire and the branches it runs through. */
export interface RoutedWire {
  wire: WireRow;
  /** segment ids in order, from the `from` end to the `to` end */
  path: string[];
  /**
   * What it is cut to in millimetres: the length typed for it, or else what
   * `CUT_FROM_BRANCHES` says. `null` if unknown, and always when it is `jointed`.
   */
  lengthMm: number | null;
  /** sum of the branches on the way; `null` if any of them lacks a readable length */
  branchMm: number | null;
  /** Both endpoints have branches, but no route connects them. */
  unreachable: boolean;
  /** A mated pair separates wires that may have different colours and sizes. */
  jointed: boolean;
}

interface Link {
  seg: string;
  to: string;
}

/** Reciprocal mates are traversable edges with no physical branch or cut length. */
function adjacency(doc: HarnessDoc): Map<string, Link[]> {
  const graph = new Map<string, Link[]>();
  const add = (from: string, seg: string, to: string): void => {
    const links = graph.get(from);
    if (links) links.push({ seg, to });
    else graph.set(from, [{ seg, to }]);
  };
  for (const s of doc.segments) {
    add(s.a, s.id, s.b);
    add(s.b, s.id, s.a);
  }
  for (const n of doc.nodes) {
    if (n.mate && doc.nodes.some((o) => o.id === n.mate && o.mate === n.id)) add(n.id, JOINT, n.mate);
  }
  return graph;
}

/** Stands in for the branch a joint does not have. */
export const JOINT = "";

/**
 * Fewest hops, then fewest joints, breaking ties by insertion order. The path
 * omits joints and is null if disconnected.
 */
export function findPath(doc: HarnessDoc, from: string, to: string): string[] | null {
  return from === to ? [] : pathInGraph(adjacency(doc), from, to);
}

/** How a node was reached. */
interface Step {
  node: string;
  seg: string;
  hops: number;
  joints: number;
}

/**
 * Between two ways as short, the one with fewer joints wins: whether a wire
 * crosses one must not depend on which of its ends is asked about first.
 */
function pathInGraph(graph: Map<string, Link[]>, from: string, to: string): string[] | null {
  const steps = new Map<string, Step>([[from, { node: from, seg: JOINT, hops: 0, joints: 0 }]]);
  const queue: string[] = [from];

  for (let head = 0; head < queue.length; head++) {
    const node = queue[head]!;
    if (node === to) {
      const path: string[] = [];
      for (let at = to; at !== from;) {
        const step = steps.get(at)!;
        if (step.seg !== JOINT) path.push(step.seg);
        at = step.node;
      }
      return path.reverse();
    }
    const { hops, joints } = steps.get(node)!;
    for (const link of graph.get(node) ?? []) {
      const step = { node, seg: link.seg, hops: hops + 1, joints: joints + (link.seg === JOINT ? 1 : 0) };
      const known = steps.get(link.to);
      if (known && (known.hops < step.hops || known.joints <= step.joints)) continue;
      steps.set(link.to, step);
      if (!known) queue.push(link.to);
    }
  }
  return null;
}

/** Nodes that carry a name, indexed by it. A junction keeps its name when a
 * branch is drawn through what used to be a connector, so the lookup cannot
 * filter on `kind`. */
export function namedNodes(doc: HarnessDoc): Map<string, HNode> {
  const byName = new Map<string, HNode>();
  for (const n of doc.nodes) {
    const name = n.name.trim();
    if (name && !byName.has(name)) byName.set(name, n);
  }
  return byName;
}

/** Read the leading connector name from a pin, annotated terminal or splice, e.g. S1 → W1. */
export const endpointConnector = (endpoint: string): string =>
  /^\s*([A-Za-z0-9_+-]+)/.exec(endpoint)?.[1] ?? "";

/** A length written as nothing at all, `0 mm` or `0,0 cm`. A bare `0` is as likely a field nobody filled in. */
const ZERO_RE = /^0+(?:[.,]0+)?\s*(?:[a-z]+|["'])$/i;

/** Branches and splices by id, so that a long path is not one search of the document per step. */
interface DocIndex {
  nodes: Map<string, HNode>;
  segments: Map<string, Segment>;
  splices: Set<string>;
}

const isSplice = (n: HNode): boolean => isSpliceNode(n) && !!n.name.trim();

function indexDoc(doc: HarnessDoc): DocIndex {
  const nodes = new Map<string, HNode>();
  const segments = new Map<string, Segment>();
  const splices = new Set<string>();
  for (const n of doc.nodes) {
    if (!nodes.has(n.id)) nodes.set(n.id, n);
    if (isSplice(n)) splices.add(n.id);
  }
  for (const s of doc.segments) if (!segments.has(s.id)) segments.set(s.id, s);
  return { nodes, segments, splices };
}

/**
 * Length of one branch in millimetres, or `null` when it is not readable.
 *
 * Zero is a length only on the branch of a splice. A splice sits in the bundle
 * and is drawn beside it to be seen, so no wire is cut for the bit that shows
 * it; anywhere else a branch of no length is a field nobody has filled in yet.
 */
export function branchLengthMm(doc: HarnessDoc, seg: Segment | undefined): number | null {
  return lengthOf(seg, (s) => doc.nodes.some((n) => (n.id === s.a || n.id === s.b) && isSplice(n)));
}

function lengthOf(seg: Segment | undefined, atSplice: (seg: Segment) => boolean): number | null {
  const mm = parseLengthMm(seg?.len);
  if (mm !== null || !seg || !ZERO_RE.test(seg.len.trim())) return mm;
  return atSplice(seg) ? 0 : null;
}

/** Sum of the branch lengths along a path, or `null` if any of them is unreadable. */
export function pathLengthMm(doc: HarnessDoc, path: readonly string[]): number | null {
  return sumLengths(indexDoc(doc), path);
}

function sumLengths({ segments, splices }: DocIndex, path: readonly string[]): number | null {
  const atSplice = (s: Segment): boolean => splices.has(s.a) || splices.has(s.b);
  let total = 0;
  for (const id of path) {
    const mm = lengthOf(segments.get(id), atSplice);
    if (mm === null) return null;
    total += mm;
  }
  return total;
}

/** A gap between successive branches, or before the end, can represent a step across a mated pair. */
function jumpsJoint(
  { nodes, segments }: DocIndex,
  from: string,
  path: readonly string[],
  to: string,
): boolean {
  let at = from;
  for (const id of path) {
    const seg = segments.get(id);
    if (!seg) return false;
    if (seg.a !== at && seg.b !== at) {
      const mate = nodes.get(at)?.mate;
      if (!mate || (seg.a !== mate && seg.b !== mate)) return false;
      return true;
    }
    at = seg.a === at ? seg.b : seg.a;
  }
  return at !== to;
}

/**
 * Whether the way from one connector to another steps across a mated pair. What
 * the tables call one wire is then two, one each side of the joint, and what is
 * true of one end says nothing of the other.
 */
export function crossesJoint(doc: HarnessDoc, from: string, to: string): boolean {
  if (!doc.nodes.some((n) => n.mate)) return false;
  const byName = namedNodes(doc);
  const [a, b] = [byName.get(from), byName.get(to)];
  const path = a && b && findPath(doc, a.id, b.id);
  return !!path && jumpsJoint(indexDoc(doc), a.id, path, b.id);
}

/** Missing endpoints are checked separately. Unattached nodes are normal while drafting pin-outs. */
export function routeWires(doc: HarnessDoc): RoutedWire[] {
  const byName = namedNodes(doc);
  // a connector with no branch may still be reached through the one it is mated with
  const graph = adjacency(doc);
  const attached = new Set<string>();
  for (const s of doc.segments) {
    attached.add(s.a);
    attached.add(s.b);
  }

  let index: DocIndex | undefined;
  /**
   * With two lengths typed for one wire neither is to be trusted, and it has none.
   * Nor has one through a joint: it is two wires, and what is typed is of one of them.
   */
  const measured = (route: Omit<RoutedWire, "lengthMm">): RoutedWire => {
    const { typedMm = CUT_FROM_BRANCHES ? route.branchMm : null } = route.wire;
    return { ...route, lengthMm: route.jointed ? null : typedMm };
  };
  return buildWireList(doc).map((wire) => {
    const a = byName.get(endpointConnector(wire.from));
    const b = byName.get(endpointConnector(wire.to));
    const path = a && b && graph.has(a.id) && graph.has(b.id) ? pathInGraph(graph, a.id, b.id) : null;
    if (!a || !b || !path) {
      const unreachable = !!a && !!b && attached.has(a.id) && attached.has(b.id);
      return measured({ wire, path: [], branchMm: null, unreachable, jointed: false });
    }
    index ??= indexDoc(doc);
    // The sum across a joint would give neither wire’s cut length.
    const jointed = jumpsJoint(index, a.id, path, b.id);
    return measured({
      wire,
      path,
      branchMm: jointed ? null : sumLengths(index, path),
      unreachable: false,
      jointed,
    });
  });
}

/** Number of wires carried by each branch. */
export function segmentLoad(routes: readonly RoutedWire[]): Map<string, number> {
  const load = new Map<string, number>();
  for (const route of routes) {
    for (const seg of route.path) load.set(seg, (load.get(seg) ?? 0) + 1);
  }
  return load;
}

/** Wire list rows carrying their cut length. */
export function wireRowsWithLength(doc: HarnessDoc, routes = routeWires(doc)): WireRow[] {
  return routes.map(({ wire, lengthMm }) => (lengthMm === null ? wire : { ...wire, lengthMm }));
}

/** Recover both sides of each joint when expanding a segment path into node IDs. */
export function pathNodes(doc: HarnessDoc, from: string, path: readonly string[]): string[] {
  const nodes = [from];
  let at = from;
  for (const id of path) {
    const seg = doc.segments.find((s) => s.id === id);
    if (!seg) break;
    if (seg.a !== at && seg.b !== at) {
      const mate = doc.nodes.find((n) => n.id === at)?.mate;
      if (!mate || (seg.a !== mate && seg.b !== mate)) break;
      at = mate;
      nodes.push(at);
    }
    at = seg.a === at ? seg.b : seg.a;
    nodes.push(at);
  }
  return nodes;
}
