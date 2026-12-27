/**
 * Everything that belongs to one net, for the two views to light up.
 *
 * Worked out from the same groups the check uses, so what is lit is what the
 * net really is: every pin that names it, the wires on those pins, the splices
 * they meet at and the branches they run through. Pins not joined to the rest
 * come with a line to the nearest pin that is, which is the wire still missing.
 */
import { netKey } from "./netgraph";
import { isWired } from "./netconnect";
import { netState } from "./nets";
import { namedNodes } from "./routing";
import { HEAD_H, PIN_H, portOffset } from "./schematic";
import type { SchemBox, Schematic } from "./schematic";
import type { HarnessDoc, Point } from "./types";

export interface NetHighlight {
  /** the net's name, as its list writes it */
  name: string;
  /** schematic: wires by id, boxes by name, and pins as `box:index` */
  wires: ReadonlySet<string>;
  boxes: ReadonlySet<string>;
  pins: ReadonlySet<string>;
  /** schematic: where a wire is still missing */
  missing: readonly { from: Point; to: Point }[];
  /** sheet: branches and nodes the net runs through */
  segments: ReadonlySet<string>;
  nodes: ReadonlySet<string>;
  /** sheet: connectors with a pin on the net that has no wire */
  openNodes: ReadonlySet<string>;
  /** sheet: rows of the cavity tables, by table */
  rows: ReadonlyMap<string, ReadonlySet<number>>;
}

/** The two places a wire could leave a pin from: the edges of its box, at its row. */
const edges = (box: SchemBox, pin: number): [Point, Point] => {
  const y = box.y + (pin >= 0 ? HEAD_H + pin * PIN_H + PIN_H / 2 : portOffset(box, -1));
  return [
    { x: box.x, y },
    { x: box.x + box.w, y },
  ];
};

/** The shortest line between two pins, edge to edge. */
function between(a: readonly Point[], b: readonly Point[]): { from: Point; to: Point; len: number } {
  let best = { from: a[0]!, to: b[0]!, len: Infinity };
  for (const from of a) {
    for (const to of b) {
      const len = Math.hypot(from.x - to.x, from.y - to.y);
      if (len < best.len) best = { from, to, len };
    }
  }
  return best;
}

export function netHighlight(doc: HarnessDoc, model: Schematic, name: string): NetHighlight | null {
  const state = netState(doc, name);
  if (!state) return null;
  const key = netKey(name);

  const wires = new Set<string>();
  const boxes = new Set<string>();
  const pins = new Set<string>();
  const segments = new Set<string>();
  const nodes = new Set<string>();
  const openNodes = new Set<string>();
  const rows = new Map<string, Set<number>>();
  const byName = namedNodes(doc);

  for (const wire of model.wires) {
    if (netKey(wire.net) !== key) continue;
    wires.add(wire.id);
    for (const seg of wire.segments) segments.add(seg);
    for (const port of [wire.from, wire.to]) {
      boxes.add(port.box);
      const node = byName.get(port.box);
      if (node) nodes.add(node.id);
    }
  }

  const portOf = (connector: string, cavity: string): { box: SchemBox; pin: number } | undefined => {
    const box = model.byName.get(connector);
    const pin = box?.pins.findIndex((p) => p.cavity === cavity) ?? -1;
    return box && pin >= 0 ? { box, pin } : undefined;
  };
  for (const pin of state.pins) {
    boxes.add(pin.connector);
    const port = portOf(pin.connector, pin.cavity);
    if (port) pins.add(`${port.box.id}:${port.pin}`);
    const node = byName.get(pin.connector);
    if (node) nodes.add(node.id);
    const { table } = pin.ct;
    const lit = rows.get(table.id) ?? new Set<number>();
    for (const row of pin.rows) lit.add(table.rows.indexOf(row));
    rows.set(table.id, lit);
  }

  // each group is tied to the nearest of those already reached, so the lines
  // are as few and as short as the wires that would do it
  const missing: { from: Point; to: Point }[] = [];
  const groups = state.islands.map((island) =>
    island.flatMap((pin) => {
      const port = portOf(pin.connector, pin.cavity);
      return port ? [edges(port.box, port.pin)] : [];
    }),
  );
  const reached = [...(groups.shift() ?? [])];
  while (groups.length) {
    let best: { from: Point; to: Point; len: number } | undefined;
    let next = 0;
    groups.forEach((group, i) => {
      for (const a of reached) {
        for (const b of group) {
          const line = between(a, b);
          if (!best || line.len < best.len) [best, next] = [line, i];
        }
      }
    });
    const [taken] = groups.splice(next, 1);
    reached.push(...(taken ?? []));
    if (best) missing.push({ from: best.from, to: best.to });
  }
  if (state.islands.length > 1) {
    for (const pin of state.pins) {
      const node = byName.get(pin.connector);
      if (node && !isWired(pin)) openNodes.add(node.id);
    }
  }
  return { name: state.net.name, wires, boxes, pins, missing, segments, nodes, openNodes, rows };
}

/** The net of a cavity as the schematic names it, or nothing. */
export const netOfPin = (model: Schematic, box: string, pin: number): string =>
  model.byName.get(box)?.pins[pin]?.net ?? "";
