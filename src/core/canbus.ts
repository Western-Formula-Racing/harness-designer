/**
 * A CAN bus from end to end: its trunk, the splices on it and what hangs from
 * each. Nothing of this is stored. The tables say which wires there are, and
 * the bus is what those wires make.
 */
import { cutLengths } from "./cables";
import { canLine, canPlaces, lineOf, type CanConductor } from "./cansplice";
import { cavityTables, cell, DEST_RE, isFreeRow } from "./cavity";
import { isCanSplice, isSpliceNode } from "./doc";
import { sameMm } from "./length";
import { buildNetGraph, netKey, rowNet, type NetPin } from "./netgraph";
import { endpointConnector, namedNodes, routeWires } from "./routing";
import type { HarnessDoc, HNode } from "./types";

/** One wire of a leg, written from the leg's `a` to its `b`. */
export interface BusWire {
  from: string;
  to: string;
  color: string;
  section: string;
  cable: string;
  /** what it is cut to, with its cable when it is in one */
  lengthMm: number | null;
  /** the branches it runs through */
  path: readonly string[];
}

/** The pair between two places. A wire that is not there is a fault of the drawing, to be shown. */
export interface BusLeg {
  a: string;
  b: string;
  wires: Partial<Record<CanConductor, BusWire>>;
  /** the two are plugged into each other, and there is no wire to cut */
  mated: boolean;
  /** null while a wire of it has no length, or the two have different ones */
  lengthMm: number | null;
}

export interface BusPlace {
  id: string;
  /** more than one where H and L have a plain splice each */
  names: string[];
  kind: "canSplice" | "splice" | "connector";
  /** what is on the sheet for it */
  nodes: string[];
  /** cavities, for a connector */
  pins: Record<CanConductor, string[]>;
}

/** A place, how it is reached from the one before it, and what else goes on from it. */
export interface BusStop {
  place: BusPlace;
  leg: BusLeg | null;
  branches: BusStop[];
}

/** Places joined to each other. A bus that is all wired is one part. */
export interface BusPart {
  /** from one end of the trunk to the other */
  trunk: BusStop[];
  /** legs that close a ring, and so have no place in the trunk or its branches */
  rings: BusLeg[];
}

export interface CanBus {
  key: string;
  /** what the two wires are called */
  names: Record<CanConductor, string>;
  /** every net of it, as `netKey` writes them */
  nets: ReadonlySet<string>;
  parts: BusPart[];
  /** pins that are on the bus by name, with nothing wired to their connector */
  loose: string[];
}

interface Line {
  conductor: CanConductor;
  bus: string;
  name: string;
}

interface RawWire extends BusWire {
  a: string;
  b: string;
  conductor: CanConductor;
  mated: boolean;
}

/** What is gathered of one bus before it is put in order. */
interface Draft {
  names: Partial<Record<CanConductor, string>>;
  nets: Set<string>;
  wires: RawWire[];
  /** pins by the place they are at */
  pins: { id: string; place: string; cavity: string; conductor: CanConductor }[];
}

const CONDUCTORS: readonly CanConductor[] = ["H", "L"];
const cavityOf = (endpoint: string): string => DEST_RE.exec(endpoint)?.[2] ?? "";

function lineOfPin(pin: NetPin): Line | null {
  const { cols } = pin.ct;
  const read = (value: string): Line | null => {
    const line = canLine(value);
    return line && { ...line, name: value.trim() };
  };
  for (const row of pin.rows) {
    const line = read(rowNet(row, cols.net)) ?? read(cell(row, cols.func));
    if (line) return line;
  }
  return null;
}

