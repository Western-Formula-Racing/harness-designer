/**
 * What people do, as the screens do it: the functions of `src/core`, called with what
 * a menu, an editor or a drag has in its hand. That is an id, a name or the number of
 * a row, read when it was opened and used when it is committed.
 */
import { autoLinkAll } from "@/core/autolink";
import {
  addCable,
  addCableColumn,
  adoptCables,
  deleteCable,
  findCable,
  renameCable,
  setGround,
  setWireCable,
} from "@/core/cables";
import { addLineNodes, canPins, canTrunks, spliceLine, wireLines, type LineNode } from "@/core/cansplice";
import {
  addEntry,
  catalogOf,
  fitCavityRows,
  housingCavities,
  isCatalog,
  removeEntry,
  unassignEntry,
} from "@/core/catalog";
import {
  cavityTables,
  cell,
  destLabel,
  isFreeRow,
  setCell,
  tableColumns,
  type CavityTable,
} from "@/core/cavity";
import { writeCell, writeHeading } from "@/core/celledit";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { collapseTable, expandTable } from "@/core/collapse";
import { applyConfig, makeConfig } from "@/core/config";
import { setConnectorType } from "@/core/connectorpins";
import {
  findNode,
  findSegment,
  findTable,
  isCanSplice,
  isSpliceNode,
  WIRE_SPLICE,
  tableForNode,
  titleProblem,
  unmateConnector,
} from "@/core/doc";
import { secondWireRow } from "@/core/doublecrimp";
import { setColorExempt } from "@/core/exempt";
import { cavityTableFor, notesTable } from "@/core/factories";
import { changeDefaults, resetNetSize, setNetSize } from "@/core/filldefaults";
import { DEFAULT_FIND_OPTIONS, findAll, replaceAll, replaceAt } from "@/core/find";
import {
  addBend,
  addInline,
  connectNodes,
  createJunction,
  deleteEntity,
  mateConnectors,
  mergeNodes,
  moveNode,
  spliceNode,
  splitSegment,
} from "@/core/graphedit";
import { uid } from "@/core/ids";
import { placeOn } from "@/core/lineplace";
import { canMate, copyPins, mateName } from "@/core/mates";
import {
  addSocket,
  applyPinList,
  fillFromModule,
  findModule,
  findSocket,
  fits,
  moveModule,
  newModule,
  pluggedInto,
  plugIn,
  setPin,
  turnModule,
  unplug,
} from "@/core/modules";
import { movePin } from "@/core/movepin";
import { connectNet } from "@/core/netconnect";
import {
  addNet,
  addNetColumn,
  adoptNets,
  assignNet,
  deleteNet,
  findNet,
  renameNet,
  resetOverrides,
  setNetColor,
  setNetType,
} from "@/core/nets";
import { renameConnector } from "@/core/renameconnector";
import {
  connectEnds,
  connectViaSplice,
  deleteConnector,
  deleteFromSheet,
  disconnectWire,
  moveWireEnd,
  clearRow,
} from "@/core/rewire";
import { swingNode } from "@/core/scale";
import {
  addTableRow,
  canDeleteColumn,
  canDeleteRow,
  deleteTableColumn,
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  linkTable,
  moveTableRow,
} from "@/core/tableops";
import type { HarnessDoc, HNode, NetJoin, Table } from "@/core/types";
import { setWireColor } from "@/core/wirecolor";
import { addLengthColumn } from "@/core/wirelengths";
import { setWireUnit, wireUnitOf } from "@/core/wiresize";
import { takeSuggestions, suggestedWires } from "@/core/wiresuggest";
import { t } from "@/i18n";
import type { Mutate } from "./driver";
import { markColumn } from "./marks";
import type { Rand } from "./random";

/** An operation somebody is about to do: chosen, and not done yet. */
export interface Plan {
  /** what it is, for a person to read */
  words: string;
  commit: Mutate;
  /** the editor holds the array of its row, and not a number */
  anchored?: boolean;
  /** a drag: what the drawing is given on the way, before it is let go */
  drag?: Mutate;
}

export interface Op {
  name: string;
  /**
   * There is no moment between choosing and doing, or it is about the drawing as it is by
   * then: the names of new things are only picked as it is done, and wiring a net asks again
   * when something has changed. So nobody was looking at anything that could change.
   */
  instant?: boolean;
  /** null when the drawing has nothing to do it to */
  plan(doc: HarnessDoc, r: Rand): Plan | null;
}

const COLOURS = ["red", "blue", "orange", "violet", "grey", "red/white", "pink"];
const TYPES = ["microfit-4", "microfit-6", "microfit-1x3", "microfit-1x3m", "dtm-4s", "microfit-1x6", ""];

/* ------------------------------ choosing something ------------------------------ */

interface Pin {
  table: string;
  row: number;
  /** `ECU.3` */
  end: string;
  goes: string;
  ct: CavityTable;
}

const pins = (doc: HarnessDoc): Pin[] =>
  cavityTables(doc).flatMap((ct) =>
    ct.table.rows.flatMap((cells, row) => {
      const cavity = cell(cells, ct.cols.cavity);
      return cavity
        ? [{ table: ct.table.id, row, end: `${ct.owner}.${cavity}`, goes: destLabel(cells, ct.cols), ct }]
        : [];
    }),
  );

const free = (pin: Pin): boolean => isFreeRow(pin.ct.table.rows[pin.row]!, pin.ct.cols);
const wired = (doc: HarnessDoc): Pin[] => pins(doc).filter((pin) => !free(pin));
const named = (doc: HarnessDoc): HNode[] => doc.nodes.filter((n) => n.name.trim());
const connectors = (doc: HarnessDoc): HNode[] =>
  named(doc).filter((n) => n.kind === "connector" && !isSpliceNode(n));
const splices = (doc: HarnessDoc): HNode[] => named(doc).filter((n) => n.style === "splice");
const pinTables = (doc: HarnessDoc): Table[] => cavityTables(doc).map((ct) => ct.table);
const plainTables = (doc: HarnessDoc): Table[] => doc.tables.filter((table) => table.kind === "table");
const called = (table: Table): string => table.title || table.id;
const inRow = (pin: Pin): string => `${pin.end} (row ${pin.row + 1})`;

/** A name nobody has, made from a few letters so that two people may well pick the same. */
const newName = (r: Rand, prefix: string): string => `${prefix}${r.below(4) + 1}`;

