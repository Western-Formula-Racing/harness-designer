/* ============================ Normalization ============================ */

import { DOC_VERSION } from "./types";
import type { DocMeta, HarnessDoc, HNode, Inline, Point, Segment, Table } from "./types";
import { ownerName } from "./cavity";
import { CATALOG_KINDS, catalogWidth } from "./catalog";
import { normalizeDefaults } from "./defaults";
import { normalizeExemptColors } from "./exempt";
import { normalizeCables } from "./cables";
import { normalizeCollapsed } from "./collapse";
import { normalizeConnector } from "./connectortypes";
import { FACINGS, emptyDoc, nodeForTable } from "./doc";
import { normalizeModules } from "./modules";
import { normalizeNets } from "./nets";
import { syncDerived } from "./settle";
import { normalizeScale } from "./scale";
import { seedIds } from "./ids";
import { T_MAX, T_MIN, clamp } from "./geometry";

const str = (v: unknown, fallback = ""): string =>
  typeof v === "string" ? v : v == null ? fallback : String(v);

const num = (v: unknown, fallback = 0): number => {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : fallback;
};

/**
 * Turns any incoming object into a usable document: fills in missing fields,
 * drops invalid elements and restores the invariants. This is the barrier that
 * protects rendering: no other part of the program has to defend itself
 * against dangling references.
 *
 * It also accepts documents written before the format carried a version
 * field, and files edited by hand.
 */
