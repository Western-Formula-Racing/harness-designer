/**
 * Two connectors plugged into each other, pin by pin.
 *
 * Cavity 3 of one half is cavity 3 of the other, one point, so the net on both
 * has to be the same. `syncNets` gives a pin with no net the one across from
 * it; what is left to tell is two different nets on one pin, a pin the other
 * half does not have, and halves that do not go into each other at all.
 */
import { connectorType } from "./connectortypes";
import {
  emptyDoc,
  facingVector,
  findNode,
  isSpliceNode,
  isTerminalNode,
  mateOf,
  segmentsOf,
  tableForNode,
} from "./doc";
import { branchDirection } from "./branchpath";
import { cavityTables, cell, tableColumns } from "./cavity";
import { pluggedInto } from "./modules";
import type { PinNeed } from "./modules";
import { netKey, rowNet } from "./netgraph";
import type { HarnessDoc, HNode, Point, Table } from "./types";
import { addLengthColumn } from "./wirelengths";

/** One half of a pair, as far as one pin goes. */
export interface MateSide {
  node: HNode;
  table: Table;
  /** its rows in the table; none when this half does not have the pin */
  rows: number[];
  nets: string[];
}

export interface MatePin {
  pin: string;
  sides: [MateSide, MateSide];
}

export interface MateCheck {
  nodes: [HNode, HNode];
  /** the pins that are not on the same net on both halves */
  wrong: MatePin[];
  /** the two connectors are of types that do not plug together */
  wrongType: boolean;
}

/** The pins of a table by name, with their rows and nets. */
function pinsOf(table: Table): Map<string, { rows: number[]; nets: string[] }> {
  const cols = tableColumns(table);
  const pins = new Map<string, { rows: number[]; nets: string[] }>();
  table.rows.forEach((row, i) => {
    const pin = cell(row, cols.cavity);
    if (!pin) return;
    const at = pins.get(pin) ?? { rows: [], nets: [] };
    at.rows.push(i);
    const net = rowNet(row, cols.net);
    if (net && !at.nets.some((n) => netKey(n) === netKey(net))) at.nets.push(net);
    pins.set(pin, at);
  });
  return pins;
}

const sameNets = (a: readonly string[], b: readonly string[]): boolean => {
  const keys = new Set(a.map(netKey));
  return a.length === b.length && b.every((net) => keys.has(netKey(net)));
};

function checkPair(doc: HarnessDoc, a: HNode, b: HNode): MateCheck {
  const [ta, tb] = [tableForNode(doc, a.id), tableForNode(doc, b.id)];
  const wrong: MatePin[] = [];
  if (ta && tb) {
    const [pa, pb] = [pinsOf(ta), pinsOf(tb)];
    for (const pin of new Set([...pa.keys(), ...pb.keys()])) {
      const x = pa.get(pin) ?? { rows: [], nets: [] };
      const y = pb.get(pin) ?? { rows: [], nets: [] };
      if (sameNets(x.nets, y.nets)) continue;
      wrong.push({
        pin,
        sides: [
          { node: a, table: ta, ...x },
          { node: b, table: tb, ...y },
        ],
      });
    }
  }
  const [ka, kb] = [connectorType(ta?.connector?.type), connectorType(tb?.connector?.type)];
  return { nodes: [a, b], wrong, wrongType: !!ka && !!kb && ka.mates !== kb.id };
}

/** Every mated pair, once each, checked. */
export function checkMates(doc: HarnessDoc): MateCheck[] {
  return doc.nodes.flatMap((node) => {
    const other = mateOf(doc, node.id);
    return other && node.id < other.id ? checkPair(doc, node, other) : [];
  });
}

/** The pair a connector is half of, checked. */
export function checkMateOf(doc: HarnessDoc, nodeId: string): MateCheck | undefined {
  const node = findNode(doc, nodeId);
  const other = mateOf(doc, nodeId);
  return node && other ? checkPair(doc, node, other) : undefined;
}

export const mateHasProblem = (check: MateCheck): boolean => check.wrongType || check.wrong.length > 0;