/** Every CAN bus of the drawing, in the order the tables come to them. */
export function canBuses(doc: HarnessDoc): CanBus[] {
  const graph = buildNetGraph(doc);
  const placeOf = canPlaces(doc);
  const byName = namedNodes(doc);
  const known = new Set([...byName.keys(), ...cavityTables(doc).map((ct) => ct.owner)]);

  // a pin that says nothing of its own is on the bus of what it is joined to
  const lines = new Map<string, Line>();
  for (const pin of graph.pins.values()) {
    const line = lineOfPin(pin);
    const root = graph.rootOf(pin.id);
    if (line && !lines.has(root)) lines.set(root, line);
  }

  const drafts = new Map<string, Draft>();
  const draftOf = (bus: string): Draft => {
    let draft = drafts.get(bus);
    if (!draft) drafts.set(bus, (draft = { names: {}, nets: new Set(), wires: [], pins: [] }));
    return draft;
  };

  const lineAt = (pin: NetPin): Line | undefined => {
    const joined = lines.get(graph.rootOf(pin.id));
    const own = lineOfPin(pin);
    return joined && { ...joined, ...(own ? { conductor: own.conductor, name: own.name } : {}) };
  };
  for (const pin of graph.pins.values()) {
    const line = lineAt(pin);
    if (!line) continue;
    const draft = draftOf(line.bus);
    if (canLine(line.name)?.conductor === line.conductor) draft.names[line.conductor] ??= line.name;
    for (const row of pin.rows) {
      const net = rowNet(row, pin.ct.cols.net);
      if (net) draft.nets.add(netKey(net));
    }
    draft.pins.push({
      id: pin.id,
      place: placeOf(pin.id),
      cavity: pin.cavity,
      conductor: line.conductor,
    });
  }

  const routes = routeWires(doc);
  const cuts = cutLengths(doc, routes);
  for (const { wire, path } of routes) {
    // what a pin goes to may be a note and not a place
    if (!known.has(endpointConnector(wire.to)) && !DEST_RE.test(wire.to)) continue;
    const root = DEST_RE.test(wire.from) ? graph.rootOf(wire.from) : wire.from;
    const own = lineOf(wire);
    const bus = lines.get(root)?.bus ?? own?.bus;
    const conductor = own?.conductor ?? lines.get(root)?.conductor;
    const [a, b] = [placeOf(wire.from), placeOf(wire.to)];
    if (bus === undefined || !conductor || a === b) continue;
    const { from, to, color, section, cable = "" } = wire;
    draftOf(bus).wires.push({
      a,
      b,
      conductor,
      mated: false,
      from,
      to,
      color,
      section,
      cable,
      lengthMm: cuts.get(wire.index)!.mm,
      path,
    });
  }

  // a bus goes on through two connectors plugged into each other
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  for (const pin of graph.pins.values()) {
    const node = byName.get(pin.connector);
    const mate = node?.mate ? byId.get(node.mate) : undefined;
    const other = mate && graph.pins.get(`${mate.name.trim()}.${pin.cavity}`);
    const line = lineAt(pin);
    if (!other || !line || node!.id > mate.id) continue;
    draftOf(line.bus).wires.push({
      a: placeOf(pin.id),
      b: placeOf(other.id),
      conductor: line.conductor,
      mated: true,
      from: pin.id,
      to: other.id,
      color: "",
      section: "",
      cable: "",
      lengthMm: 0,
      path: [],
    });
  }
  return [...drafts].map(([key, draft]) => busOf(doc, key, draft, byName));
}

/**
 * Plain splices made for a net join only H or only L. Two that join the same
 * places are the two halves of one, whatever they are called.
 */
function pairSplices(draft: Draft, byName: ReadonlyMap<string, HNode>): Map<string, string> {
  const around = new Map<string, { conductors: Set<CanConductor>; to: Set<string> }>();
  for (const { a, b, conductor } of draft.wires)
    for (const [here, there] of [
      [a, b],
      [b, a],
    ] as const) {
      if (byName.get(here)?.style !== "splice") continue;
      const at = around.get(here) ?? { conductors: new Set(), to: new Set() };
      around.set(here, at);
      at.conductors.add(conductor);
      at.to.add(there);
    }
  const same = new Map<string, string>();
  const waiting = new Map<string, string>();
  for (const [name, { conductors, to }] of around) {
    if (conductors.size > 1) continue;
    const places = [...to].sort().join("\u0000");
    const [mine, partner] = conductors.has("H") ? ["H", "L"] : ["L", "H"];
    const other = waiting.get(`${partner}${places}`);
    if (other === undefined) waiting.set(`${mine}${places}`, name);
    else {
      same.set(name, other);
      waiting.delete(`${partner}${places}`);
    }
  }
  return same;
}

