import { DOC_VERSION } from "./types";
import type { DocMeta, HarnessDoc, HNode, Inline, Point, Segment, Table } from "./types";

/* ============================ Construction ============================ */

export function emptyMeta(): DocMeta {
  return {
    title: "",
    description: "",
    partNumber: "",
    revision: "A",
    company: "",
    drawnBy: "",
    date: new Date().toLocaleDateString(),
  };
}

export function emptyDoc(): HarnessDoc {
  // a fresh drawing is square, because that is how these are drawn; one already
  // laid out on the diagonal says so in its own file and is left alone
  return {
    version: DOC_VERSION,
    meta: emptyMeta(),
    nodes: [],
    segments: [],
    inlines: [],
    tables: [],
    square: true,
    lengthsMoved: true,
  };
}

export const cloneDoc = (d: HarnessDoc): HarnessDoc => JSON.parse(JSON.stringify(d)) as HarnessDoc;

/** The four ways a connector can be told to point. */
export const FACINGS = ["right", "left", "up", "down"] as const;

export type Facing = (typeof FACINGS)[number];

/** Unit vector of a facing, in sheet coordinates. */
export function facingVector(facing: Facing): Point {
  if (facing === "right") return { x: 1, y: 0 };
  if (facing === "left") return { x: -1, y: 0 };
  return facing === "down" ? { x: 0, y: 1 } : { x: 0, y: -1 };
}

/* ============================ Queries ============================ */

export const findNode = (doc: HarnessDoc, id: string): HNode | undefined =>
  doc.nodes.find((n) => n.id === id);

export const findSegment = (doc: HarnessDoc, id: string): Segment | undefined =>
  doc.segments.find((s) => s.id === id);

export const findInline = (doc: HarnessDoc, id: string): Inline | undefined =>
  doc.inlines.find((i) => i.id === id);

export const findTable = (doc: HarnessDoc, id: string): Table | undefined =>
  doc.tables.find((t) => t.id === id);

/** Both ends of a segment; `null` if the document is not normalized. */
export function segmentEnds(doc: HarnessDoc, s: Segment): [HNode, HNode] | null {
  const a = findNode(doc, s.a);
  const b = findNode(doc, s.b);
  return a && b ? [a, b] : null;
}

export const segmentsOf = (doc: HarnessDoc, nodeId: string): Segment[] =>
  doc.segments.filter((s) => s.a === nodeId || s.b === nodeId);

export const nodeDegree = (doc: HarnessDoc, nodeId: string): number => segmentsOf(doc, nodeId).length;
export const isTerminalNode = (doc: HarnessDoc, nodeId: string): boolean => nodeDegree(doc, nodeId) <= 1;

/** Next free name with a given prefix (C1, C2, …). */
export function nextName(doc: HarnessDoc, prefix: string): string {
  const taken = new Set(doc.nodes.map((n) => n.name));
  let i = 1;
  while (taken.has(prefix + i)) i++;
  return prefix + i;
}

/** Style of a CAN splice: the joints of H and L as one part, with a cavity table of its own. */
export const CAN_SPLICE = "cansplice";

/** Style of the same on any other wire, which has one joint. */
export const WIRE_SPLICE = "wiresplice";

export const isCanSplice = (node: HNode | undefined): boolean => node?.style === CAN_SPLICE;

/**
 * Whether a node is a splice put into a line, a CAN bus or any other wire, with a
 * table for what is crimped into it. A plain splice has none.
 */
export const isLineSplice = (node: HNode | undefined): boolean =>
  isCanSplice(node) || node?.style === WIRE_SPLICE;

/** The joints of a splice put into a line, which are the cavities of its table. */
export const jointsOf = (splice: HNode | undefined): readonly string[] =>
  isCanSplice(splice) ? ["H", "L"] : ["1"];

/** Whether a node is wires joined in the bundle, of any kind, and not something that plugs in. */
export const isSpliceNode = (node: HNode): boolean => node.style === "splice" || isLineSplice(node);

/* ============================ Table ↔ connector link ============================ */

export const titleMatchesName = (title: string | undefined, name: string): boolean =>
  !!title && !!name && (title === name || title.startsWith(name + " "));

/** A connector's cavity table: explicit link, falling back to the title when there is none. */
export function tableForNode(doc: HarnessDoc, nodeId: string): Table | undefined {
  const n = findNode(doc, nodeId);
  if (!n) return undefined;
  return (
    doc.tables.find((t) => t.node === nodeId) ??
    (n.name ? doc.tables.find((t) => t.kind === "table" && titleMatchesName(t.title, n.name)) : undefined)
  );
}

export function nodeForTable(doc: HarnessDoc, t: Table): HNode | undefined {
  if (t.node) {
    const n = findNode(doc, t.node);
    if (n) return n;
  }
  if (!t.title) return undefined;
  return doc.nodes.find((n) => n.kind === "connector" && titleMatchesName(t.title, n.name));
}

/** The table that `[2]` on a connector or a branch is explained in. The first column has the numbers. */
export const notesTable = (doc: HarnessDoc): Table | undefined =>
  doc.tables.find((table) => table.kind === "table" && /^(note|notes)\b/i.test(table.title ?? ""));

/** The numbers of the notes that a reference is to. */
export const notesIn = (refs: string): string[] => refs.match(/\d+/g) ?? [];

export type TitleProblem = "taken" | "unlinked";

/**
 * Why a table cannot be given this title, or null when it can.
 *
 * Two tables with one name cannot be told apart, in the schematic or in the
 * check, and a connector's table that stops starting with the connector's name
 * is no longer visibly its table. Both are refused before the title is written
 * rather than reported afterwards.
 */
export function titleProblem(doc: HarnessDoc, table: Table, title: string): TitleProblem | null {
  const text = title.trim();
  if (text && doc.tables.some((o) => o.id !== table.id && o.kind === "table" && same(o.title, text))) {
    return "taken";
  }
  const node = nodeForTable(doc, table);
  if (node?.name.trim() && !titleMatchesName(text, node.name.trim())) return "unlinked";
  return null;
}

const same = (a: string | undefined, b: string): boolean =>
  (a ?? "").trim().toLowerCase() === b.toLowerCase();

/** The connector on the other side of a joint, if this one is half of one. */
export function mateOf(doc: HarnessDoc, nodeId: string): HNode | undefined {
  const mate = findNode(doc, nodeId)?.mate;
  return mate ? findNode(doc, mate) : undefined;
}

/** Breaks a joint, from either side. */
export function unmateConnector(doc: HarnessDoc, nodeId: string): boolean {
  const node = findNode(doc, nodeId);
  if (!node?.mate) return false;
  const other = findNode(doc, node.mate);
  delete node.mate;
  if (other?.mate === nodeId) delete other.mate;
  return true;
}
