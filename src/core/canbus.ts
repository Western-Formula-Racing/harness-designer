/**
 * Reading a line that can be spliced: the H and L wires of a CAN bus, which run
 * together, or any other wire by itself, and the trunk they make from one end to
 * the other through every splice on the way.
 *
 * Nothing is kept for this. A trunk is the wires from one CAN splice to the
 * next, so the distances are the lengths of those wires added up, and a stub is
 * the length of the wires from a splice to its node.
 */
import { cavityTables, cell, destLabel, isFreeRow, type CavityTable } from "./cavity";
import { collapseTable } from "./collapse";
import { findNode, isLineSplice, LINE_SPLICE, tableForNode } from "./doc";
import { netKey, rowNet } from "./netgraph";
import { endpointConnector, routeWires } from "./routing";
import type { HarnessDoc, HNode, WireRow } from "./types";
import { wireKey } from "./wirekey";

export type CanConductor = "H" | "L";
const PAIR: readonly CanConductor[] = ["H", "L"];
/** What the joint of a splice on a single wire is called in its table. */
export const JOINT = "1";
/** An end of a line, or the joints of a splice: one for each of its wires, H and L or just the one. */
export type CanPair = Readonly<Record<string, string>>;

/** The wires of a line: H and L of a bus, or one. */
export const conductorsOf = (pair: CanPair): string[] => Object.keys(pair);
/** The first of them, which tells one line from another. */
export const leadOf = (pair: CanPair): string => Object.values(pair)[0] ?? "";
export const eachOf = (conductors: readonly string[], of: (conductor: string) => string): CanPair =>
  Object.fromEntries(conductors.map((c) => [c, of(c)]));
/** The joints of a splice that is on the drawing. */
export const jointsOf = (splice: HNode | undefined): readonly string[] =>
  splice?.style === LINE_SPLICE ? [JOINT] : PAIR;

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

/** The wires of a line, each from the same end to the same end, as the tables write them. */
export interface CanTrunk {
  wires: Readonly<Record<string, readonly [string, string]>>;
}

/** Every CAN pair a branch carries, or the whole drawing. A wire with no partner beside it is not a bus that can be spliced. */
export const canTrunks = (doc: HarnessDoc, segmentId?: string): CanTrunk[] => trunksOf(doc, segmentId).pairs;

/** The CAN pairs of a branch or of the drawing, and every wire that is in none. */
function trunksOf(doc: HarnessDoc, segmentId?: string): { pairs: CanTrunk[]; single: CanTrunk[] } {
  const plain = new Set(doc.nodes.filter((n) => n.style === "splice").map((n) => n.name.trim()));
  // H and L may each end at a splice of its own: `BUS_CAN_H_SPL` and `BUS_CAN_L_SPL` are one place
  const placeOf = (endpoint: string): string => {
    const name = endpointConnector(endpoint);
    return (plain.has(name) && canLine(name)?.bus) || name;
  };

  const waiting = new Map<string, { conductor: CanConductor; ends: readonly [string, string] }[]>();
  const out: CanTrunk[] = [];
  const single: CanTrunk[] = [];
  for (const { wire, path, jointed } of routeWires(doc)) {
    if (jointed || !path.length || (segmentId !== undefined && !path.includes(segmentId))) continue;
    const line = lineOf(wire);
    if (!line) {
      single.push({ wires: { [JOINT]: [wire.from, wire.to] } });
      continue;
    }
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
  for (const { ends } of [...waiting.values()].flat()) single.push({ wires: { [JOINT]: ends } });
  return { pairs: out, single };
}

const lineOf = (wire: WireRow): ReturnType<typeof canLine> => canLine(wire.net ?? "") ?? canLine(wire.func);

/** The pins of a connector that are named as a CAN pair, by their net or what they do. */
export function canPins(doc: HarnessDoc, connector: string): Partial<Record<CanConductor, string>> {
  const out: Partial<Record<CanConductor, string>> = {};
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  for (const row of ct?.table.rows ?? []) {
    const line = canLine(cell(row, ct!.cols.net)) ?? canLine(cell(row, ct!.cols.func));
    const cavity = cell(row, ct!.cols.cavity);
    if (line && cavity && isFreeRow(row, ct!.cols)) out[line.conductor] ??= cavity;
  }
  return out;
}

/** The pins of a connector that a stub of a line would go to: free ones, on its net. Empty when it has none. */
export function freePins(doc: HarnessDoc, connector: string, line: CanBus): CanPair {
  if (isPair(line)) {
    const { H, L } = canPins(doc, connector);
    return { ...(H && { H }), ...(L && { L }) };
  }
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  const row = ct?.table.rows.find(
    (r) =>
      line.net &&
      netKey(rowNet(r, ct.cols.net)) === netKey(line.net) &&
      cell(r, ct.cols.cavity) &&
      isFreeRow(r, ct.cols),
  );
  return row ? { [JOINT]: cell(row, ct!.cols.cavity) } : {};
}

/** Whether a line is a CAN bus, and not a wire by itself. */
export const isPair = (line: CanBus): boolean => conductorsOf(line.pins[0]).length > 1;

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
  /** the net of its wire, or of H */
  net: string;
}