/** By table, the rows that are not on the net of the other half, with which that is. */
export function mateNeeds(checks: readonly MateCheck[]): Map<string, Map<number, PinNeed>> {
  const out = new Map<string, Map<number, PinNeed>>();
  for (const { wrong } of checks) {
    for (const { sides } of wrong) {
      sides.forEach((side, i) => {
        const other = sides[1 - i]!;
        const rows = out.get(side.table.id) ?? new Map<number, PinNeed>();
        for (const row of side.rows)
          rows.set(row, { net: other.nets.join(" + "), mate: other.node.name, absent: !other.rows.length });
        if (rows.size) out.set(side.table.id, rows);
      });
    }
  }
  return out;
}

/** Whether a node is a connector another can be plugged into: the end of a bundle, and not in a module. */
export function canMate(doc: HarnessDoc, nodeId: string): boolean {
  const node = findNode(doc, nodeId);
  return (
    node?.kind === "connector" &&
    !isSpliceNode(node) &&
    isTerminalNode(doc, nodeId) &&
    !pluggedInto(doc, nodeId)
  );
}

/** The connectors one could be mated with, those of the type that goes into it first. */
export function mateChoices(
  doc: HarnessDoc,
  nodeId: string,
): { node: HNode; fits: boolean; taken?: string }[] {
  const typeOf = (id: string): string => tableForNode(doc, id)?.connector?.type ?? "";
  const wanted = connectorType(typeOf(nodeId))?.mates;
  return doc.nodes
    .filter((n) => n.id !== nodeId && n.name.trim() && canMate(doc, n.id))
    .map((node) => {
      const taken = mateOf(doc, node.id)?.name;
      return {
        node,
        fits: !!wanted && typeOf(node.id) === wanted,
        ...(taken === undefined ? {} : { taken }),
      };
    })
    .sort((a, b) => Number(b.fits) - Number(a.fits));
}

/* ============================ a new other half ============================ */

/** The way the front of a connector points: away from its cable. */
export function noseOf(doc: HarnessDoc, node: HNode): Point {
  if (node.facing) return facingVector(node.facing);
  const seg = segmentsOf(doc, node.id)[0];
  const cable = seg ? branchDirection(doc, seg, node.id) : null;
  return cable ? { x: -cable.x, y: -cable.y } : { x: -1, y: 0 };
}

const FACINGS = ["right", "left", "up", "down"] as const;

/** Which of the four ways a connector can be pointed is nearest to a direction. */
export function facingTowards(way: Point): NonNullable<HNode["facing"]> {
  const along = (f: (typeof FACINGS)[number]): number => {
    const v = facingVector(f);
    return v.x * way.x + v.y * way.y;
  };
  return FACINGS.reduce((best, f) => (along(f) > along(best) + 1e-9 ? f : best));
}

/** A name for the other half of a connector: `BSPD_MATE`, numbered when it is taken. */
export function mateName(doc: HarnessDoc, name: string): string {
  const taken = new Set(
    [...doc.nodes.map((n) => n.name), ...cavityTables(doc).map((ct) => ct.owner)].map((n) =>
      n.trim().toLowerCase(),
    ),
  );
  const base = `${name.trim() || "C"}_MATE`;
  let out = base;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = base + i;
  return out;
}

/**
 * The pins of a table as the other half has them: the same cavities on the same
 * nets, and what goes with the net. Where a wire goes, its length, its cable, its
 * contact and the notes belong to the wire on this side, and stay on it.
 *
 * The headings are those of `from`, but a new table has somewhere to type its
 * lengths even when `from` was made before there was a column for them.
 */
export function copyPins(from: Table, to: Table): number {
  const cols = tableColumns(from);
  const kept = [cols.cavity, cols.net, cols.color, cols.section, cols.func];
  const seen = new Set<string>();
  const width = Math.max(from.head?.length ?? 0, ...from.rows.map((r) => r.length));
  const lengthHeading = cell(to.head, tableColumns(to).length);
  to.head = [...(from.head ?? [])];
  to.rows = [];
  for (const row of from.rows) {
    const pin = cell(row, cols.cavity);
    // a cavity with two wires in it is one cavity
    if (!pin || seen.has(pin)) continue;
    seen.add(pin);
    to.rows.push(Array.from({ length: width }, (_, c) => (kept.includes(c) ? (row[c] ?? "") : "")));
  }
  if (lengthHeading) addLengthColumn({ ...emptyDoc(), tables: [to] }, () => lengthHeading);
  to.connector = { type: connectorType(from.connector?.type)?.mates ?? "" };
  return to.rows.length;
}
