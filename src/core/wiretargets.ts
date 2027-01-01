/**
 * Where the wire of a pin can go: the connectors and splices of the drawing,
 * those on the net of the wire first and then those its own connector is joined
 * to by branches, and the pins of one of them with what is already on each.
 */
import { findTable, isCanSplice } from "./doc";
import {
  cavityTables,
  cell,
  destLabel,
  isBlankCell,
  isFreeRow,
  ownerName,
  resolveDest,
  roomForWire,
  tableColumns,
  type CavityTable,
  type TableColumns,
} from "./cavity";
import { buildNetGraph, netKey, rowNet } from "./netgraph";
import { parseEnd } from "./rewire";
import { namedNodes } from "./routing";
import type { HarnessDoc, HNode } from "./types";

export interface WireTarget {
  name: string;
  /** it has a cavity table, so the wire has to say which pin; a splice or a ring takes it as it is */
  hasPins: boolean;
  free: number;
  total: number;
  /** a name that a cell can refer to: one with a space in it cannot be told from what follows it */
  usable: boolean;
}

export interface WireTargets {
  /** the net of the wire, when it has one */
  net: string;
  /** on that net already, wherever they are: the ones with a free pin on it come first */
  sameNet: WireTarget[];
  /** joined to this connector by branches, however many junctions there are on the way */
  joined: WireTarget[];
  others: WireTarget[];
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Every place the wire of this row could go. */
export function wireTargets(doc: HarnessDoc, tableId: string, rowIndex: number): WireTargets {
  const table = findTable(doc, tableId);
  const own = table ? ownerName(doc, table) : "";
  const net = table ? rowNet(table.rows[rowIndex], tableColumns(table).net) : "";
  const places = openPlaces(doc);
  const onNet = new Set(net ? places.hubsOn(net) : []);
  const fits = new Map<string, number>();
  for (const { connector, rank } of fittingRow(doc, places, tableId, rowIndex)) {
    fits.set(connector, Math.max(rank, fits.get(connector) ?? 0));
  }
  const nodes = namedNodes(doc);
  const pins = new Map<string, { free: number; total: number }>();
  const tables = cavityTables(doc);
  const pointed = unansweredWires(tables);
  for (const ct of tables) {
    if (pins.has(ct.owner)) continue;
    const count = listPins(ct, pointed);
    if (net && count.some((p) => netKey(p.net) === netKey(net))) onNet.add(ct.owner);
    pins.set(ct.owner, { free: count.filter((p) => !p.to).length, total: count.length });
  }
  const names = [...nodes].filter(([, node]) => node.kind === "connector" || node.style === "splice");
  // a table can be filled in before its connector has been drawn
  const all = new Set([...names.map(([name]) => name), ...pins.keys()]);
  all.delete(own);

  const partOf = branchParts(doc, nodes);
  const ownPart = partOf(own);
  const near = (name: string): boolean => ownPart !== undefined && partOf(name) === ownPart;
  const out: WireTargets = { net, sameNet: [], joined: [], others: [] };
  for (const name of [...all].sort(byName.compare)) {
    const count = pins.get(name);
    const list = onNet.has(name) ? out.sameNet : near(name) ? out.joined : out.others;
    list.push({
      name,
      hasPins: !!count,
      free: count?.free ?? 0,
      total: count?.total ?? 0,
      usable: !!parseEnd(name) && !name.includes("."),
    });
  }
  // what fits comes in the order `suggestedWires` chooses in, and what does not comes after it
  const rank = ({ name, hasPins }: WireTarget): number => {
    const fit = fits.get(name);
    return fit === undefined ? placeRank(!hasPins, near(name)) : 4 + fit;
  };
  out.sameNet.sort((a, b) => rank(b) - rank(a));
  return out;
}

/** Somewhere a new wire can end: a pin waiting for one, or a splice or a ring. */
interface WirePlace {
  /** `C3.2`, or a splice by its name */
  to: string;
  connector: string;
  /** what is there joins the wires that reach it: a splice, or a ring */
  hub: boolean;
  /** what it is joined to already */
  root: string;
  /** the pin written beside its empty To, which is the only one it can go to */
  wants: string;
  /** the part of the drawing its connector is in, by branches */
  part: number | undefined;
}

/** The end a new wire starts from. */
interface WireStart {
  id: string;
  connector: string;
  net: string;
  wants: string;
  /** what it is joined to already, for one with no wire: another place of that is not somewhere else to go */
  root?: string;
}

/** A pin waiting for a wire, and the row the wire would be written in. */
interface OpenPin extends WireStart {
  tableId: string;
  row: number;
}

interface OpenPlaces {
  open: readonly OpenPin[];
  hubsOn(net: string): string[];
  rootOf(point: string): string;
  /** the places on the start's net that connecting would accept, the better ones with the higher rank */
  fitting(from: WireStart): { to: string; connector: string; rank: number }[];
  /** the first of the best of those, and how many are as good */
  best(pin: OpenPin): Best;
}

interface Best {
  to: string;
  options: number;
}

/** Where the net has a splice that is what the splice is for, on a branch yet or not. */
const placeRank = (hub: boolean, near: boolean): number => (hub ? 2 : 0) + (near ? 1 : 0);

/** The pin typed in a row whose To is still empty. */
const typedPin = (row: string[], cols: TableColumns): string => {
  const pin = cell(row, cols.destPin);
  return isBlankCell(pin) ? "" : pin;
};

/** A dash under To or PIN says that no wire is meant. */
const isWaiting = (row: string[], cols: TableColumns): boolean =>
  !cell(row, cols.dest) && (!cell(row, cols.destPin) || !!typedPin(row, cols));

/**
 * What is waiting for a wire on every net. The list under To and the suggested
 * wires both choose from this, so that they never disagree about what fits.
 */
export function openPlaces(doc: HarnessDoc): OpenPlaces {
  const graph = buildNetGraph(doc);
  const canSplices = new Set(doc.nodes.filter(isCanSplice).map((n) => n.name.trim()));
  const tables = cavityTables(doc);
  const pointed = unansweredWires(tables);
  // of two tables for one connector, a wire is only ever linked to the first
  const firstTable = new Map<string, string>();
  for (const { owner, table } of tables) if (!firstTable.has(owner)) firstTable.set(owner, table.id);
  const usable = (name: string): boolean => !name.includes(".") && !!parseEnd(name);

  const hubsByRoot = new Map<string, string[]>();
  for (const name of graph.hubs) {
    const root = graph.rootOf(name);
    const known = hubsByRoot.get(root);
    if (known) known.push(name);
    else hubsByRoot.set(root, [name]);
  }

  // a pin whose rows name two nets is a fault to be put right: a wire to it, or to what
  // it is joined to, would join the two without saying so
  const muddled = new Set<string>();
  // nodes join a CAN bus at its splices: a wire from one to another would be off the trunk
  const spliced = new Set<string>();
  for (const pin of graph.pins.values()) {
    const nets = pin.rows.map((row) => netKey(rowNet(row, pin.ct.cols.net))).filter(Boolean);
    if (canSplices.has(pin.connector)) for (const net of nets) spliced.add(net);
    if (new Set(nets).size > 1) muddled.add(graph.rootOf(pin.id));
  }

  const partOf = branchParts(doc, namedNodes(doc));
  const hubs = new Map<string, Set<string>>();
  const places = new Map<string, WirePlace[]>();
  const open: OpenPin[] = [];
  const listOf = (net: string): WirePlace[] => {
    const key = netKey(net);
    let list = places.get(key);
    if (!list) places.set(key, (list = []));
    return list;
  };
  for (const pin of graph.pins.values()) {
    const { table, cols } = pin.ct;
    const root = graph.rootOf(pin.id);
    for (const hub of hubsByRoot.get(root) ?? []) {
      for (const row of pin.rows) {
        const net = rowNet(row, cols.net);
        const known = hubs.get(netKey(net)) ?? new Set<string>();
        if (!net || known.has(hub)) continue;
        // a splice or a ring has no Net cell: it is on the one of the pins wired to it
        hubs.set(netKey(net), known.add(hub));
        if (usable(hub))
          listOf(net).push({ to: hub, connector: hub, hub: true, root, wants: "", part: partOf(hub) });
      }
    }
    if (pointed.has(pin.id) || firstTable.get(pin.connector) !== table.id) continue;
    if (graph.hubs.has(pin.connector) || !parseEnd(pin.id)?.cavity) continue;
    const room = roomForWire(pin.rows, cols);
    const receives = !!room && isWaiting(room, cols);
    const row = receives ? room : pin.rows.find((r) => isWaiting(r, cols));
    const net = rowNet(row, cols.net);
    if (!row || !net) continue;
    const start = { connector: pin.connector, root, wants: typedPin(row, cols) };
    open.push({ ...start, id: pin.id, net, tableId: table.id, row: table.rows.indexOf(row) });
    // a wire that starts here says which row it is for; one that comes here goes where there is room
    // on a CAN net there is nothing but splices to choose from, so that one is a splice says nothing
    const hub = graph.lineSplices.has(pin.connector) && !canSplices.has(pin.connector);
    if (receives) listOf(net).push({ ...start, to: pin.id, hub, part: partOf(pin.connector) });
  }

  const fitting: OpenPlaces["fitting"] = (from) => {
    const out: { to: string; connector: string; rank: number }[] = [];
    const own = partOf(from.connector);
    if (muddled.has(from.root ?? graph.rootOf(from.id))) return out;
    const net = netKey(from.net);
    const spliceOnly = spliced.has(net) && !canSplices.has(from.connector);
    for (const { to, connector, hub, root, wants, part } of places.get(net) ?? []) {
      if (connector === from.connector || root === from.root || muddled.has(root)) continue;
      if (spliceOnly && !canSplices.has(connector)) continue;
      // a pin already written at either end is kept, and a splice has none to go to
      if (from.wants && to !== `${connector}.${from.wants}`) continue;
      if (wants && from.id !== `${from.connector}.${wants}`) continue;
      out.push({ to, connector, rank: placeRank(hub, own !== undefined && part === own) });
    }
    return out;
  };
  // Going through every place for every pin is slow on a big net, and most pins of a
  // connector get the same answer. Lasts as long as these places do.
  const answers = new Map<string, Best>();
  // by net, the cavities that a place asks for by the pin typed beside its To, and
  // the joined points that have places on it
  const asked = new Map<string, { wanted: Set<string>; joined: Map<string, string | null> }>();
  const askedOn = (net: string) => {
    let known = asked.get(net);
    if (known) return known;
    asked.set(net, (known = { wanted: new Set(), joined: new Map() }));
    for (const { connector, root, wants } of places.get(net) ?? []) {
      if (wants) known.wanted.add(wants);
      const first = known.joined.get(root);
      known.joined.set(root, first === undefined || first === connector ? connector : null);
    }
    return known;
  };
  const best = (pin: OpenPin): Best => {
    const net = netKey(pin.net);
    const { wanted, joined } = askedOn(net);
    // a pin is answered for itself when it names a pin, is asked for by name, or is
    // already one point with a place elsewhere
    const own = joined.get(pin.root!);
    const alone =
      !pin.wants &&
      !wanted.has(pin.id.slice(pin.connector.length + 1)) &&
      (own === undefined || own === pin.connector);
    const key = JSON.stringify([net, pin.connector, muddled.has(pin.root!)]);
    let answer = alone ? answers.get(key) : undefined;
    if (answer) return answer;
    answer = { to: "", options: 0 };
    let rank = -1;
    for (const place of fitting(pin)) {
      if (place.rank < rank) continue;
      if (place.rank > rank) [rank, answer.options, answer.to] = [place.rank, 0, place.to];
      answer.options++;
    }
    if (alone) answers.set(key, answer);
    return answer;
  };
  return {
    open,
    best,
    hubsOn: (net) => [...(hubs.get(netKey(net)) ?? [])],
    rootOf: (point) => graph.rootOf(point),
    fitting,
  };
}

/** What fits any row, one that has a wire to be moved included. */
function fittingRow(
  doc: HarnessDoc,
  places: OpenPlaces,
  tableId: string,
  rowIndex: number,
): ReturnType<OpenPlaces["fitting"]> {
  const table = findTable(doc, tableId);
  const row = table?.rows[rowIndex];
  if (!table || !row) return [];
  const cols = tableColumns(table);
  const net = rowNet(row, cols.net);
  if (!net) return [];
  const connector = ownerName(doc, table);
  const id = `${connector}.${cell(row, cols.cavity)}`;
  const start: WireStart = { id, connector, net, wants: "" };
  if (isFreeRow(row, cols)) Object.assign(start, { wants: typedPin(row, cols), root: places.rootOf(id) });
  return places.fitting(start);
}

/**
 * Which of the parts of the drawing that branches hold together a name is in, if
 * it is on any branch. Mated connectors are not passed through: no wire is.
 */
function branchParts(
  doc: HarnessDoc,
  nodes: ReadonlyMap<string, HNode>,
): (name: string) => number | undefined {
  const links = new Map<string, string[]>();
  const link = (from: string, to: string): void => {
    const known = links.get(from);
    if (known) known.push(to);
    else links.set(from, [to]);
  };
  for (const { a, b } of doc.segments) {
    link(a, b);
    link(b, a);
  }
  const parts = new Map<string, number>();
  let part = 0;
  for (const start of links.keys()) {
    if (parts.has(start)) continue;
    const seen = new Set([start]);
    // a set goes on giving what is added to it while it is walked
    for (const id of seen) for (const next of links.get(id) ?? []) seen.add(next);
    for (const id of seen) parts.set(id, part);
    part++;
  }
  return (name) => parts.get(nodes.get(name)?.id ?? "");
}

export interface TargetPin {
  cavity: string;
  net: string;
  /** where its wire goes, when it has one and no free row for another */
  to: string;
}

/** The pins of a connector, in the order its table has them. */
export function pinsOf(doc: HarnessDoc, connector: string): TargetPin[] {
  const tables = cavityTables(doc);
  const ct = tables.find((c) => c.owner === connector);
  return ct ? listPins(ct, unansweredWires(tables)) : [];
}

/**
 * By pin, `C3.2`, where a wire comes to it from that none of its own rows
 * answers. A wire can be written at its other end alone, and connecting another
 * to that pin is refused however many empty rows it has.
 */
function unansweredWires(tables: readonly CavityTable[]): Map<string, string> {
  const wires: { from: string; to: string }[] = [];
  const written = new Set<string>();
  for (const { table, cols, owner } of tables) {
    for (const row of table.rows) {
      const to = destLabel(row, cols);
      if (!to) continue;
      const cavity = cell(row, cols.cavity);
      const from = cavity ? `${owner}.${cavity}` : owner;
      written.add(`${from} ${to}`);
      if (resolveDest(row, cols)) wires.push({ from, to });
    }
  }
  const out = new Map<string, string>();
  for (const { from, to } of wires) {
    if (!written.has(`${to} ${from}`) && !out.has(to)) out.set(to, from);
  }
  return out;
}

/** The pins of one table, given the wires that only the other end says anything of. */
function listPins(ct: CavityTable, pointed: ReadonlyMap<string, string>): TargetPin[] {
  const byCavity = new Map<string, string[][]>();
  for (const row of ct.table.rows) {
    const cavity = cell(row, ct.cols.cavity);
    if (!cavity) continue;
    const rows = byCavity.get(cavity);
    if (rows) rows.push(row);
    else byCavity.set(cavity, [row]);
  }
  return [...byCavity].map(([cavity, rows]) => {
    const net = rows.map((row) => rowNet(row, ct.cols.net)).find(Boolean) ?? "";
    // a second row for a cavity is room for a second wire
    const to = roomForWire(rows, ct.cols)
      ? pointed.get(`${ct.owner}.${cavity}`)
      : destLabel(
          rows.find((row) => !isFreeRow(row, ct.cols)),
          ct.cols,
        );
    return { cavity, net, to: to ?? "" };
  });
}

/** The pins of `connector` for the wire of a row: the free ones on the row's net apart, and of those the ones that fit first. */
export function pinsFor(
  doc: HarnessDoc,
  tableId: string,
  rowIndex: number,
  connector: string,
): { net: string; sameNet: TargetPin[]; rest: TargetPin[] } {
  const table = findTable(doc, tableId);
  const net = table ? rowNet(table.rows[rowIndex], tableColumns(table).net) : "";
  const pins = pinsOf(doc, connector);
  const same = (pin: TargetPin): boolean => !!net && !pin.to && netKey(pin.net) === netKey(net);
  const fits = new Set(fittingRow(doc, openPlaces(doc), tableId, rowIndex).map((place) => place.to));
  const rank = (pin: TargetPin): number => (fits.has(`${connector}.${pin.cavity}`) ? 0 : 1);
  return {
    net,
    sameNet: pins.filter(same).sort((a, b) => rank(a) - rank(b)),
    rest: pins.filter((pin) => !same(pin)),
  };
}
