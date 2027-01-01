/**
 * What people do to a drawing, as the screens call it. Everything is chosen
 * first, on the drawing somebody looks at, and done later: with the row numbers
 * and the names from back then, the way a menu or a dialog does it.
 */
import { deleteCable, renameCable, setGround, setWireCable } from "@/core/cables";
import { addLineNodes, spliceLine, wireLines, type LineNode } from "@/core/cansplice";
import { addEntry, removeEntry } from "@/core/catalog";
import { cavityTables, cell, isBlankCell } from "@/core/cavity";
import { writeCell, writeHeading } from "@/core/celledit";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { collapseTable } from "@/core/collapse";
import { setConnectorType } from "@/core/connectorpins";
import {
  cloneDoc,
  findNode,
  findSegment,
  findTable,
  isLineSplice,
  jointsOf,
  nextName,
  unmateConnector,
} from "@/core/doc";
import { secondWireRow } from "@/core/doublecrimp";
import { cavityTableFor } from "@/core/factories";
import { changeDefaults, setNetSize } from "@/core/filldefaults";
import { DEFAULT_FIND_OPTIONS, replaceAll } from "@/core/find";
import {
  addBend,
  addInline,
  connectNodes,
  mateConnectors,
  mergeNodes,
  moveNode,
  nextSpliceName,
  spliceNode,
  splitSegment,
} from "@/core/graphedit";
import { uid } from "@/core/ids";
import { placeOn } from "@/core/lineplace";
import { addSocket, deleteModule, moveModule, newModule, plugIn, unplug } from "@/core/modules";
import { movePin } from "@/core/movepin";
import { connectNet } from "@/core/netconnect";
import { addNet, assignNet, deleteNet, renameNet, setNetColor, setNetType } from "@/core/nets";
import { renameConnector } from "@/core/renameconnector";
import {
  clearRow,
  connectEnds,
  connectViaSplice,
  deleteFromSheet,
  disconnectWire,
  moveWireEnd,
} from "@/core/rewire";
import {
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  linkTable,
  moveTableRow,
} from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { buildWireList } from "@/core/wirelist";
import { setWireUnit } from "@/core/wiresize";
import { t } from "@/i18n";

export type Random = () => number;
export type Doing = (doc: HarnessDoc) => void;

