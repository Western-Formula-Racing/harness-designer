/**
 * Reading a CAN bus: the H and L wires that run together, and the trunk they
 * make from one end to the other through every splice on the way.
 *
 * Nothing is kept for this. A trunk is the wires from one CAN splice to the
 * next, so the distances are the lengths of those wires added up, and a stub is
 * the length of the wires from a splice to its node.
 */
import { cavityTables, cell, destLabel, isFreeRow, type CavityTable } from "./cavity";
import { collapseTable } from "./collapse";
import { findNode, isCanSplice, tableForNode } from "./doc";
import { endpointConnector, routeWires } from "./routing";
import type { HarnessDoc, HNode, WireRow } from "./types";
import { wireKey } from "./wirekey";

export type CanConductor = "H" | "L";
export const CONDUCTORS: readonly CanConductor[] = ["H", "L"];
/** An end of the pair, or a cavity of a CAN splice. */
export type CanPair = Record<CanConductor, string>;

const CAN_WORD = /\bcan ?(\d*) ?(high|low|h|l)\b/;

/**
 * Which wire of a CAN bus a name is of, and what is left of the name without
 * saying which: `CAN1_H` and `CAN1_L` leave the same, and so are a pair.
 */
export function canLine(name: string): { conductor: CanConductor; bus: string } | null {
  const text = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const m = CAN_WORD.exec(text);
  if (!m) return null;
  return { conductor: m[2]!.startsWith("h") ? "H" : "L", bus: text.replace(CAN_WORD, `can${m[1] ?? ""}`) };
}

/** The H and L wires of a bus that run together, each from the same end to the same end, as the tables write them. */
export interface CanTrunk {
  wires: Record<CanConductor, readonly [string, string]>;
}

/** Every CAN pair a branch carries, or the whole drawing. A wire with no partner beside it is not a bus that can be spliced. */
export function canTrunks(doc: HarnessDoc, segmentId?: string): CanTrunk[] {
  const plain = new Set(doc.nodes.filter((n) => n.style === "splice").map((n) => n.name.trim()));
  // H and L may each end at a splice of its own: `BUS_CAN_H_SPL` and `BUS_CAN_L_SPL` are one place
  const placeOf = (endpoint: string): string => {
    const name = endpointConnector(endpoint);
    return (plain.has(name) && canLine(name)?.bus) || name;
  };

  const waiting = new Map<string, { conductor: CanConductor; ends: readonly [string, string] }[]>();
  const out: CanTrunk[] = [];
  for (const { wire, path, jointed } of routeWires(doc)) {
    if (jointed || !path.length || (segmentId !== undefined && !path.includes(segmentId))) continue;
    const line = lineOf(wire);
    if (!line) continue;
    const flipped = placeOf(wire.from) > placeOf(wire.to);
    const ends = flipped ? ([wire.to, wire.from] as const) : ([wire.from, wire.to] as const);
    const key = [line.bus, ...ends.map(placeOf)].join("\u0000");
    const found = waiting.get(key) ?? [];
    waiting.set(key, found);
    const at = found.findIndex((w) => w.conductor !== line.conductor);
    if (at < 0) {
      found.push({ conductor: line.conductor, ends });
      continue;
    }
    const other = found.splice(at, 1)[0]!;
    out.push({ wires: line.conductor === "H" ? { H: ends, L: other.ends } : { H: other.ends, L: ends } });
  }
  return out;
}

const lineOf = (wire: WireRow): ReturnType<typeof canLine> => canLine(wire.net ?? "") ?? canLine(wire.func);

/** The pins of a connector that are named as a CAN pair, by their net or what they do. */
export function canPins(doc: HarnessDoc, connector: string): Partial<CanPair> {
  const out: Partial<CanPair> = {};
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  for (const row of ct?.table.rows ?? []) {
    const line = canLine(cell(row, ct!.cols.net)) ?? canLine(cell(row, ct!.cols.func));
    const cavity = cell(row, ct!.cols.cavity);
    if (line && cavity && isFreeRow(row, ct!.cols)) out[line.conductor] ??= cavity;
  }
  return out;
}

/** What is joined to the bus at a splice. */
export interface CanNode {
  /** a connector of the drawing, or the name of one to make */
  connector: string;
  pins: CanPair;
  /** how long the wires from the splice to it are */
  stub: string;
}