export function normalizeDoc(input: unknown): HarnessDoc {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Partial<HarnessDoc>;
  const doc = emptyDoc();
  // a file that does not mention it was drawn before this existed, and squaring
  // it off on open would rearrange a drawing nobody asked to rearrange
  doc.square = raw.square === true;
  // the same for its lengths, which `Store.load` then looks for in Notes
  doc.lengthsMoved = raw.lengthsMoved === true;
  if (raw.wireUnit === "mm2" || raw.wireUnit === "awg") doc.wireUnit = raw.wireUnit;
  const defaults = normalizeDefaults(raw.defaults);
  if (defaults) doc.defaults = defaults;
  const exemptColors = normalizeExemptColors(raw.exemptColors);
  if (exemptColors) doc.exemptColors = exemptColors;
  const nets = normalizeNets(raw.nets);
  if (nets) doc.nets = nets;
  const cables = normalizeCables(raw.cables);
  if (cables) doc.cables = cables;
  const scale = normalizeScale(raw.scale);
  if (scale) doc.scale = scale;

  const meta = (typeof raw.meta === "object" && raw.meta !== null ? raw.meta : {}) as Partial<DocMeta>;
  doc.meta = {
    title: str(meta.title),
    description: str(meta.description),
    partNumber: str(meta.partNumber),
    revision: str(meta.revision, "A"),
    company: str(meta.company),
    drawnBy: str(meta.drawnBy),
    date: str(meta.date, new Date().toLocaleDateString()),
  };

  // --- nodes: unique ids, finite coordinates
  const seenNodeIds = new Set<string>();
  for (const n of asArray(raw.nodes)) {
    const src = n as Partial<HNode>;
    const id = str(src.id);
    if (!id || seenNodeIds.has(id)) continue;
    seenNodeIds.add(id);
    const node: HNode = {
      id,
      x: num(src.x),
      y: num(src.y),
      kind: src.kind === "connector" ? "connector" : "junction",
      name: str(src.name),
      style: str(src.style, "plug") || "plug",
      refs: str(src.refs),
    };
    const mate = str(src.mate);
    if (mate && mate !== id) node.mate = mate;
    if ((FACINGS as readonly string[]).includes(str(src.facing))) node.facing = src.facing;
    doc.nodes.push(node);
  }
  normalizeMates(doc);

  // --- segments: both ends must exist, no self-loops, no duplicate pairs
  const seenSegIds = new Set<string>();
  const seenPairs = new Set<string>();
  for (const s of asArray(raw.segments)) {
    const src = s as Partial<Segment>;
    const id = str(src.id);
    const a = str(src.a);
    const b = str(src.b);
    if (!id || seenSegIds.has(id)) continue;
    if (!seenNodeIds.has(a) || !seenNodeIds.has(b) || a === b) continue;
    // NUL separator written as an escape: a raw byte in the source would make
    // the file binary to Git and to text search, and the diff would be lost.
    // No id can contain it, so the pair key stays unambiguous.
    const pair = [a, b].sort().join("\u0000");
    if (seenPairs.has(pair)) continue;
    seenSegIds.add(id);
    seenPairs.add(pair);
    const segment: Segment = { id, a, b, len: str(src.len), refs: str(src.refs) };
    // a bend that is not a pair of finite numbers is not a bend
    const bends = asArray(src.points)
      .filter((p): p is Point => typeof p === "object" && p !== null)
      .map((p) => ({ x: num((p as Partial<Point>).x), y: num((p as Partial<Point>).y) }));
    if (bends.length) segment.points = bends;
    if (src.flip === true) segment.flip = true;
    doc.segments.push(segment);
  }

  // --- inline labels: must sit on a segment that exists
  const seenInlineIds = new Set<string>();
  for (const i of asArray(raw.inlines)) {
    const src = i as Partial<Inline>;
    const id = str(src.id);
    const seg = str(src.seg);
    if (!id || seenInlineIds.has(id) || !seenSegIds.has(seg)) continue;
    seenInlineIds.add(id);
    doc.inlines.push({
      id,
      seg,
      t: clamp(num(src.t, 0.5), T_MIN, T_MAX),
      text: str(src.text),
      color: str(src.color, "#e8942a") || "#e8942a",
    });
  }

  // --- tables: rectangular rows, a single title block, node links verified
  const seenTableIds = new Set<string>();
  let titleBlockSeen = false;
  const catalogsSeen = new Set<Table["kind"]>();
  for (const t of asArray(raw.tables)) {
    const src = t as Partial<Table>;
    const id = str(src.id);
    if (!id || seenTableIds.has(id)) continue;
    const kind: Table["kind"] =
      src.kind === "title"
        ? "title"
        : (CATALOG_KINDS as readonly unknown[]).includes(src.kind)
          ? (src.kind as Table["kind"])
          : "table";
    if (kind === "title") {
      if (titleBlockSeen) continue; // there is only ever one title block
      titleBlockSeen = true;
    }
    if (kind === "housings" || kind === "terminations") {
      if (catalogsSeen.has(kind)) continue; // nor is there more than one of each catalogue
      catalogsSeen.add(kind);
    }
    seenTableIds.add(id);
    const head = asArray(src.head).map((h) => str(h));
    const rows = asArray(src.rows).map((r) => asArray(r).map((c) => str(c)));
    const width = Math.max(
      head.length,
      ...rows.map((r) => r.length),
      kind === "housings" || kind === "terminations" ? catalogWidth(kind) : 0,
    );
    for (const r of rows) while (r.length < width) r.push("");
    const table: Table = { id, x: num(src.x), y: num(src.y), kind, rows };
    if (src.title !== undefined) table.title = str(src.title);
    if (head.length) table.head = head;
    const node = str(src.node);
    if (node && seenNodeIds.has(node)) table.node = node;
    if (src.autoLink === false) table.autoLink = false;
    if (kind === "table" && str(src.housing).trim()) table.housing = str(src.housing).trim();
    if (kind === "table" && str(src.spliced).trim()) table.spliced = str(src.spliced).trim();
    const symbols =
      kind === "housings" || kind === "terminations" ? normalizeSymbols(src.symbols) : undefined;
    if (symbols) table.symbols = symbols;
    const connector = kind === "table" ? normalizeConnector(src.connector) : undefined;
    if (connector) table.connector = connector;
    const collapsed = kind === "table" ? normalizeCollapsed(src.collapsed) : undefined;
    if (collapsed) table.collapsed = collapsed;
    doc.tables.push(table);
  }

  // --- schematic layout: positions keyed by a connector the drawing still has
  const layout = normalizeLayout(doc, raw.schematic);
  if (layout) doc.schematic = layout;

  // --- modules: `syncDerived` lets go of what cannot be plugged into them
  const modules = normalizeModules(raw.modules);
  if (modules) doc.modules = modules;

  doc.version = DOC_VERSION;
  normalizeConnectors(doc);
  syncDerived(doc);
  seedIds(doc.nodes.length + doc.segments.length + doc.inlines.length + doc.tables.length);
  return doc;
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** The symbol of each catalogue entry, with anything that is not a name and a symbol id left out. */
function normalizeSymbols(raw: unknown): Record<string, string> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [name, symbol] of Object.entries(raw)) {
    if (name.trim() && typeof symbol === "string" && symbol.trim()) out[name] = symbol.trim();
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Hand-placed schematic boxes, cleaned up.
 *
 * A position is kept only for a name the drawing still knows, so deleting a
 * connector takes its box position with it instead of leaving a key that
 * nothing will ever look at again. Anything whose coordinates are not two
 * finite numbers is not a position.
 */
function normalizeLayout(doc: HarnessDoc, raw: unknown): Record<string, Point> | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const known = new Set<string>();
  for (const n of doc.nodes) if (n.name.trim()) known.add(n.name.trim());
  for (const t of doc.tables) {
    const owner = ownerName(doc, t);
    if (owner) known.add(owner);
  }

  const out: Record<string, Point> = {};
  let any = false;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(name) || typeof value !== "object" || value === null) continue;
    const p = value as Partial<Point>;
    if (!Number.isFinite(num(p.x, NaN)) || !Number.isFinite(num(p.y, NaN))) continue;
    out[name] = { x: num(p.x), y: num(p.y) };
    any = true;
  }
  return any ? out : undefined;
}