/** An operation on one thing out of a list: chosen now, or null when the list is empty. */
const on =
  <T>(
    list: (doc: HarnessDoc) => readonly T[],
    plan: (it: T, doc: HarnessDoc, r: Rand) => Plan | null,
  ): Op["plan"] =>
  (doc, r) => {
    const it = r.pick(list(doc));
    return it === undefined ? null : plan(it, doc, r);
  };

/** Typing into one cell of a pin table, in the editor that opens over it. */
const typing = (
  column: (cols: CavityTable["cols"]) => number | undefined,
  value: (r: Rand, doc: HarnessDoc, pin: Pin) => string | undefined,
  what: string,
  from: (doc: HarnessDoc) => Pin[] = pins,
): Op["plan"] =>
  on(from, (pin, doc, r) => {
    const col = column(pin.ct.cols);
    const text = value(r, doc, pin);
    if (col === undefined || text === undefined) return null;
    const cells = pin.ct.table.rows[pin.row]!;
    const words = `${pin.end}: type '${text}' as its ${what}`;
    if (r.chance(0.5)) {
      return {
        words: `${words} (row held)`,
        anchored: true,
        commit: (d) => {
          const row = findTable(d, pin.table)?.rows.indexOf(cells) ?? -1;
          if (row >= 0) writeCell(d, pin.table, row, col, text);
        },
      };
    }
    return {
      words: `${words} (row ${pin.row + 1})`,
      commit: (d) => void writeCell(d, pin.table, pin.row, col, text),
    };
  });

/** A pin of another connector for a wire to go to. */
const other = (
  doc: HarnessDoc,
  r: Rand,
  from: string,
  want: (pin: Pin) => boolean = free,
): Pin | undefined => {
  const own = from.split(".")[0]!;
  return r.pick(pins(doc).filter((pin) => pin.end.split(".")[0] !== own && want(pin)));
};

const op = (name: string, plan: Op["plan"], instant = false): Op => ({
  name,
  plan,
  ...(instant ? { instant } : {}),
});

/* ------------------------------ wires ------------------------------ */

const wires: Op[] = [
  op(
    "draw a wire",
    on(
      (doc) => pins(doc).filter(free),
      (pin, doc, r) => {
        const to = other(doc, r, pin.end);
        return to
          ? { words: `wire ${pin.end} to ${to.end}`, commit: (d) => void connectEnds(d, pin.end, to.end) }
          : null;
      },
    ),
  ),
  op(
    "pick a pin under To",
    on(
      (doc) => pins(doc).filter(free),
      (pin, doc, r) => {
        const to = other(doc, r, pin.end);
        return to
          ? {
              words: `wire ${inRow(pin)} to ${to.end}`,
              commit: (d) =>
                void connectEnds(d, pin.end, to.end, "start", { tableId: pin.table, row: pin.row }),
            }
          : null;
      },
    ),
  ),
  op(
    "wire a pin to a splice",
    on(
      (doc) => pins(doc).filter(free),
      (pin, doc, r) => {
        const splice = r.pick(splices(doc));
        return splice
          ? {
              words: `wire ${pin.end} to splice ${splice.name}`,
              commit: (d) => void connectEnds(d, pin.end, splice.name),
            }
          : null;
      },
    ),
  ),
  op(
    "move the end of a wire",
    on(wired, (pin, doc, r) => {
      const to = other(doc, r, pin.goes);
      const moving = r.chance(0.5) ? 0 : 1;
      const prefer = r.chance(0.5) ? "start" : undefined;
      return to
        ? {
            words: `move end ${moving ? pin.goes : pin.end} of ${pin.end} - ${pin.goes} to ${to.end}`,
            commit: (d) => void moveWireEnd(d, [pin.end, pin.goes], moving, to.end, prefer),
          }
        : null;
    }),
  ),
  op(
    "take a wire out",
    on(wired, (pin) => ({
      words: `disconnect ${pin.end} from ${pin.goes}`,
      commit: (d) => void disconnectWire(d, [pin.end, pin.goes]),
    })),
  ),
  op(
    "join two wires at a new splice",
    on(
      (doc) => pins(doc).filter(free),
      (pin, doc, r) => {
        const to = other(doc, r, pin.end);
        return to
          ? {
              words: `wire ${pin.end} to ${to.end} through a new splice`,
              commit: (d) => void connectViaSplice(d, { kind: "new", from: pin.end }, to.end),
            }
          : null;
      },
    ),
    true,
  ),
  op(
    "move a wire through a new splice",
    on(wired, (pin, doc, r) => {
      const to = other(doc, r, pin.end);
      return to
        ? {
            words: `move ${pin.end} - ${pin.goes} to ${to.end} through a new splice`,
            commit: (d) =>
              void connectViaSplice(d, { kind: "move", ends: [pin.end, pin.goes], moving: 1 }, to.end),
          }
        : null;
    }),
    true,
  ),
  op(
    "put a second wire in a pin",
    on(wired, (pin, doc, r) => {
      const to = other(doc, r, pin.end);
      return to
        ? {
            words: `second wire in ${inRow(pin)}, to ${to.end}`,
            commit: (d) => {
              const run = (doc: HarnessDoc): boolean => {
                const at = secondWireRow(doc, pin.table, pin.row);
                return !!at && connectEnds(doc, pin.end, to.end, "start", at).ok;
              };
              // the list of pins tries it on a copy first, and says so when it cannot be done
              if (run(structuredClone(d))) run(d);
            },
          }
        : null;
    }),
  ),
  op(
    "take the suggested wires",
    on(
      (doc) => [...suggestedWires(doc).keys()],
      (id) => ({
        words: `take the suggestions of table ${id}`,
        commit: (d) => void takeSuggestions(d, id),
      }),
    ),
  ),
  op(
    "link everything",
    () => ({ words: "bring both ends of every wire in step", commit: (d) => void autoLinkAll(d) }),
    true,
  ),
  op(
    "colour a wire",
    on(wired, (pin, _doc, r) => {
      const colour = r.pick(COLOURS)!;
      return {
        words: `colour ${pin.end} - ${pin.goes} ${colour}`,
        commit: (d) => void setWireColor(d, [pin.end, pin.goes], colour),
      };
    }),
  ),
];

/* ------------------------------ cells and rows ------------------------------ */