/** Millimetres as the tables have them. */
export const mmText = (mm: number): string => String(Number(mm.toFixed(1)));

/** The wires of one conductor of a splice: the first two are the trunk and the rest go to its nodes. */
const wiresOf = (ct: CavityTable, conductor: string): string[] =>
  ct.table.rows
    .filter((row) => cell(row, ct.cols.cavity) === conductor && !isFreeRow(row, ct.cols))
    .map((row) => destLabel(row, ct.cols));

/** Reads the buses of one drawing, whose wires are gone through once. */
function busReader(doc: HarnessDoc) {
  const tables = new Map(cavityTables(doc).map((ct) => [ct.owner, ct]));
  const splices = new Map(doc.nodes.filter(isLineSplice).map((n) => [n.name.trim(), n]));
  const routed = new Map(routeWires(doc).map((r) => [wireKey(r.wire.from, r.wire.to), r]));
  const starts = new Set((doc.nets ?? []).map((net) => net.from));
  const rank = new Map(doc.nodes.map((n, i) => [n.name.trim(), i]));
  // a splice drawn at a junction leaves no branch between it and the next, which is not a length
  const length = (from: CanPair, to: CanPair): number | null => {
    const [mm, ...others] = conductorsOf(from).map(
      (c) => routed.get(wireKey(from[c]!, to[c]!))?.lengthMm ?? null,
    );
    return mm && others.every((other) => other === mm) ? mm : null;
  };

  /** Follows a trunk both ways from any of its legs to where it ends. */
  const read = ({ wires }: CanTrunk): CanBus | null => {
    const conductors = Object.keys(wires);
    const lead = conductors[0]!;
    const seen = new Set<string>();
    /** The splices from an end of the leg outwards, and what is after the last of them. */
    const walk = (from: CanPair, start: CanPair): { through: HNode[]; end: CanPair } => {
      const through: HNode[] = [];
      let [behind, end] = [from, start];
      for (;;) {
        const name = endpointConnector(leadOf(end));
        const splice = splices.get(name);
        const ct = tables.get(name);
        if (!splice || !ct || seen.has(name)) break;
        if (conductors.some((c) => endpointConnector(end[c]!) !== name)) break;
        const next = eachOf(conductors, (c) => {
          const legs = wiresOf(ct, c).slice(0, 2);
          const came = legs.indexOf(behind[c]!);
          // reached by the wire to one of its nodes, it is where that stub starts and no trunk goes on
          return (came < 0 ? undefined : legs[1 - came]) ?? "";
        });
        if (Object.values(next).includes("")) break;
        seen.add(name);
        through.push(splice);
        behind = pairOf(name, from);
        end = next;
      }
      return { through, end };
    };
    const [a, b] = [0, 1].map((i) => eachOf(conductors, (c) => wires[c]![i]!)) as [CanPair, CanPair];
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
      const own = pairOf(name, a);
      const ct = tables.get(name)!;
      const left = new Map(conductors.map((c) => [c, wiresOf(ct, c).slice(2)]));
      const nodes = left.get(lead)!.flatMap((first): CanNode[] => {
        const connector = endpointConnector(first);
        const ends = eachOf(conductors, (c) =>
          c === lead ? first : (left.get(c)!.find((end) => endpointConnector(end) === connector) ?? ""),
        );
        if (Object.values(ends).includes("")) return [];
        for (const c of conductors)
          if (c !== lead)
            left.set(
              c,
              left.get(c)!.filter((end) => end !== ends[c]),
            );
        const stub = length(own, ends);
        const pins = eachOf(conductors, (c) => ends[c]!.slice(connector.length + 1));
        return [{ connector, pins, stub: stub === null ? "" : mmText(stub) }];
      });
      const at = advance(own);
      const waiting = !nodes.length && splice.stub ? { stub: splice.stub } : {};
      return { splice: splice.id, name, at, nodes, ...waiting };
    });
    const total = advance(on.end);
    const first = points[0]?.name === undefined ? on.end : pairOf(points[0].name, a);
    return {
      wires: wiresBetween(back.end, first),
      ends: [endpointConnector(leadOf(back.end)), endpointConnector(leadOf(on.end))],
      pins: [back.end, on.end],
      points,
      total,
      net: routed.get(wireKey(leadOf(back.end), leadOf(first)))?.wire.net ?? "",
    };
  };

  /**
   * The bus the way round it is measured: from the connector its net starts at,
   * when the net says one, and otherwise from the end that was drawn first.
   */
  const fromSource = (trunk: CanTrunk): CanBus | null => {
    const bus = read(trunk);
    if (!bus) return null;
    const [near, far] = bus.pins.map((pins) => starts.has(leadOf(pins)));
    const [first, last] = bus.ends.map((name) => rank.get(name) ?? Infinity) as [number, number];
    return (near === far ? last < first : far) ? read(turned(bus)) : bus;
  };

  /** The bus a CAN splice is on, from its first wire. */
  const through = (name: string): CanBus | null => {
    const ct = splices.has(name) ? tables.get(name) : undefined;
    if (!ct) return null;
    const first = eachOf(jointsOf(splices.get(name)), (c) => wiresOf(ct, c)[0] ?? "");
    return Object.values(first).includes("")
      ? null
      : fromSource({ wires: wiresBetween(pairOf(name, first), first) });
  };
  return { read, fromSource, through, splices };
}