/** One splice on the trunk, there already or to be made. */
export interface CanPoint {
  /** id and name of the splice, when it is there */
  splice?: string;
  name?: string;
  /** how far it is from the start of the trunk; empty when nobody has measured it */
  at: string;
  /** what is joined there: nothing yet, or one node as a rule */
  nodes: CanNode[];
  /** how long its stub is to be, while it goes nowhere yet */
  stub?: string;
  /** for one to be made: the place on the drawing it was asked for at, which counts while its distance is not known */
  spot?: { segment: string; share: number };
}

/** A trunk from one end to the other, through every splice on the way. `wires` is its first leg. */
export interface CanBus extends CanTrunk {
  /** what is at the two ends, and their pins as the tables write them */
  ends: readonly [string, string];
  pins: readonly [CanPair, CanPair];
  points: CanPoint[];
  /** from one end to the other, when it is known */
  total: string;
}

/** Millimetres as the tables have them. */
export const mmText = (mm: number): string => String(Number(mm.toFixed(1)));

/** The wires of one conductor of a splice: the first two are the trunk and the rest go to its nodes. */
const wiresOf = (ct: CavityTable, conductor: CanConductor): string[] =>
  ct.table.rows
    .filter((row) => cell(row, ct.cols.cavity) === conductor && !isFreeRow(row, ct.cols))
    .map((row) => destLabel(row, ct.cols));

/** Reads the buses of one drawing, whose wires are gone through once. */
function busReader(doc: HarnessDoc) {
  const tables = new Map(cavityTables(doc).map((ct) => [ct.owner, ct]));
  const splices = new Map(doc.nodes.filter(isCanSplice).map((n) => [n.name.trim(), n]));
  const measured = new Map(routeWires(doc).map((r) => [wireKey(r.wire.from, r.wire.to), r.lengthMm]));
  const starts = new Set((doc.nets ?? []).map((net) => net.from));
  const rank = new Map(doc.nodes.map((n, i) => [n.name.trim(), i]));
  // a splice drawn at a junction leaves no branch between it and the next, which is not a length
  const length = (from: CanPair, to: CanPair): number | null => {
    const [h, l] = CONDUCTORS.map((c) => measured.get(wireKey(from[c], to[c])));
    return h && h === l ? h : null;
  };

  /** Follows a trunk both ways from any of its legs to where it ends. */
  const read = ({ wires }: CanTrunk): CanBus | null => {
    const seen = new Set<string>();
    /** The splices from an end of the leg outwards, and what is after the last of them. */
    const walk = (from: CanPair, start: CanPair): { through: HNode[]; end: CanPair } => {
      const through: HNode[] = [];
      let [behind, end] = [from, start];
      for (;;) {
        const name = endpointConnector(end.H);
        const splice = splices.get(name);
        const ct = tables.get(name);
        if (!splice || !ct || seen.has(name) || endpointConnector(end.L) !== name) break;
        const next = {} as CanPair;
        for (const c of CONDUCTORS) {
          const legs = wiresOf(ct, c).slice(0, 2);
          const came = legs.indexOf(behind[c]);
          // reached by the wire to one of its nodes, it is where that stub starts and no trunk goes on
          const on = came < 0 ? undefined : legs[1 - came];
          if (on) next[c] = on;
        }
        if (!next.H || !next.L) break;
        seen.add(name);
        through.push(splice);
        behind = pairOf(name);
        end = next;
      }
      return { through, end };
    };
    const [a, b] = [0, 1].map((i) => ({ H: wires.H[i]!, L: wires.L[i]! })) as [CanPair, CanPair];
    const back = walk(b, a);
    const on = walk(a, b);
    const names = [...back.through.reverse(), ...on.through];

    let [here, sum]: [CanPair, number | null] = [back.end, 0];
    const advance = (to: CanPair): string => {
      const leg = length(here, to);
      sum = sum === null || leg === null ? null : sum + leg;
      here = to;
      return sum === null ? "" : mmText(sum);
    };
    const points = names.map((splice): CanPoint => {
      const name = splice.name.trim();
      const own = pairOf(name);
      const ct = tables.get(name)!;
      const low = wiresOf(ct, "L").slice(2);
      const nodes = wiresOf(ct, "H")
        .slice(2)
        .flatMap((high): CanNode[] => {
          const connector = endpointConnector(high);
          const at = low.findIndex((end) => endpointConnector(end) === connector);
          if (at < 0) return [];
          const [other] = low.splice(at, 1) as [string];
          const stub = length(own, { H: high, L: other });
          const pin = (end: string): string => end.slice(connector.length + 1);
          return [
            { connector, pins: { H: pin(high), L: pin(other) }, stub: stub === null ? "" : mmText(stub) },
          ];
        });
      const at = advance(own);
      const waiting = !nodes.length && splice.stub ? { stub: splice.stub } : {};
      return { splice: splice.id, name, at, nodes, ...waiting };
    });
    const total = advance(on.end);
    const first = points[0]?.name === undefined ? on.end : pairOf(points[0].name);
    return {
      wires: { H: [back.end.H, first.H], L: [back.end.L, first.L] },
      ends: [endpointConnector(back.end.H), endpointConnector(on.end.H)],
      pins: [back.end, on.end],
      points,
      total,
    };
  };

  /**
   * The bus the way round it is measured: from the connector its net starts at,
   * when the net says one, and otherwise from the end that was drawn first.
   */
  const fromSource = (trunk: CanTrunk): CanBus | null => {
    const bus = read(trunk);
    if (!bus) return null;
    const [near, far] = bus.pins.map((pins) => starts.has(pins.H));
    const [first, last] = bus.ends.map((name) => rank.get(name) ?? Infinity) as [number, number];
    return (near === far ? last < first : far) ? read(turned(bus)) : bus;
  };

  /** The bus a CAN splice is on, from its first wire. */
  const through = (name: string): CanBus | null => {
    const ct = splices.has(name) ? tables.get(name) : undefined;
    const [high, low] = ct ? CONDUCTORS.map((c) => wiresOf(ct, c)[0]) : [];
    return high && low ? fromSource({ wires: { H: [`${name}.H`, high], L: [`${name}.L`, low] } }) : null;
  };
  return { read, fromSource, through, splices };
}