const cells: Op[] = [
  op(
    "type a whole destination",
    typing(
      (c) => c.dest,
      (r, doc, pin) => other(doc, r, pin.end)?.end,
      "To",
    ),
  ),
  op(
    "type a connector",
    typing(
      (c) => c.dest,
      (r, doc) => r.pick(named(doc))?.name,
      "To",
    ),
  ),
  op(
    "type a pin number",
    typing(
      (c) => c.destPin,
      (r) => String(r.below(6) + 1),
      "PIN",
      (doc) => {
        const wires_ = pins(doc).filter((pin) => cell(pin.ct.table.rows[pin.row], pin.ct.cols.dest));
        return wires_.length ? wires_ : pins(doc);
      },
    ),
  ),
  op(
    "empty a destination",
    typing(
      (c) => c.dest,
      () => "",
      "To",
      wired,
    ),
  ),
  op(
    "type a dash as destination",
    typing(
      (c) => c.dest,
      () => "—",
      "To",
    ),
  ),
  op(
    "type a colour",
    typing(
      (c) => c.color,
      (r) => r.pick(COLOURS),
      "colour",
    ),
  ),
  op(
    "type a size",
    typing(
      (c) => c.section,
      (r) => r.pick(["0.5", "1.5", "2.5", "20"]),
      "size",
    ),
  ),
  op(
    "type a length",
    typing(
      (c) => c.length,
      (r) => r.pick(["450", "1200", ""]),
      "length",
    ),
  ),
  op(
    "type a wire type",
    typing(
      (c) => c.type,
      (r) => r.pick(["TXL", "GXL"]),
      "wire type",
    ),
  ),
  op(
    "type a net",
    typing(
      (c) => c.net,
      (r, doc) => r.pick([...(doc.nets ?? []).map((n) => n.name), "NEW"]),
      "net",
    ),
  ),
  op(
    "type a cable",
    typing(
      (c) => c.cable,
      (r, doc) => r.pick([...(doc.cables ?? []).map((c) => c.name), "NEW"]),
      "cable",
    ),
  ),
  op(
    "type a cavity",
    typing(
      (c) => c.cavity,
      (r) => String(r.below(12) + 1),
      "cavity",
    ),
  ),
  op(
    "type a contact",
    typing(
      (c) => c.termination,
      (r, doc) => r.pick((catalogOf(doc, "terminations")?.rows ?? []).map((row) => row[0]!)),
      "contact",
    ),
  ),
  op(
    "type a note",
    on(plainTables, (table, _doc, r) => {
      const col = (table.head ?? []).findIndex((h) => /^(notes?|function|qty)$/i.test(h));
      const row = r.below(table.rows.length);
      const text = r.pick(["heat shrink", "twist", ""])!;
      return col < 0
        ? null
        : {
            words: `${called(table)} row ${row + 1}: type '${text}' under ${table.head![col]}`,
            commit: (d) => void writeCell(d, table.id, row, col, text),
          };
    }),
  ),
  op(
    "empty a row",
    on(wired, (pin) => ({ words: `empty ${inRow(pin)}`, commit: (d) => clearRow(d, pin.table, pin.row) })),
  ),
  op(
    "add a row",
    on(plainTables, (table) => ({
      words: `add a row to ${called(table)}`,
      commit: (d) => addTableRow(d, table.id),
    })),
  ),
  op(
    "insert a row",
    on(plainTables, (table, _doc, r) => {
      const at = r.below(table.rows.length + 1);
      return {
        words: `insert a row in ${called(table)} before row ${at + 1}`,
        commit: (d) => insertTableRow(d, table.id, at),
      };
    }),
  ),
  op(
    "delete a row",
    on(
      (doc) =>
        plainTables(doc).flatMap((table) =>
          table.rows.map((_, row) => ({ table, row })).filter((x) => canDeleteRow(x.table, x.row)),
        ),
      ({ table, row }) => ({
        words: `delete row ${row + 1} of ${called(table)}`,
        commit: (d) => deleteTableRow(d, table.id, row),
      }),
    ),
  ),
  op(
    "move a row",
    on(plainTables, (table, _doc, r) => {
      const from = r.below(table.rows.length);
      const by = r.chance(0.5) ? 1 : -1;
      return {
        words: `move row ${from + 1} of ${called(table)} ${by > 0 ? "down" : "up"}`,
        commit: (d) => moveTableRow(d, table.id, from, by),
      };
    }),
  ),
  op(
    "move a pin",
    on(pins, (pin, _doc, r) => {
      const from = pin.end.split(".").pop()!;
      const to = r.pick(
        pin.ct.table.rows.map((row) => cell(row, pin.ct.cols.cavity)).filter((c) => c && c !== from),
      );
      return to
        ? {
            words: `move what is on ${pin.end} to pin ${to}`,
            commit: (d) => void movePin(d, pin.table, from, to),
          }
        : null;
    }),
  ),
  op(
    "insert a column",
    on(plainTables, (table, _doc, r) => {
      const at = r.below((table.head?.length ?? 0) + 1);
      return {
        words: `insert a column in ${called(table)} at ${at + 1}`,
        commit: (d) => insertTableColumn(d, table.id, at, "Extra"),
      };
    }),
  ),
  op(
    "delete a column",
    on(plainTables, (table, _doc, r) => {
      const mark = markColumn(table);
      const at = r.below(table.head?.length ?? 0);
      if (at === mark || !canDeleteColumn(table, at)) return null;
      return {
        words: `delete column '${table.head?.[at]}' of ${called(table)}`,
        commit: (d) => void deleteTableColumn(d, table.id, at),
      };
    }),
  ),
  op(
    "type a heading",
    on(plainTables, (table, _doc, r) => {
      const at = r.below(table.head?.length ?? 0);
      const text = r.pick(["Remarks", "Colour", "Length", "Function"])!;
      if (at === markColumn(table)) return null;
      return {
        words: `head column ${at + 1} of ${called(table)} '${text}'`,
        commit: (d) => void writeHeading(d, table.id, at, text),
      };
    }),
  ),
  op(
    "type a title",
    on(plainTables, (table, _doc, r) => {
      const title = nodeName(table, r);
      return {
        words: `call table ${called(table)} '${title}'`,
        commit: (d) => {
          const target = findTable(d, table.id);
          if (target && !titleProblem(d, target, title)) target.title = title;
        },
      };
    }),
  ),
  op(
    "import a CSV",
    on(plainTables, (table, _doc, r) => {
      // out to a spreadsheet, one line changed and one swapped, and in again
      const rows = [[...(table.head ?? [])], ...table.rows.map((row) => [...row])];
      const { color, dest } = tableColumns(table);
      const line = rows[1 + r.below(table.rows.length)]!;
      if (color !== undefined) line[color] = r.pick(COLOURS)!;
      if (dest !== undefined && r.chance(0.3)) line[dest] = "";
      if (rows.length > 3) [rows[1], rows[2]] = [rows[2]!, rows[1]!];
      return {
        words: `import a CSV into ${called(table)}`,
        commit: (d) => void importTableRows(d, table.id, rows),
      };
    }),
  ),
];