function busOf(doc: HarnessDoc, key: string, draft: Draft, byName: ReadonlyMap<string, HNode>): CanBus {
  const paired = pairSplices(draft, byName);
  const at = (place: string): string => paired.get(place) ?? place;

  const places = new Map<string, BusPlace>();
  const visit = (id: string, endpoint: string, conductor: CanConductor): void => {
    const name = endpointConnector(endpoint);
    const node = byName.get(name);
    let place = places.get(id);
    if (!place) {
      const kind = isCanSplice(node) ? "canSplice" : node && isSpliceNode(node) ? "splice" : "connector";
      places.set(id, (place = { id, names: [], kind, nodes: [], pins: { H: [], L: [] } }));
    }
    if (!place.names.includes(name)) {
      place.names.push(name);
      if (node) place.nodes.push(node.id);
    }
    const cavity = cavityOf(endpoint);
    if (cavity && !place.pins[conductor].includes(cavity)) place.pins[conductor].push(cavity);
  };

  const legs: BusLeg[] = [];
  for (const { a: rawA, b: rawB, conductor, mated, ...wire } of draft.wires) {
    const [a, b] = [at(rawA), at(rawB)];
    visit(a, wire.from, conductor);
    visit(b, wire.to, conductor);
    let leg = legs.find(
      (l) =>
        l.mated === mated && !l.wires[conductor] && ((l.a === a && l.b === b) || (l.a === b && l.b === a)),
    );
    if (!leg) legs.push((leg = { a, b, wires: {}, mated, lengthMm: null }));
    leg.wires[conductor] = leg.a === a ? wire : { ...wire, from: wire.to, to: wire.from };
  }
  for (const leg of legs) {
    const wires = CONDUCTORS.flatMap((c) => leg.wires[c] ?? []);
    const known = wires.flatMap((w) => w.lengthMm ?? []);
    leg.lengthMm = known.length === wires.length && sameMm(...known) ? Math.max(...known) : null;
  }
  for (const pin of draft.pins) if (places.has(at(pin.place))) visit(at(pin.place), pin.id, pin.conductor);

  return {
    key,
    names: { H: draft.names.H ?? "CAN H", L: draft.names.L ?? "CAN L" },
    nets: draft.nets,
    parts: partsOf(doc, legs, places),
    loose: draft.pins.filter((p) => !places.has(at(p.place))).map((p) => p.id),
  };
}

const beyond = (leg: BusLeg, from: string): string => (leg.a === from ? leg.b : leg.a);

/** Turns a leg to be read from one of its ends. */
function readFrom(leg: BusLeg, from: string): BusLeg {
  if (leg.a === from) return leg;
  const wires: BusLeg["wires"] = {};
  for (const c of CONDUCTORS) {
    const wire = leg.wires[c];
    if (wire) wires[c] = { ...wire, from: wire.to, to: wire.from };
  }
  return { ...leg, a: leg.b, b: leg.a, wires };
}

function partsOf(doc: HarnessDoc, legs: readonly BusLeg[], places: ReadonlyMap<string, BusPlace>): BusPart[] {
  const around = new Map<string, BusLeg[]>([...places.keys()].map((id) => [id, []]));
  for (const leg of legs) for (const end of [leg.a, leg.b]) around.get(end)!.push(leg);

  const parts: BusPart[] = [];
  const seen = new Set<string>();
  for (const first of places.keys()) {
    if (seen.has(first)) continue;
    // the legs that reach somewhere new are a tree, and any other closes a ring
    const tree = new Map<string, BusLeg[]>([[first, []]]);
    const used = new Set<BusLeg>();
    const rings: BusLeg[] = [];
    const queue = [first];
    seen.add(first);
    for (const id of queue)
      for (const leg of around.get(id)!) {
        if (used.has(leg)) continue;
        used.add(leg);
        const next = beyond(leg, id);
        if (seen.has(next)) {
          rings.push(leg);
          continue;
        }
        seen.add(next);
        tree.get(id)!.push(leg);
        tree.set(next, [leg]);
        queue.push(next);
      }
    parts.push({ trunk: stopsAlong(trunkOf(doc, tree, places), tree, places), rings });
  }
  return parts;
}

/** The two legs of the trunk at each CAN splice: its first two rows, which is how one is written. */
function trunkLegs(doc: HarnessDoc): Map<string, Set<string>> {
  const placeOf = canPlaces(doc);
  const out = new Map<string, Set<string>>();
  const splices = new Set(doc.nodes.filter(isCanSplice).map((n) => n.name.trim()));
  for (const { owner, table, cols } of cavityTables(doc)) {
    if (!splices.has(owner)) continue;
    const wired = table.rows.filter((r) => !isFreeRow(r, cols));
    const conductor = cell(wired[0], cols.cavity);
    const ends = wired.filter((r) => cell(r, cols.cavity) === conductor).slice(0, 2);
    out.set(owner, new Set(ends.map((r) => placeOf(cell(r, cols.dest)))));
  }
  return out;
}

/**
 * The trunk, as the places along it. It goes from one end of the bus to another
 * the way the splices were cut into it, and where that leaves a choice it is
 * the way with the most places, and then the longest.
 */