export const pairOf = (splice: string): CanPair => ({ H: `${splice}.H`, L: `${splice}.L` });

/** The same trunk seen from its other end. */
const turned = (bus: CanBus): CanTrunk => {
  const last = bus.points.at(-1)?.name;
  const [start, end] = [bus.pins[1], last === undefined ? bus.pins[0] : pairOf(last)];
  return { wires: { H: [start.H, end.H], L: [start.L, end.L] } };
};

/** A bus as the leg given runs, through every splice on the way. */
export const readCanBus = (doc: HarnessDoc, trunk: CanTrunk): CanBus | null => busReader(doc).read(trunk);

/** The bus measured from its other end. */
export const turnBus = (doc: HarnessDoc, bus: CanBus): CanBus | null => readCanBus(doc, turned(bus));

/** The bus a CAN splice is on. */
export const busOfSplice = (doc: HarnessDoc, spliceId: string): CanBus | null =>
  busReader(doc).through(findNode(doc, spliceId)?.name.trim() ?? "");

/**
 * The buses of the drawing, or of a branch, each once and the one with the most
 * splices first. The wires of a stub count for the bus they come from.
 */
export function canBuses(doc: HarnessDoc, segmentId?: string): CanBus[] {
  const reader = busReader(doc);
  const out = new Map<string, CanBus>();
  for (const trunk of canTrunks(doc, segmentId)) {
    const splice = trunk.wires.H.map(endpointConnector).find((name) => reader.splices.has(name));
    const bus = splice === undefined ? reader.fromSource(trunk) : reader.through(splice);
    if (bus) out.set(`${bus.pins[0].H} ${bus.pins[1].H}`, bus);
  }
  return [...out.values()].sort((a, b) => b.points.length - a.points.length);
}

/** What the tag of a splice says: how far along it is, what it goes to and how long the stub is. */
function tagOf({ at, nodes, name, stub = "" }: CanPoint): string {
  const to = (nodes.length ? nodes : [{ connector: NOWHERE, stub }]).map(
    (node) => node.connector + (node.stub && ` ${node.stub} mm`),
  );
  return [at ? `${at} mm` : nodes.length ? "" : name, `→ ${to.join(" + ")}`].filter(Boolean).join(" ");
}

/** What a tag has for the connector of a splice that goes to none yet. */
const NOWHERE = "?";
export const isWaiting = (tag: string): boolean => tag.includes(`→ ${NOWHERE}`);

/**
 * The table of a CAN splice is where its wires are kept and nothing anybody has
 * to read: it stays folded, and its tag says in words what is there.
 */
export function syncCanSplices(doc: HarnessDoc): void {
  for (const table of doc.tables) delete table.tag;
  if (!doc.nodes.some(isCanSplice)) return;
  const reader = busReader(doc);
  const said = new Map<string, string>();
  for (const [name, splice] of reader.splices) {
    if (!said.has(name))
      for (const point of reader.through(name)?.points ?? []) said.set(point.name!, tagOf(point));
    const table = tableForNode(doc, splice.id);
    if (!table) continue;
    collapseTable(doc, table);
    table.tag = said.get(name) ?? name;
  }
}