const nodeName = (table: Table, r: Rand): string => {
  const word = /^[A-Za-z0-9_+-]+/.exec(table.title ?? "")?.[0] ?? "T";
  return r.chance(0.7) ? `${word} ${r.pick(["front", "rear"])}` : newName(r, "T");
};

/* ------------------------------ connectors and the sheet ------------------------------ */

const sheet: Op[] = [
  op(
    "add a connector",
    (_doc, r) => {
      const at = { x: r.below(80) * 10, y: r.below(80) * 10 };
      return {
        words: "add a connector",
        commit: (d) => {
          const taken = new Set([...d.nodes.map((n) => n.name), ...d.tables.map((x) => x.title ?? "")]);
          let n = 1;
          while (taken.has(`C${n}`)) n++;
          const node: HNode = {
            id: uid("n"),
            ...at,
            kind: "connector",
            name: `C${n}`,
            style: "plug",
            refs: "",
          };
          d.nodes.push(node);
          d.tables.push(cavityTableFor(t, node, d.wireUnit));
        },
      };
    },
    true,
  ),
  op(
    "add the other half",
    on(
      (doc) => connectors(doc).filter((n) => !n.mate && canMate(doc, n.id)),
      (own) => ({
        words: `add the other half of ${own.name}`,
        commit: (d) => {
          const from = tableForNode(d, own.id);
          const node: HNode = {
            id: uid("n"),
            x: own.x + 60,
            y: own.y,
            kind: "connector",
            name: mateName(d, own.name),
            style: own.style,
            refs: "",
          };
          d.nodes.push(node);
          mateConnectors(d, own.id, node.id);
          if (!from) return;
          const table = cavityTableFor(t, node, d.wireUnit);
          copyPins(from, table);
          d.tables.push(table);
        },
      }),
    ),
    true,
  ),
  op(
    "rename a connector",
    on(named, (node, _doc, r) => {
      const name = r.chance(0.3) ? newName(r, "C") : newName(r, `${node.name.slice(0, 2)}X`);
      return {
        words: `rename ${node.name} to ${name}`,
        commit: (d) => void renameConnector(d, node.id, name),
      };
    }),
  ),
  op(
    "set a connector type",
    on(pinTables, (table, _doc, r) => {
      const type = r.pick(TYPES)!;
      const rename = r.chance(0.3);
      return {
        words: `make ${called(table)} a ${type || "connector of no type"}${rename ? ", renaming its pins" : ""}`,
        commit: (d) => void setConnectorType(d, table.id, type, rename),
      };
    }),
  ),
  op(
    "delete a connector and its table",
    on(named, (node) => ({
      words: `delete ${node.name} with its table`,
      commit: (d) => void deleteConnector(d, node.name, node.id),
    })),
  ),
  op(
    "delete a node from the sheet",
    on(
      (doc) => doc.nodes,
      (node) => ({
        words: `delete node ${node.name || node.id} from the sheet`,
        commit: (d) => void deleteFromSheet(d, "node", node.id),
      }),
    ),
  ),
  op(
    "delete a table",
    on(
      (doc) => doc.tables.filter((x) => !isCatalog(x)),
      (table) => ({
        words: `delete table ${called(table)}`,
        commit: (d) => void deleteFromSheet(d, "table", table.id),
      }),
    ),
  ),
  op(
    "make a node a splice",
    on(
      (doc) => doc.nodes.filter((n) => !isSpliceNode(n)),
      (node) => ({
        words: `make ${node.name || node.id} a splice`,
        commit: (d) => void spliceNode(d, node.id),
      }),
    ),
    true,
  ),
  op(
    "give a table to another connector",
    on(pinTables, (table, doc, r) => {
      const node = r.chance(0.4)
        ? undefined
        : r.pick(connectors(doc).filter((n) => !tableForNode(doc, n.id)));
      return {
        words: `give table ${called(table)} to ${node ? node.name : "no connector"}`,
        commit: (d) => void linkTable(d, table.id, node?.id),
      };
    }),
  ),
  op(
    "switch tracking of a table",
    on(pinTables, (table) => ({
      words: `switch tracking of ${called(table)}`,
      commit: (d) => {
        const target = findTable(d, table.id);
        if (!target) return;
        if (table.autoLink !== false) target.autoLink = false;
        else delete target.autoLink;
      },
    })),
  ),
  op(
    "mate two connectors",
    on(
      (doc) => connectors(doc).filter((n) => canMate(doc, n.id)),
      (a, doc, r) => {
        const b = r.pick(connectors(doc).filter((n) => n.id !== a.id && canMate(doc, n.id)));
        return b
          ? { words: `mate ${a.name} with ${b.name}`, commit: (d) => void mateConnectors(d, a.id, b.id) }
          : null;
      },
    ),
  ),
  op(
    "unmate a connector",
    on(
      (doc) => doc.nodes.filter((n) => n.mate),
      (node) => ({
        words: `unmate ${node.name}`,
        commit: (d) => void unmateConnector(d, node.id),
      }),
    ),
  ),
  op(
    "fold or open a table",
    on(pinTables, (table) => ({
      words: `${table.collapsed ? "open" : "fold"} table ${called(table)}`,
      commit: (d) => {
        const target = findTable(d, table.id);
        if (target) (table.collapsed ? expandTable : collapseTable)(d, target);
      },
    })),
  ),
  op(
    "turn a connector",
    on(connectors, (node, _doc, r) => {
      const facing = r.pick(["up", "down", "left", "right"] as const)!;
      return {
        words: `turn ${node.name} ${facing}`,
        commit: (d) => {
          const target = findNode(d, node.id);
          if (target) target.facing = facing;
        },
      };
    }),
  ),
  op(
    "drag a node",
    on(
      (doc) => doc.nodes,
      (node, _doc, r) => {
        const to = { x: node.x + (r.below(20) - 10) * 10, y: node.y + (r.below(20) + 1) * 10 };
        const go =
          (part: number): Mutate =>
          (d) => {
            const at = { x: node.x + (to.x - node.x) * part, y: node.y + (to.y - node.y) * part };
            if (d.scale?.on) swingNode(d, node.id, at);
            else moveNode(d, node.id, at);
          };
        return { words: `drag ${node.name || node.id} to ${to.x}, ${to.y}`, drag: go(0.5), commit: go(1) };
      },
    ),
  ),
  op(
    "drag a table",
    on(
      (doc) => doc.tables,
      (table, _doc, r) => {
        const by = (r.below(20) + 1) * 10;
        const go =
          (part: number): Mutate =>
          (d) => {
            const target = findTable(d, table.id);
            if (target) Object.assign(target, { x: table.x + by * part, y: table.y + by * part });
          };
        return { words: `drag table ${called(table)}`, drag: go(0.5), commit: go(1) };
      },
    ),
  ),
  op(
    "draw a branch",
    on(
      (doc) => doc.nodes,
      (a, doc, r) => {
        const b = r.pick(doc.nodes.filter((n) => n.id !== a.id));
        return b
          ? {
              words: `draw a branch from ${a.name || a.id} to ${b.name || b.id}`,
              commit: (d) => {
                if (findNode(d, a.id) && findNode(d, b.id)) connectNodes(d, a.id, b.id);
              },
            }
          : null;
      },
    ),
  ),
  op(
    "draw a branch to a new point",
    on(
      (doc) => doc.nodes,
      (a) => ({
        words: `draw a branch from ${a.name || a.id} to a new point`,
        commit: (d) => void connectNodes(d, a.id, createJunction(d, a.x + 100, a.y + 100).id),
      }),
    ),
    true,
  ),
  op(
    "split a branch",
    on(
      (doc) => doc.segments,
      (seg, _doc, r) => {
        const at = r.pick([0.3, 0.5, 0.7])!;
        return {
          words: `split branch ${seg.id} at ${at}`,
          commit: (d) => {
            const target = findSegment(d, seg.id);
            if (target) splitSegment(d, target, at);
          },
        };
      },
    ),
  ),
  op(
    "merge two nodes",
    on(
      (doc) => doc.nodes,
      (a, doc, r) => {
        const b = r.pick(doc.nodes.filter((n) => n.id !== a.id && n.kind === "junction"));
        return b
          ? {
              words: `merge ${b.name || b.id} into ${a.name || a.id}`,
              commit: (d) => void mergeNodes(d, [a.id, b.id], a.id),
            }
          : null;
      },
    ),
  ),
  op(
    "delete a branch",
    on(
      (doc) => doc.segments,
      (seg) => ({
        words: `delete branch ${seg.id}`,
        commit: (d) => void deleteFromSheet(d, "segment", seg.id),
      }),
    ),
  ),
  op(
    "type the length of a branch",
    on(
      (doc) => doc.segments,
      (seg, _doc, r) => {
        const len = r.pick(["250 mm", "480 mm", ""])!;
        return {
          words: `branch ${seg.id} is '${len}' long`,
          commit: (d) => {
            const target = findSegment(d, seg.id);
            if (target) target.len = len;
          },
        };
      },
    ),
  ),
  op(
    "bend a branch",
    on(
      (doc) => doc.segments,
      (seg, _doc, r) => {
        const at = { x: r.below(60) * 10, y: r.below(60) * 10 };
        return {
          words: `bend branch ${seg.id}`,
          commit: (d) => {
            const target = findSegment(d, seg.id);
            if (target) addBend(d, target, at);
          },
        };
      },
    ),
  ),
  op(
    "label a branch",
    on(
      (doc) => doc.segments,
      (seg) => ({
        words: `put a label on branch ${seg.id}`,
        commit: (d) => {
          if (findSegment(d, seg.id)) addInline(d, seg.id, 0.4, "Tape");
        },
      }),
    ),
    true,
  ),
  op(
    "delete a label",
    on(
      (doc) => doc.inlines,
      (inline) => ({
        words: `delete label '${inline.text}'`,
        commit: (d) => void deleteFromSheet(d, "inline", inline.id),
      }),
    ),
  ),
  op(
    "add a table of notes",
    () => ({ words: "add a table of notes", commit: (d) => void d.tables.push(notesTable(t, 0, 0)) }),
    true,
  ),
  op(
    "paste a copy of a connector",
    on(
      (doc) => connectors(doc),
      (node, doc) => {
        const table = tableForNode(doc, node.id);
        const clip = copySelection(doc, [
          { type: "node", id: node.id },
          ...(table ? [{ type: "table" as const, id: table.id }] : []),
        ]);
        return {
          words: `paste a copy of ${node.name}`,
          commit: (d) => void pasteClipping(d, clip, { x: 900, y: 900 }, true),
        };
      },
    ),
    true,
  ),
  op(
    "paste a copy of a branch",
    on(
      (doc) => doc.segments,
      (seg, doc) => {
        const clip = copySelection(doc, [{ type: "segment", id: seg.id }]);
        return {
          words: `paste a copy of branch ${seg.id}`,
          commit: (d) => void pasteClipping(d, clip, { x: 700, y: 900 }, true),
        };
      },
    ),
    true,
  ),
  op(
    "move a box of the schematic",
    on(named, (node, _doc, r) => {
      const at = { x: r.below(50) * 10, y: r.below(50) * 10 };
      return {
        words: `move ${node.name} in the schematic`,
        commit: (d) => void (d.schematic = { ...d.schematic, [node.name.trim()]: at }),
      };
    }),
  ),
  op("arrange the schematic afresh", () => ({
    words: "arrange the schematic afresh",
    commit: (d) => void delete d.schematic,
  })),
];