function trunkOf(
  doc: HarnessDoc,
  tree: ReadonlyMap<string, BusLeg[]>,
  places: ReadonlyMap<string, BusPlace>,
): string[] {
  const ends = [...tree].filter(([, legs]) => legs.length < 2).map(([id]) => id);
  const straight = trunkLegs(doc);
  type Way = { path: string[]; turns: number; mm: number };
  const better = (p: Way, q: Way): boolean =>
    (q.turns - p.turns || p.path.length - q.path.length || p.mm - q.mm) > 0;
  let best: Way | undefined;
  for (const end of ends) {
    const ways: { at: string; from: string; way: Way }[] = [
      { at: end, from: "", way: { path: [end], turns: 0, mm: 0 } },
    ];
    for (const { at, from, way } of ways) {
      const legs = tree.get(at)!;
      if (from && legs.length < 2 && (!best || better(way, best))) best = way;
      for (const leg of legs) {
        const next = beyond(leg, at);
        if (next === from) continue;
        const through = from ? straight.get(at) : undefined;
        const turns = through ? [from, next].filter((id) => !through.has(id)).length : 0;
        ways.push({
          at: next,
          from: at,
          way: {
            path: [...way.path, next],
            turns: way.turns + turns,
            mm: way.mm + (leg.lengthMm ?? 0),
          },
        });
      }
    }
  }
  const path = best?.path ?? ends;
  // read left to right as the sheet is
  const x = (id: string | undefined): number =>
    doc.nodes.find((n) => n.id === places.get(id ?? "")?.nodes[0])?.x ?? 0;
  return x(path[0]) > x(path.at(-1)) ? [...path].reverse() : path;
}

function stopsAlong(
  path: readonly string[],
  tree: ReadonlyMap<string, BusLeg[]>,
  places: ReadonlyMap<string, BusPlace>,
): BusStop[] {
  const onTrunk = new Set(path);
  const branchesOf = (id: string, from: string): BusStop[] =>
    tree
      .get(id)!
      .filter((leg) => beyond(leg, id) !== from && !(onTrunk.has(id) && onTrunk.has(beyond(leg, id))))
      .map((leg) => {
        const next = beyond(leg, id);
        return { place: places.get(next)!, leg: readFrom(leg, id), branches: branchesOf(next, id) };
      });
  return path.map((id, i) => {
    const before = path[i - 1];
    const leg = before === undefined ? undefined : tree.get(id)!.find((l) => beyond(l, id) === before);
    return {
      place: places.get(id)!,
      leg: leg ? readFrom(leg, before!) : null,
      branches: branchesOf(id, ""),
    };
  });
}

/** Every stop of a part, the trunk first and then what hangs from it, place by place. */
export function busStops(part: BusPart): BusStop[] {
  const below = (stop: BusStop): BusStop[] => stop.branches.flatMap((b) => [b, ...below(b)]);
  return [...part.trunk, ...part.trunk.flatMap(below)];
}

export const busLegs = (part: BusPart): BusLeg[] => [
  ...busStops(part).flatMap((s) => s.leg ?? []),
  ...part.rings,
];

export interface BusMeasure {
  /** null while a leg of it has no single length */
  trunkMm: number | null;
  /** the furthest any node is from the trunk, of those whose length is known */
  stub: { name: string; mm: number } | null;
  /** a branch has a leg of no single length, so there may be a longer one */
  stubUnknown: boolean;
}

export function measureBus(part: BusPart): BusMeasure {
  const trunk = part.trunk.flatMap((s) => (s.leg ? [s.leg.lengthMm] : []));
  const out: BusMeasure = {
    trunkMm: trunk.includes(null) ? null : (trunk as number[]).reduce((sum, mm) => sum + mm, 0),
    stub: null,
    stubUnknown: false,
  };
  const walk = (stop: BusStop, before: number): void => {
    for (const branch of stop.branches) {
      const mm = branch.leg?.lengthMm ?? null;
      if (mm === null) {
        out.stubUnknown = true;
        continue;
      }
      const total = before + mm;
      if (total > (out.stub?.mm ?? -1)) out.stub = { name: branch.place.names.join(" + "), mm: total };
      walk(branch, total);
    }
  };
  for (const stop of part.trunk) walk(stop, 0);
  return out;
}

/** The buses that reach a node of the sheet, or run through one of its branches. */
export const busesAt = (buses: readonly CanBus[], id: string): CanBus[] =>
  buses.filter(({ parts }) =>
    parts.some(
      (part) =>
        busStops(part).some((s) => s.place.nodes.includes(id)) ||
        busLegs(part).some((leg) => CONDUCTORS.some((c) => leg.wires[c]?.path.includes(id))),
    ),
  );