/**
 * Invariant: mating is mutual and exclusive.
 *
 * A connector mates with one other connector, which names it back. A link to a
 * node that is gone, to itself, or to one that has since paired off with a
 * third is dropped rather than half-kept, because a joint that only one side
 * knows about would route wires through a hole the other end cannot see.
 */
export function normalizeMates(doc: HarnessDoc): void {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const degree = new Map<string, number>();
  for (const s of doc.segments) {
    degree.set(s.a, (degree.get(s.a) ?? 0) + 1);
    degree.set(s.b, (degree.get(s.b) ?? 0) + 1);
  }
  // a joint is between two ends, so a node the bundle runs through cannot be
  // half of one however it came to have the link
  const terminal = (n: HNode): boolean => (degree.get(n.id) ?? 0) <= 1;
  for (const n of doc.nodes) {
    if (!n.mate) continue;
    const other = byId.get(n.mate);
    if (!other || other.id === n.id || other.mate !== n.id) delete n.mate;
    else if (!terminal(n) || !terminal(other)) delete n.mate;
  }
  // one side may have survived the pass that dropped the other
  for (const n of doc.nodes) {
    if (n.mate && byId.get(n.mate)?.mate !== n.id) delete n.mate;
  }
}

/**
 * Invariant: a termination only ever lives at the end of a branch. A node the
 * bundle passes through goes back to being a junction.
 */
export function normalizeConnectors(doc: HarnessDoc): void {
  const degree = new Map<string, number>();
  for (const s of doc.segments) {
    degree.set(s.a, (degree.get(s.a) ?? 0) + 1);
    degree.set(s.b, (degree.get(s.b) ?? 0) + 1);
  }
  for (const n of doc.nodes) {
    if (n.kind === "connector" && (degree.get(n.id) ?? 0) > 1) n.kind = "junction";
  }
  // a table that a connector answers to again is no longer one a splice left behind
  for (const table of doc.tables) {
    if (table.spliced && nodeForTable(doc, table)) delete table.spliced;
  }
}