/* ------------------------------ splices in a line ------------------------------ */

/** A connector to join to a bus: one with a free CAN pair, or one to be made. */
const canNode = (doc: HarnessDoc, r: Rand): LineNode => {
  const ready = connectors(doc).flatMap((n) => {
    const { H, L } = canPins(doc, n.name.trim());
    return H && L ? [{ connector: n.name.trim(), pins: { H, L }, stub: "100 mm" }] : [];
  });
  return r.pick(ready) ?? { connector: newName(r, "CAN"), pins: { H: "1", L: "2" }, stub: "150 mm" };
};

/** A pin to join to any other wire: a free one, or the first of a connector to be made. */
const wireNode = (doc: HarnessDoc, r: Rand): LineNode => {
  const [connector, pin] = r.pick(pins(doc).filter(free))?.end.split(".") ?? [];
  return connector && pin && r.chance(0.8)
    ? { connector, pins: { "1": pin }, stub: "100 mm" }
    : { connector: newName(r, "NODE"), pins: { "1": "1" }, stub: "" };
};

const lines: Op[] = [
  op(
    "splice a CAN bus",
    on(
      (doc) => doc.segments.filter((s) => canTrunks(doc, s.id).length),
      (seg, doc, r) => {
        const trunk = canTrunks(doc, seg.id)[0]!;
        const node = r.chance(0.6) ? canNode(doc, r) : undefined;
        return {
          words: `splice the CAN bus in branch ${seg.id}${node ? ` and join ${node.connector}` : ""}`,
          commit: (d) =>
            void spliceLine(
              d,
              t,
              { segment: seg.id, share: 0.5, lengths: ["200 mm", "200 mm"] },
              trunk,
              node ? [node] : [],
            ),
        };
      },
    ),
    true,
  ),
  op(
    "join a node to a CAN splice",
    on(
      (doc) => doc.nodes.filter(isCanSplice),
      (splice, doc, r) => {
        const node = canNode(doc, r);
        return {
          words: `join ${node.connector} to ${splice.name}`,
          commit: (d) => void addLineNodes(d, t, splice.id, [node]),
        };
      },
    ),
    true,
  ),
  op(
    "splice a wire",
    on(
      (doc) =>
        doc.segments.flatMap(({ id }) => {
          const spot = { segment: id, share: 0.4 };
          return wireLines(doc, id).flatMap((line) => {
            const at = placeOn(doc, line, spot, null);
            return at ? [{ line, at, id }] : [];
          });
        }),
      ({ line, at, id }, doc, r) => {
        const node = r.chance(0.6) ? wireNode(doc, r) : undefined;
        return {
          words: `splice ${line.wires["1"]!.join(" to ")} in branch ${id}${node ? ` and join ${node.connector}` : ""}`,
          commit: (d) => void spliceLine(d, t, at, line, node ? [node] : []),
        };
      },
    ),
    true,
  ),
  op(
    "join a pin to a splice in a wire",
    on(
      (doc) => doc.nodes.filter((n) => n.style === WIRE_SPLICE),
      (splice, doc, r) => {
        const node = wireNode(doc, r);
        return {
          words: `join ${node.connector}.${node.pins["1"]} to ${splice.name}`,
          commit: (d) => void addLineNodes(d, t, splice.id, [node]),
        };
      },
    ),
    true,
  ),
  op(
    "delete a splice",
    on(
      (doc) => doc.nodes.filter(isSpliceNode),
      (splice) => ({
        words: `delete splice ${splice.name}`,
        commit: (d) => void deleteFromSheet(d, "node", splice.id),
      }),
    ),
  ),
];