/** The joints of a splice as the tables write them, for the wires of a line. */
export const pairOf = (splice: string, line: CanPair): CanPair =>
  eachOf(conductorsOf(line), (c) => `${splice}.${c}`);

export const wiresBetween = (a: CanPair, b: CanPair): CanTrunk["wires"] =>
  Object.fromEntries(conductorsOf(a).map((c) => [c, [a[c]!, b[c]!]]));

/** The same trunk seen from its other end. */
const turned = (bus: CanBus): CanTrunk => {
  const last = bus.points.at(-1)?.name;
  const [end, start] = bus.pins;
  return { wires: wiresBetween(start, last === undefined ? end : pairOf(last, start)) };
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
export const canBuses = (doc: HarnessDoc, segmentId?: string): CanBus[] =>
  readAll(doc, trunksOf(doc, segmentId).pairs);

/** Every line of the drawing, or of a branch: its CAN buses, and then its other wires by net. */
export function allLines(doc: HarnessDoc, segmentId?: string): CanBus[] {
  const { pairs, single } = trunksOf(doc, segmentId);
  const named = (line: CanBus): string => `${line.net} ${leadOf(line.pins[0])}`;
  const wires = readAll(doc, single).sort((a, b) =>
    named(a).localeCompare(named(b), undefined, { numeric: true }),
  );
  return [...readAll(doc, pairs), ...wires];
}

/** The lines there is something to see about: every CAN bus, and any other wire with a splice on it. */
export const splicedLines = (doc: HarnessDoc, segmentId?: string): CanBus[] =>
  allLines(doc, segmentId).filter((line) => isPair(line) || line.points.length);

function readAll(doc: HarnessDoc, trunks: readonly CanTrunk[]): CanBus[] {
  const reader = busReader(doc);
  const out = new Map<string, CanBus>();
  for (const trunk of trunks) {
    const splice = Object.values(trunk.wires)[0]!
      .map(endpointConnector)
      .find((name) => reader.splices.has(name));
    const bus = splice === undefined ? reader.fromSource(trunk) : reader.through(splice);
    if (bus) out.set(`${leadOf(bus.pins[0])} ${leadOf(bus.pins[1])}`, bus);
  }
  return [...out.values()].sort((a, b) => b.points.length - a.points.length);
}

/** What the tag of a splice says: how far along it is, what it goes to and how long the stub is. */
function tagOf({ at, nodes, name, stub = "" }: CanPoint, named: boolean): string {
  const to = (nodes.length ? nodes : [{ connector: NOWHERE, stub }]).map(
    (node) => node.connector + (node.stub && ` ${node.stub} mm`),
  );
  return [
    // there are many lines besides the bus, and the name of the splice says which this is on
    (named || (!at && !nodes.length)) && name,
    at && `${at} mm`,
    `→ ${to.join(" + ")}`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What a tag has for the connector of a splice that goes to none yet. */
const NOWHERE = "?";
export const isWaiting = (tag: string): boolean => tag.includes(`→ ${NOWHERE}`);

/**
 * The table of a splice on a line is where its wires are kept and nothing anybody has
 * to read: it stays folded, and its tag says in words what is there.
 */
export function syncCanSplices(doc: HarnessDoc): void {
  for (const table of doc.tables) delete table.tag;
  if (!doc.nodes.some(isLineSplice)) return;
  const reader = busReader(doc);
  const said = new Map<string, string>();
  for (const [name, splice] of reader.splices) {
    if (!said.has(name)) {
      const line = reader.through(name);
      for (const point of line?.points ?? []) said.set(point.name!, tagOf(point, !isPair(line!)));
    }
    const table = tableForNode(doc, splice.id);
    if (!table) continue;
    collapseTable(doc, table);
    table.tag = said.get(name) ?? name;
  }
}