/** The same numbers every time for the same seed. */
export function randomOf(seed: number): Random {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export const pick = <T>(random: Random, list: readonly T[]): T | undefined =>
  list[Math.floor(random() * list.length)];

/** A pin of the drawing, by its names and by where it is. */
function aPin(doc: HarnessDoc, random: Random, free?: boolean) {
  const pins = cavityTables(doc).flatMap((ct) =>
    ct.table.rows.flatMap((row, index) => {
      const cavity = cell(row, ct.cols.cavity);
      if (!cavity || (free !== undefined && isBlankCell(cell(row, ct.cols.dest)) !== free)) return [];
      return [
        { table: ct.table.id, row: index, owner: ct.owner, name: `${ct.owner}.${cavity}`, cols: ct.cols },
      ];
    }),
  );
  return pick(random, pins);
}

const aWire = (doc: HarnessDoc, random: Random): readonly [string, string] | undefined => {
  const wire = pick(random, buildWireList(doc));
  return wire && [wire.from, wire.to];
};

const connectors = (doc: HarnessDoc) => doc.nodes.filter((node) => node.kind === "connector" && node.name);
/** What a splice is connected to: a free pin for each joint, or a connector that has yet to be made. */
const aNode = (doc: HarnessDoc, random: Random, joints: readonly string[]): LineNode => {
  const free = joints.map(() => aPin(doc, random, true));
  const [connector, stub] = [random() < 0.2 ? "C9" : (free[0]?.owner ?? "C9"), pick(random, ["", "150"])!];
  return {
    connector,
    pins: Object.fromEntries(joints.map((joint, i) => [joint, free[i]?.name.split(".")[1] ?? `${i + 1}`])),
    stub,
  };
};
const COLORS = ["RD", "BK", "GN/YE", "-", "BU", ""];
const SIZES = ["0.5", "2", "18 AWG", "1.5 mm²", "-", ""];

/** Null when the drawing has nothing to do it to. */
type Operation = (doc: HarnessDoc, random: Random) => Doing | null;

const typed =
  (
    column: "color" | "section" | "func" | "length" | "termination" | "cable" | "net",
    texts: readonly string[],
  ): Operation =>
  (doc, random) => {
    const pin = aPin(doc, random);
    const col = pin?.cols[column];
    const text = pick(random, texts)!;
    return pin && col !== undefined ? (d) => void writeCell(d, pin.table, pin.row, col, text) : null;
  };

export const operations: Readonly<Record<string, Operation>> = {
  "wire two pins": (doc, random) => {
    const [a, b] = [aPin(doc, random, true), aPin(doc, random, true)];
    return a && b && a.table !== b.table ? (d) => void connectEnds(d, a.name, b.name) : null;
  },
  "wire a pin to a splice": (doc, random) => {
    const a = aPin(doc, random, true);
    const splice = pick(
      random,
      doc.nodes.filter((node) => node.style === "splice"),
    );
    return a && splice ? (d) => void connectEnds(d, a.name, splice.name) : null;
  },
  "move a wire": (doc, random) => {
    const wire = aWire(doc, random);
    const to = aPin(doc, random, true);
    const end = random() < 0.5 ? 0 : 1;
    return wire && to ? (d) => void moveWireEnd(d, wire, end, to.name) : null;
  },
  "take a wire out": (doc, random) => {
    const wire = aWire(doc, random);
    return wire ? (d) => void disconnectWire(d, wire) : null;
  },
  "join into a wire with a splice": (doc, random) => {
    const wire = aWire(doc, random);
    const from = aPin(doc, random, true);
    return wire && from ? (d) => void connectViaSplice(d, { kind: "new", from: from.name }, wire[0]) : null;
  },
  "put a splice into a wire": (doc, random) => {
    const segment = pick(random, doc.segments)?.id;
    const line = segment && pick(random, wireLines(doc, segment));
    const at = line && placeOn(doc, line, { segment, share: 0.1 + random() * 0.8 }, null);
    const nodes = random() < 0.6 ? [aNode(doc, random, ["1"])] : [];
    return at ? (d) => void spliceLine(d, t, at, line, nodes) : null;
  },
  "connect to a splice in a wire": (doc, random) => {
    const splice = pick(random, doc.nodes.filter(isLineSplice));
    const nodes = Array.from({ length: random() < 0.3 ? 2 : 1 }, () => aNode(doc, random, jointsOf(splice)));
    return splice ? (d) => void addLineNodes(d, t, splice.id, nodes) : null;
  },
  "delete a splice in a wire": (doc, random) => {
    const splice = pick(random, doc.nodes.filter(isLineSplice))?.id;
    return splice ? (d) => void deleteFromSheet(d, "node", splice) : null;
  },
  "type where a wire goes": (doc, random) => {
    const [a, b] = [aPin(doc, random), aPin(doc, random)];
    if (!a || !b || a.table === b.table || a.cols.destPin === undefined) return null;
    const [name, cavity] = b.name.split(".") as [string, string];
    return (d) => {
      writeCell(d, a.table, a.row, a.cols.dest, name);
      writeCell(d, a.table, a.row, a.cols.destPin!, cavity);
    };
  },
  "type only the To": (doc, random) => {
    const [a, b] = [aPin(doc, random), aPin(doc, random)];
    const text = random() < 0.2 ? "C9" : (b?.owner ?? "S1");
    return a ? (d) => void writeCell(d, a.table, a.row, a.cols.dest, text) : null;
  },
  "type only the PIN": (doc, random) => {
    const a = aPin(doc, random);
    const text = String(1 + Math.floor(random() * 7));
    return a?.cols.destPin !== undefined
      ? (d) => void writeCell(d, a.table, a.row, a.cols.destPin!, text)
      : null;
  },
  "clear a pin": (doc, random) => {
    const a = aPin(doc, random);
    return a ? (d) => clearRow(d, a.table, a.row) : null;
  },
  "move a pin": (doc, random) => {
    const [a, b] = [aPin(doc, random), aPin(doc, random)];
    return a && b ? (d) => void movePin(d, a.table, a.name.split(".")[1]!, b.name.split(".")[1]!) : null;
  },
  "crimp a second wire": (doc, random) => {
    const [a, b] = [aPin(doc, random, false), aPin(doc, random, true)];
    if (!a || !b) return null;
    const crimp = (d: HarnessDoc): boolean => {
      const at = secondWireRow(d, a.table, a.row);
      return !!at && connectEnds(d, a.name, b.name, undefined, at).ok;
    };
    // tried on a copy first, as the app does: a wire that cannot be made leaves no row behind
    return (d) => void (crimp(cloneDoc(d)) && crimp(d));
  },
  "type a colour": typed("color", COLORS),
  "type a size": typed("section", SIZES),
  "type what it is for": typed("func", ["fan", "pump", ""]),
  "type a length": typed("length", ["300", "1.2 m", ""]),
  "pick a termination": typed("termination", ["T-pin", "T-soc", ""]),
  "type a cable": typed("cable", ["W1", "W2", ""]),
  "type a net": typed("net", ["5V", "GND", "SIG", "CAN_H", ""]),
  "relabel a cavity": (doc, random) => {
    const a = aPin(doc, random);
    const text = String(1 + Math.floor(random() * 9));
    return a ? (d) => void writeCell(d, a.table, a.row, a.cols.cavity, text) : null;
  },
  "put a pin on a net": (doc, random) => {
    const a = aPin(doc, random);
    const net = pick(random, [...(doc.nets ?? []).map((n) => n.name), "NEW", ""])!;
    return a ? (d) => void assignNet(d, a.table, a.row, net) : null;
  },
  "put a wire in a cable": (doc, random) => {
    const wire = aWire(doc, random);
    const name = pick(random, ["W1", "W2", "W3", ""])!;
    return wire ? (d) => void setWireCable(d, wire, name) : null;
  },
  "insert a row": (doc, random) => {
    const a = aPin(doc, random);
    return a ? (d) => insertTableRow(d, a.table, a.row) : null;
  },
  "add a row": (doc, random) => {
    const table = pick(random, doc.tables)?.id;
    return table ? (d) => addTableRow(d, table) : null;
  },
  "delete a row": (doc, random) => {
    const table = pick(random, doc.tables);
    if (!table) return null;
    const row = Math.floor(random() * table.rows.length);
    const catalog = table.kind === "terminations";
    return (d) => {
      const live = findTable(d, table.id);
      if (live && catalog) removeEntry(d, live, row);
      else if (live) deleteTableRow(d, table.id, row);
    };
  },
  "move a row": (doc, random) => {
    const a = aPin(doc, random);
    const way = random() < 0.5 ? 1 : -1;
    return a ? (d) => moveTableRow(d, a.table, a.row, way) : null;
  },
  "insert a column": (doc, random) => {
    const table = pick(random, doc.tables);
    const at = Math.floor(random() * ((table?.head?.length ?? 1) + 1));
    const heading = pick(random, ["", "Remarks", "Wire type"])!;
    return table ? (d) => insertTableColumn(d, table.id, at, heading) : null;
  },
  "delete a column": (doc, random) => {
    const table = pick(random, doc.tables);
    const at = Math.floor(random() * (table?.head?.length ?? 1));
    return table ? (d) => void deleteTableColumn(d, table.id, at) : null;
  },
  "change a heading": (doc, random) => {
    const table = pick(random, doc.tables);
    const at = Math.floor(random() * (table?.head?.length ?? 1));
    const heading = pick(random, ["Net", "Remarks", "Colour", "PIN"])!;
    return table ? (d) => void writeHeading(d, table.id, at, heading) : null;
  },
  "import a table": (doc, random) => {
    const a = aPin(doc, random);
    if (!a) return null;
    const rows = findTable(doc, a.table)!;
    const text = [[...rows.head!], ...rows.rows.slice(1).map((row) => [...row])];
    return (d) => void importTableRows(d, a.table, text);
  },
  "add a connector": (doc) => {
    const name = nextName(doc, "C");
    return (d) => {
      const node = {
        id: uid("n"),
        x: 900,
        y: 900,
        kind: "connector" as const,
        name,
        style: "plug",
        refs: "",
      };
      d.nodes.push(node);
      const table = cavityTableFor(t, node, "mm2");
      table.rows = ["1", "2", "3"].map((pin) => table.head!.map((_, col) => (col === 0 ? pin : "")));
      d.tables.push(table);
    };
  },
  "rename a connector": (doc, random) => {
    const node = pick(random, connectors(doc))?.id;
    const name = pick(random, ["C7", "C8", "C1", "ECU"])!;
    return node ? (d) => void renameConnector(d, node, name) : null;
  },
  "delete a connector": (doc, random) => {
    const node = pick(random, connectors(doc))?.id;
    return node ? (d) => void deleteFromSheet(d, "node", node) : null;
  },
  "delete a table": (doc, random) => {
    const table = pick(random, doc.tables)?.id;
    return table ? (d) => void deleteFromSheet(d, "table", table) : null;
  },
  "set a type": (doc, random) => {
    const table = pick(random, cavityTables(doc))?.table.id;
    const type = pick(random, ["m12-a5-f", "m12-a5-m", ""])!;
    return table ? (d) => void setConnectorType(d, table, type, true) : null;
  },
  "make it a splice": (doc, random) => {
    const node = pick(random, connectors(doc))?.id;
    return node ? (d) => void spliceNode(d, node) : null;
  },
  "add a splice": (doc) => {
    const name = nextSpliceName(doc);
    return (d) =>
      void d.nodes.push({ id: uid("n"), x: 700, y: 700, kind: "connector", name, style: "splice", refs: "" });
  },
  "link a table": (doc, random) => {
    const table = pick(random, cavityTables(doc))?.table.id;
    const node = random() < 0.3 ? undefined : pick(random, connectors(doc))?.id;
    return table ? (d) => void linkTable(d, table, node) : null;
  },
  "stop tracking a table": (doc, random) => {
    const table = pick(random, doc.tables)?.id;
    return (d) => {
      const live = findTable(d, table ?? "");
      if (live?.autoLink === false) delete live.autoLink;
      else if (live) live.autoLink = false;
    };
  },
  "mate two connectors": (doc, random) => {
    const [a, b] = [pick(random, connectors(doc))?.id, pick(random, connectors(doc))?.id];
    return a && b && a !== b ? (d) => void mateConnectors(d, a, b) : null;
  },
  "take a mate apart": (doc, random) => {
    const node = pick(
      random,
      doc.nodes.filter((n) => n.mate),
    )?.id;
    return node ? (d) => void unmateConnector(d, node) : null;
  },
  "draw a branch": (doc, random) => {
    const [a, b] = [pick(random, doc.nodes)?.id, pick(random, doc.nodes)?.id];
    return a && b && a !== b ? (d) => void (findNode(d, a) && findNode(d, b) && connectNodes(d, a, b)) : null;
  },
  "split a branch": (doc, random) => {
    const id = pick(random, doc.segments)?.id;
    return (d) => {
      const segment = findSegment(d, id ?? "");
      if (segment) splitSegment(d, segment, 0.4);
    };
  },
  "bend a branch": (doc, random) => {
    const id = pick(random, doc.segments)?.id;
    return (d) => {
      const segment = findSegment(d, id ?? "");
      if (segment) addBend(d, segment, { x: 40, y: 60 });
    };
  },
  "delete a branch": (doc, random) => {
    const id = pick(random, doc.segments)?.id;
    return id ? (d) => void deleteFromSheet(d, "segment", id) : null;
  },
  "merge two nodes": (doc, random) => {
    const [a, b] = [pick(random, doc.nodes)?.id, pick(random, doc.nodes)?.id];
    return a && b && a !== b ? (d) => void mergeNodes(d, [a, b], a) : null;
  },
  "write on a branch": (doc, random) => {
    const id = pick(random, doc.segments)?.id;
    return (d) => {
      if (id && findSegment(d, id)) addInline(d, id, 0.3, "tape");
    };
  },
  "measure a branch": (doc, random) => {
    const id = pick(random, doc.segments)?.id;
    return (d) => {
      const segment = findSegment(d, id ?? "");
      if (segment) segment.len = `${100 + Math.floor(random() * 9) * 50} mm`;
    };
  },
  "drag a connector": (doc, random) => {
    const id = pick(random, doc.nodes)?.id;
    const to = { x: Math.floor(random() * 50) * 20, y: Math.floor(random() * 50) * 20 };
    return id ? (d) => moveNode(d, id, to) : null;
  },
  "fold a table": (doc, random) => {
    const id = pick(random, doc.tables)?.id;
    return (d) => {
      const table = findTable(d, id ?? "");
      if (table && !table.collapsed) collapseTable(d, table);
    };
  },
  "drag a box in the schematic": (doc, random) => {
    const name = pick(random, connectors(doc))?.name;
    const to = { x: Math.floor(random() * 900), y: Math.floor(random() * 900) };
    return name ? (d) => void ((d.schematic ??= {})[name] = to) : null;
  },
  "draw to scale": () => (d) => {
    d.scale = { on: !d.scale?.on, mmPerSquare: 10 };
  },
  "add a net": (_doc, random) => {
    const name = pick(random, ["CAN_H", "CAN_L", "12V"])!;
    return (d) => void addNet(d, name, "BU");
  },
  "rename a net": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    const name = pick(random, ["PWR", "0V", "SIG"])!;
    return net ? (d) => void renameNet(d, net, name) : null;
  },
  "colour a net": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    const color = pick(random, ["OG", "VT", "RD"])!;
    return net ? (d) => setNetColor(d, net, color) : null;
  },
  "size a net": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    const size = pick(random, ["6", ""])!;
    return net ? (d) => setNetSize(d, net, size) : null;
  },
  "say what a net is": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    return net ? (d) => setNetType(d, net, "SIGNAL") : null;
  },
  "join a net": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    return net ? (d) => void connectNet(d, net) : null;
  },
  "delete a net": (doc, random) => {
    const net = pick(random, doc.nets ?? [])?.name;
    return net ? (d) => deleteNet(d, net) : null;
  },
  "rename a cable": (doc, random) => {
    const cable = pick(random, doc.cables ?? [])?.name;
    return cable ? (d) => void renameCable(d, cable, "W7") : null;
  },
  "ground a shield": (doc, random) => {
    const cable = pick(random, doc.cables ?? [])?.name;
    const end = pick(random, connectors(doc))?.name;
    return cable && end ? (d) => setGround(d, cable, end, "shell") : null;
  },
  "delete a cable": (doc, random) => {
    const cable = pick(random, doc.cables ?? [])?.name;
    return cable ? (d) => deleteCable(d, cable) : null;
  },
  "switch the unit": (doc) => (d) => void setWireUnit(d, doc.wireUnit === "awg" ? "mm2" : "awg"),
  "change the defaults": (_doc, random) => {
    const [color, size] = [pick(random, COLORS)!, pick(random, ["0.5", "2", ""])!];
    return (d) => changeDefaults(d, { color, size });
  },
  "add a termination": (_doc, random) => {
    const name = pick(random, ["T-new", "T-old"])!;
    return (d) => {
      const table = d.tables.find((x) => x.kind === "terminations");
      if (table) addEntry(table, { name });
    };
  },
  "rename a termination": (doc, random) => {
    const table = doc.tables.find((x) => x.kind === "terminations");
    const row = Math.floor(random() * (table?.rows.length ?? 0));
    return table ? (d) => void writeCell(d, table.id, row, 0, "T-re") : null;
  },
  "add a module": () => (d) => {
    const module = newModule("Dash");
    addSocket(module, "", 2);
    d.modules = [...(d.modules ?? []), module];
  },
  "plug into a module": (doc, random) => {
    const node = pick(random, connectors(doc))?.id;
    const module = pick(random, doc.modules ?? []);
    const socket = pick(random, module?.sockets ?? [])?.id;
    return node && module && socket ? (d) => void plugIn(d, node, module.id, socket) : null;
  },
  "unplug from a module": (doc, random) => {
    const node = pick(random, doc.modules?.flatMap((m) => m.sockets.flatMap((s) => s.node ?? [])) ?? []);
    return node ? (d) => void unplug(d, node, true) : null;
  },
  "drag a module": (doc, random) => {
    const id = pick(random, doc.modules ?? [])?.id;
    const x = Math.floor(random() * 2000);
    return id ? (d) => moveModule(d, id, { x, y: 0 }) : null;
  },
  "delete a module": (doc, random) => {
    const id = pick(random, doc.modules ?? [])?.id;
    return id ? (d) => deleteModule(d, id) : null;
  },
  "copy and paste": (doc, random) => {
    const node = pick(random, connectors(doc));
    const table = doc.tables.find((x) => x.node === node?.id);
    if (!node || !table) return null;
    const clip = copySelection(doc, [
      { type: "node", id: node.id },
      { type: "table", id: table.id },
    ]);
    return (d) => void pasteClipping(d, clip, { x: 400, y: 1200 }, true);
  },
  "find and replace": (_doc, random) => {
    const [from, to] = pick(random, [
      ["C2", "C12"],
      ["RD", "OG"],
      ["GND", "0V"],
    ] as const)!;
    return (d) => void replaceAll(d, from, to, DEFAULT_FIND_OPTIONS);
  },
  "write on the sheet": (_doc, random) => {
    const text = String(Math.floor(random() * 1000));
    return (d) => void (d.meta.description = text);
  },
  "write a note": (doc, random) => {
    const table = doc.tables.find((x) => /^notes?\b/i.test(x.title ?? ""));
    const row = Math.floor(random() * (table?.rows.length ?? 0));
    const text = `see ${Math.floor(random() * 99)}`;
    return table ? (d) => void writeCell(d, table.id, row, 1, text) : null;
  },
};