/* ------------------------------ nets and cables ------------------------------ */

const netsOf = (doc: HarnessDoc) => doc.nets ?? [];
const cablesOf = (doc: HarnessDoc) => doc.cables ?? [];

const nets: Op[] = [
  op(
    "put a pin on a net",
    on(
      (doc) => pins(doc).filter((p) => p.ct.cols.net !== undefined),
      (pin, doc, r) => {
        const net = r.pick([...netsOf(doc).map((n) => n.name), "", "NEW"])!;
        return {
          words: net ? `put ${inRow(pin)} on net ${net}` : `take ${inRow(pin)} off its net`,
          commit: (d) => void assignNet(d, pin.table, pin.row, net),
        };
      },
    ),
  ),
  op("add a net", (_doc, r) => {
    const name = newName(r, "NET");
    return {
      words: `add net ${name}`,
      commit: (d) => {
        addNet(d, name);
        setNetType(d, name, "SIGNAL");
        addNetColumn(d, "Net");
      },
    };
  }),
  op(
    "rename a net",
    on(netsOf, (net, _doc, r) => {
      const name = newName(r, `${net.name.slice(0, 1)}N`);
      return { words: `rename net ${net.name} to ${name}`, commit: (d) => void renameNet(d, net.name, name) };
    }),
  ),
  op(
    "recolour a net",
    on(netsOf, (net, _doc, r) => {
      const colour = r.pick(COLOURS)!;
      return { words: `make net ${net.name} ${colour}`, commit: (d) => setNetColor(d, net.name, colour) };
    }),
  ),
  op(
    "set the type of a net",
    on(netsOf, (net, _doc, r) => {
      const type = r.pick(["GROUND", "PWR_5V", "SIGNAL"] as const)!;
      return { words: `net ${net.name} carries ${type}`, commit: (d) => setNetType(d, net.name, type) };
    }),
  ),
  op(
    "set the size of a net",
    on(netsOf, (net, _doc, r) => {
      const size = r.pick(["1.5", "4", ""])!;
      return { words: `net ${net.name} has size '${size}'`, commit: (d) => setNetSize(d, net.name, size) };
    }),
  ),
  op(
    "set how a net is joined",
    on(netsOf, (net, _doc, r) => {
      const join = r.pick<NetJoin>(["splice", "separate", "daisy"])!;
      return {
        words: `join net ${net.name} by ${join}`,
        commit: (d) => {
          const target = findNet(d, net.name);
          if (target) target.join = join;
        },
      };
    }),
  ),
  op(
    "set where a net starts",
    on(netsOf, (net, doc, r) => {
      const from = r.pick(pins(doc))?.end;
      return {
        words: `net ${net.name} starts at ${from}`,
        commit: (d) => {
          const target = findNet(d, net.name);
          if (target && from) target.from = from;
        },
      };
    }),
  ),
  op(
    "set the order of a net",
    on(netsOf, (net, doc, r) => {
      const order = [...(net.order ?? connectors(doc).map((n) => n.name))];
      order.push(...order.splice(0, 1 + r.below(2)));
      return {
        words: `net ${net.name} visits ${order.join(", ")}`,
        commit: (d) => {
          const target = findNet(d, net.name);
          if (target) target.order = order;
        },
      };
    }),
  ),
  op(
    "wire a net",
    on(netsOf, (net) => ({ words: `wire net ${net.name}`, commit: (d) => void connectNet(d, net.name) })),
    true,
  ),
  op(
    "wire a net afresh",
    on(netsOf, (net) => ({
      words: `wire net ${net.name} afresh`,
      commit: (d) => void connectNet(d, net.name, true),
    })),
    true,
  ),
  op(
    "give a net its colours back",
    on(netsOf, (net) => ({
      words: `give net ${net.name} its colours back`,
      commit: (d) => void resetOverrides(d, net.name),
    })),
  ),
  op(
    "give a net its sizes back",
    on(netsOf, (net) => ({
      words: `give net ${net.name} its sizes back`,
      commit: (d) => resetNetSize(d, net.name),
    })),
  ),
  op(
    "delete a net",
    on(netsOf, (net) => ({ words: `delete net ${net.name}`, commit: (d) => deleteNet(d, net.name) })),
  ),
  op("take the nets that are written", () => ({
    words: "take the nets that are written in the tables",
    commit: adoptNets,
  })),
];

const cables: Op[] = [
  op(
    "put a wire in a cable",
    on(wired, (pin, doc, r) => {
      const name = r.pick([...cablesOf(doc).map((c) => c.name), "", "NEW"])!;
      return {
        words: name
          ? `put ${pin.end} - ${pin.goes} in cable ${name}`
          : `take ${pin.end} - ${pin.goes} out of its cable`,
        commit: (d) => {
          addCableColumn(d, "Cable");
          setWireCable(d, [pin.end, pin.goes], name);
        },
      };
    }),
  ),
  op("add a cable", (_doc, r) => {
    const name = newName(r, "CBL");
    return {
      words: `add cable ${name}`,
      commit: (d) => {
        addCable(d, name, "multi");
        addCableColumn(d, "Cable");
      },
    };
  }),
  op(
    "rename a cable",
    on(cablesOf, (cable, _doc, r) => {
      const name = newName(r, "CC");
      return {
        words: `rename cable ${cable.name} to ${name}`,
        commit: (d) => void renameCable(d, cable.name, name),
      };
    }),
  ),
  op(
    "say how many wires a cable has",
    on(cablesOf, (cable, _doc, r) => {
      const cores = r.below(6) + 1;
      return {
        words: `cable ${cable.name} has ${cores} wires`,
        commit: (d) => {
          const target = findCable(d, cable.name);
          if (target) target.cores = cores;
        },
      };
    }),
  ),
  op(
    "ground a shield",
    on(cablesOf, (cable, doc, r) => {
      const pin = r.pick(pins(doc))?.end ?? "";
      const end = pin.split(".")[0]!;
      return {
        words: `ground cable ${cable.name} at ${pin}`,
        commit: (d) => setGround(d, cable.name, end, pin),
      };
    }),
  ),
  op(
    "delete a cable",
    on(cablesOf, (cable) => ({
      words: `delete cable ${cable.name}`,
      commit: (d) => deleteCable(d, cable.name),
    })),
  ),
  op("take the cables that are written", () => ({
    words: "take the cables that are written in the tables",
    commit: adoptCables,
  })),
];

/* ------------------------------ modules ------------------------------ */

const modulesOf = (doc: HarnessDoc) => doc.modules ?? [];
const socketsOf = (doc: HarnessDoc) =>
  modulesOf(doc).flatMap((module) => module.sockets.map((socket) => ({ module, socket })));

const modules: Op[] = [
  op(
    "add a module",
    (_doc, r) => {
      const name = newName(r, "BOX");
      return {
        words: `add module ${name}`,
        commit: (d) => {
          const module = newModule(name);
          addSocket(module, "microfit-6");
          d.modules = [...(d.modules ?? []), { ...module, x: 900, y: 500 }];
        },
      };
    },
    true,
  ),
  op(
    "add a socket",
    on(modulesOf, (module) => ({
      words: `add a socket to ${module.name}`,
      commit: (d) => {
        const target = findModule(d, module.id);
        if (target) addSocket(target, "", 3);
      },
    })),
    true,
  ),
  op(
    "take a socket away",
    on(socketsOf, ({ module, socket }) => ({
      words: `take socket ${socket.name} away from ${module.name}`,
      commit: (d) => {
        const target = findModule(d, module.id);
        if (target) target.sockets = target.sockets.filter((s) => s.id !== socket.id);
      },
    })),
  ),
  op(
    "plug a connector in",
    on(socketsOf, ({ module, socket }, doc, r) => {
      const node = r.pick(connectors(doc).filter((n) => fits(doc, n.id, socket) === "yes"));
      return node
        ? {
            words: `plug ${node.name} into ${module.name} ${socket.name}`,
            commit: (d) => void plugIn(d, node.id, module.id, socket.id),
          }
        : null;
    }),
  ),
  op(
    "unplug a connector",
    on(
      (doc) => doc.nodes.filter((n) => pluggedInto(doc, n.id)),
      (node) => ({
        words: `unplug ${node.name}`,
        commit: (d) => void unplug(d, node.id, true),
      }),
    ),
  ),
  op(
    "say what a pin of a module is for",
    on(socketsOf, ({ module, socket }, doc, r) => {
      const pin = r.pick(socket.pins)?.pin;
      const net = r.pick(netsOf(doc))?.name ?? "";
      return {
        words: `pin ${pin} of ${module.name} ${socket.name} is for ${net}`,
        commit: (d) => {
          const target = findSocket(d, module.id, socket.id)?.pins.find((p) => p.pin === pin);
          if (target) setPin(target, { net });
        },
      };
    }),
  ),
  op(
    "paste a pin list",
    on(socketsOf, ({ module, socket }, doc) => ({
      words: `paste a pin list into ${module.name} ${socket.name}`,
      commit: (d) => {
        const target = findSocket(d, module.id, socket.id);
        if (target)
          applyPinList(
            d,
            target,
            socket.pins.map((p, i) => `${p.pin}\tP${i}\t${netsOf(doc)[i]?.name ?? ""}`).join("\n"),
          );
      },
    })),
  ),
  op(
    "fill nets from a module",
    on(socketsOf, ({ module, socket }) => ({
      words: `fill the nets ${module.name} ${socket.name} asks for`,
      commit: (d) => void fillFromModule(d, module.id, socket.id, "Net"),
    })),
  ),
  op(
    "move a module",
    on(modulesOf, (module, _doc, r) => {
      const to = { x: module.x + r.below(20) * 10, y: module.y + 50 };
      return {
        words: `move ${module.name}`,
        drag: (d) => moveModule(d, module.id, { x: module.x, y: module.y + 20 }),
        commit: (d) => moveModule(d, module.id, to),
      };
    }),
  ),
  op(
    "turn a module",
    on(modulesOf, (module) => ({ words: `turn ${module.name}`, commit: (d) => turnModule(d, module.id) })),
  ),
  op(
    "describe a module",
    on(modulesOf, (module, _doc, r) => {
      const partNumber = newName(r, "PN-");
      return {
        words: `${module.name} is part ${partNumber}`,
        commit: (d) => {
          const target = findModule(d, module.id);
          if (target) target.partNumber = partNumber;
        },
      };
    }),
  ),
  op(
    "delete a module",
    on(modulesOf, (module) => ({
      words: `delete ${module.name}`,
      commit: (d) => deleteEntity(d, "module", module.id),
    })),
  ),
];

/* ------------------------------ the whole drawing ------------------------------ */

const drawing: Op[] = [
  op("change the unit", (doc) => {
    const unit = wireUnitOf(doc) === "awg" ? "mm2" : "awg";
    return { words: `change wire sizes to ${unit}`, commit: (d) => void setWireUnit(d, unit) };
  }),
  op("set the default colour and size", (_doc, r) => {
    const patch = { color: r.pick(COLOURS)!, size: r.pick(["0.5", "0.75", ""])! };
    return {
      words: `new wires are ${patch.color}, size '${patch.size}'`,
      commit: (d) => changeDefaults(d, patch),
    };
  }),
  op("leave a colour out of the check", (_doc, r) => {
    const colour = r.pick(COLOURS)!;
    return { words: `leave ${colour} out of the check`, commit: (d) => setColorExempt(d, colour, true) };
  }),
  op("draw square or not", (doc) => {
    const square = !doc.square;
    return { words: `draw ${square ? "square" : "freely"}`, commit: (d) => void (d.square = square) };
  }),
  op("change the scale", (doc, r) => {
    const scale = { on: !doc.scale?.on, mmPerSquare: 10 * (r.below(3) + 1) };
    return {
      words: `scale ${scale.on ? "on" : "off"} at ${scale.mmPerSquare}`,
      commit: (d) => void (d.scale = scale),
    };
  }),
  op("fill in the title block", (_doc, r) => {
    const field = r.pick(["title", "revision", "drawnBy"] as const)!;
    const value = newName(r, "R");
    return { words: `${field} is '${value}'`, commit: (d) => void (d.meta[field] = value) };
  }),
  op(
    "replace everywhere",
    on(named, (node, _doc, r) => {
      const to = newName(r, "RX");
      return {
        words: `replace ${node.name} by ${to} everywhere`,
        commit: (d) => void replaceAll(d, node.name, to, { ...DEFAULT_FIND_OPTIONS, whole: true }),
      };
    }),
  ),
  op(
    "replace in one place",
    on(
      (doc) => findAll(doc, "1", { ...DEFAULT_FIND_OPTIONS, whole: true }),
      (hit) => ({
        words: `replace 1 by 2 in ${JSON.stringify(hit)}`,
        commit: (d) => void replaceAt(d, hit, "1", "2", { ...DEFAULT_FIND_OPTIONS, whole: true }),
      }),
    ),
  ),
  op("read in a setup", (doc, r) => {
    const config = makeConfig(doc, "Setup", { nets: true, wires: true, cables: true, modules: [] });
    config.nets = [
      { name: "NET1", color: "orange", join: "splice" },
      ...(config.nets ?? []).slice(0, 1).map((n) => ({ ...n, color: r.pick(COLOURS)! })),
    ];
    config.cables = [{ name: "CBL1", twisted: true, shielded: false, cores: 2 }];
    const replace = r.chance(0.5);
    return {
      words: `read in a setup${replace ? " over what there is" : ""}`,
      commit: (d) => applyConfig(d, config, replace),
    };
  }),
  op("add the length column", () => ({
    words: "add the Length column",
    commit: (d) => void addLengthColumn(d, () => "Length"),
  })),
];

/* ------------------------------ housings and contacts ------------------------------ */

const catalogs = (doc: HarnessDoc): Table[] => doc.tables.filter(isCatalog);

const parts: Op[] = [
  op(
    "pick a housing",
    on(pinTables, (table, doc, r) => {
      const name = r.pick((catalogOf(doc, "housings")?.rows ?? []).map((row) => row[0]!));
      if (!name) return null;
      return {
        words: `${called(table)} has housing ${name}`,
        commit: (d) => {
          const target = findTable(d, table.id);
          if (!target) return;
          target.housing = name;
          const count = housingCavities(d, name);
          if (count && !target.connector?.type) fitCavityRows(target, count);
        },
      };
    }),
  ),
  op(
    "pick a contact",
    on(
      (doc) => pins(doc).filter((p) => p.ct.cols.termination !== undefined),
      (pin, doc, r) => {
        const name = r.pick((catalogOf(doc, "terminations")?.rows ?? []).map((row) => row[0]!));
        return name
          ? {
              words: `${inRow(pin)} takes contact ${name}`,
              commit: (d) => {
                const row = findTable(d, pin.table)?.rows[pin.row];
                if (row) setCell(row, pin.ct.cols.termination!, name);
              },
            }
          : null;
      },
    ),
  ),
  op(
    "add a housing or a contact",
    on(catalogs, (table, _doc, r) => {
      const name = newName(r, "PART ");
      return {
        words: `add ${name} to the ${table.kind}`,
        commit: (d) => {
          const target = findTable(d, table.id);
          if (target) addEntry(target, { name }, "plug");
        },
      };
    }),
  ),
  op(
    "rename a housing or a contact",
    on(catalogs, (table, _doc, r) => {
      const row = r.below(table.rows.length);
      const name = newName(r, "PART ");
      return {
        words: `rename ${table.rows[row]?.[0]} to ${name}`,
        commit: (d) => void writeCell(d, table.id, row, 0, name),
      };
    }),
  ),
  op(
    "delete a housing or a contact",
    on(catalogs, (table, _doc, r) => {
      const row = r.below(table.rows.length);
      return {
        words: `delete ${table.rows[row]?.[0]} from the ${table.kind}`,
        commit: (d) => {
          const target = findTable(d, table.id);
          if (target) removeEntry(d, target, row);
        },
      };
    }),
  ),
  op(
    "delete a whole catalogue",
    on(catalogs, (table) => ({
      words: `delete the ${table.kind}`,
      commit: (d) => {
        const target = findTable(d, table.id);
        if (!target || !isCatalog(target)) return;
        for (const row of target.rows) unassignEntry(d, target.kind, row[0] ?? "");
        deleteEntity(d, "table", table.id);
      },
    })),
  ),
];

export const OPS: readonly Op[] = [
  ...wires,
  ...cells,
  ...sheet,
  ...lines,
  ...nets,
  ...cables,
  ...modules,
  ...drawing,
  ...parts,
];

export const opNamed = (name: string): Op => {
  const found = OPS.find((o) => o.name === name);
  if (!found) throw new Error(`no operation is called "${name}"`);
  return found;
};
