/**
 * The whole harness as sheets of a workbook: the diagram, the connectors, the
 * wire list, the splices, and a sheet for every connector with its pin-out.
 *
 * Only what the sheets say is worked out here. The pictures are made by the
 * caller, which has a browser to draw them with.
 */
import { colorsOf, isLightColor } from "@/core/colors";
import { connectorType } from "@/core/connectortypes";
import {
  cavityTables,
  cell,
  destLabel,
  isCavityTable,
  isFreeRow,
  ownerName,
  tableColumns,
} from "@/core/cavity";
import { jointsOf } from "@/core/canbus";
import { isLineSplice, isSpliceNode, nodeForTable } from "@/core/doc";
import { routedWireList } from "@/core/factories";
import { pinInfo } from "@/core/pininfo";
import { endpointConnector } from "@/core/routing";
import type { HarnessDoc, Table, WireRow } from "@/core/types";
import { wireKey } from "@/core/wirekey";
import { namesCables, namesNets, wireColumns, wireLength, wireListRows } from "@/core/wirelist";
import type { WireColumn } from "@/core/wirelist";
import { notesColumn } from "@/core/wirelengths";
import type { Translate } from "@/i18n";
import { typeLabel } from "@/render/connectorface";
import { beyondText } from "@/render/tables";
import type { Cell, CellStyle, Picture, Sheet } from "./xlsx";
import { sheetNames } from "./xlsx";

export type DrawnPicture = Pick<Picture, "png" | "width" | "height">;

export interface BookPictures {
  diagram: DrawnPicture | undefined;
  /** the face of a connector, by the id of its table */
  faces: ReadonlyMap<string, DrawnPicture>;
}

/** A connector of the drawing and its pin-out; one drawn without a table has none. */
export interface BookConnector {
  name: string;
  table?: Table;
}

const TITLE: CellStyle = { bold: true, size: 16 };
const LABEL: CellStyle = { bold: true, color: "#5b6773" };
const HEADING: CellStyle = { bold: true, fill: "#e3e8ef", border: true };
// to the left, numbers too: a pin is a name, and reads against the net beside it
const BODY: CellStyle = { border: true, left: true };
const LINK: CellStyle = { ...BODY, color: "#1d4fd7" };
const BACK: CellStyle = { color: "#1d4fd7" };

/** A pin-out, or what is left of one with no To column: tied to a connector it still says what its pins are. */
const isPinTable = (table: Table): boolean =>
  isCavityTable(table) ||
  (table.kind === "table" &&
    tableColumns(table).cavity !== undefined &&
    (!!table.node || !!table.connector?.type));

/** The connectors, by name: every pin table, and what is drawn with none. Splices are not among them. */
export function bookConnectors(doc: HarnessDoc): BookConnector[] {
  const out: BookConnector[] = doc.tables
    .filter((table) => isPinTable(table) && !isLineSplice(nodeForTable(doc, table)))
    .map((table) => ({ name: ownerName(doc, table).trim() || table.title?.trim() || "?", table }));
  const named = new Set(out.map((c) => c.name));
  for (const node of doc.nodes) {
    const name = node.name.trim();
    if (node.kind === "connector" && !isSpliceNode(node) && name && !named.has(name)) out.push({ name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

/** A whole number is written as one, so that it can be sorted and added up; anything else stays as it was typed. */
const valueOf = (text: string): string | number => (/^(0|[1-9]\d{0,8})$/.test(text) ? Number(text) : text);

const body = (text: string): Cell => ({ value: valueOf(text), style: BODY });
const heading = (text: string): Cell => ({ value: text, style: HEADING });

/** A colour in its colour. Two bands show the first; the name says both. */
function colorCell(text: string): Cell {
  const fill = colorsOf(text)?.[0];
  return fill
    ? { value: text, style: { border: true, fill, color: isLightColor(fill) ? "#222222" : "#ffffff" } }
    : body(text);
}

/** Columns as wide as what is in them, from the rows given. */
function widthsOf(rows: readonly (Cell | undefined)[][], max = 46): number[] {
  const count = Math.max(0, ...rows.map((r) => r.length));
  return Array.from({ length: count }, (_, c) =>
    Math.min(max, Math.max(8, ...rows.map((r) => String(r[c]?.value ?? "").length * 1.1 + 3))),
  );
}

/* ---------------- lengths kept in the notes ---------------- */

/*
 * Before the pin tables had a Length column, wire lengths were kept in
 * millimetres under Notes, and drawings made then still have them there. The
 * export calls that column Length and puts it where the size was. A table with
 * a Length column has its lengths in it, and its notes are notes.
 */
const lengthNotes = (table: Table): number =>
  tableColumns(table).length === undefined ? notesColumn(table) : -1;

/**
 * The drawing as it is exported: in every pin table that keeps its lengths under
 * Notes, that column and the wire size change places, and Notes is headed Length.
 */
export function notesAsLength(source: HarnessDoc, t: Translate): HarnessDoc {
  const doc = structuredClone(source);
  for (const table of doc.tables) {
    const notes = lengthNotes(table);
    if (!isPinTable(table) || !table.head || notes < 0) continue;
    const size = tableColumns(table).section;
    const swap = (row: string[]): void => {
      if (size === undefined) return;
      // a row can stop short of the last columns
      while (row.length <= Math.max(notes, size)) row.push("");
      [row[notes], row[size]] = [row[size]!, row[notes]!];
    };
    table.head[notes] = t("book.length");
    swap(table.head);
    table.rows.forEach(swap);
  }
  return doc;
}

/**
 * What both ends of a wire say in their Notes column, each thing once. The
 * length of a wire to a splice is that of the whole run, so it says where to:
 * the piece up to the splice is shorter, and must not be cut to it.
 */
function wireNotes(doc: HarnessDoc): (from: string, to: string) => string {
  const notes = new Map<string, string[]>();
  for (const { table, cols, owner } of cavityTables(doc)) {
    const col = lengthNotes(table);
    if (col < 0) continue;
    table.rows.forEach((row, index) => {
      const text = cell(row, col);
      if (!text) return;
      const past = table.beyond?.[index]?.to;
      const note = past ? `${text} → ${past}` : text;
      const key = wireKey(`${owner}.${cell(row, cols.cavity)}`, destLabel(row, cols));
      const known = notes.get(key) ?? [];
      if (!known.includes(note)) notes.set(key, [...known, note]);
    });
  }
  return (from, to) => (notes.get(wireKey(from, to)) ?? []).join("; ");
}

/**
 * The length of a wire on every sheet: the note on its pins, and the computed
 * one where there is none. A wire of a cable says so whatever its note says, or
 * it would be cut on its own.
 */
function lengthsOf(
  doc: HarnessDoc,
  cables: ReturnType<typeof routedWireList>["cables"],
): (from: string, to: string, computed: string) => string {
  const noteOf = wireNotes(doc);
  const within = new Set(cables.map((cable) => cable.within));
  return (from, to, computed) => (within.has(computed) ? computed : noteOf(from, to) || computed);
}

/* ---------------- the workbook ---------------- */

export function harnessBook(doc: HarnessDoc, t: Translate, pictures: BookPictures): Sheet[] {
  const connectors = bookConnectors(doc);
  const fixed = [
    t("book.diagram"),
    t("book.connectors"),
    t("book.all"),
    t("table.title.wirelist"),
    t("book.splices"),
  ];
  const names = sheetNames([...fixed, ...connectors.map((c) => c.name)]);
  const [diagramName, listName, allName, wiresName, splicesName] = names as [
    string,
    string,
    string,
    string,
    string,
  ];
  const sheetOf = new Map(connectors.map((c, i) => [c, names[fixed.length + i]!]));
  // a connector can have its pins in two tables: its name leads to the first, and a pin to the table it is in
  const byName = new Map<string, string>();
  for (const c of connectors) {
    const sheet = sheetOf.get(c)!;
    const cavity = c.table && tableColumns(c.table).cavity;
    for (const key of [c.name, ...(c.table?.rows.map((row) => `${c.name}.${cell(row, cavity)}`) ?? [])])
      if (!byName.has(key)) byName.set(key, sheet);
  }

  /** A pin or a connector, leading to the sheet of the connector. */
  const linked = (text: string): Cell => {
    const link = byName.get(text) ?? byName.get(text.replace(/\.[^.]*$/, ""));
    return link ? { value: valueOf(text), style: LINK, link } : body(text);
  };

  const list = routedWireList(t, doc);
  const lengthAt = lengthsOf(doc, list.cables);
  const at = wiresAt(doc, t, linked, list, (w) => lengthAt(w.from, w.to, wireLength(w, list.cables)));
  // the lists read the notes from the drawing, the pin tables are shown as they are exported
  const shown = new Map(notesAsLength(doc, t).tables.map((table) => [table.id, table]));
  const exported = (c: BookConnector): BookConnector =>
    c.table ? { ...c, table: shown.get(c.table.id)! } : c;
  const faceOf = (c: BookConnector): DrawnPicture | undefined => pictures.faces.get(c.table?.id ?? "");
  return [
    diagramSheet(doc, t, diagramName, pictures.diagram),
    connectorsSheet(doc, t, listName, connectors, sheetOf, list.wires),
    allSheet(
      t,
      allName,
      connectors.map((c) => ({ ...exported(c), sheet: sheetOf.get(c)!, face: faceOf(c) })),
      byName,
      at,
    ),
    wiresSheet(t, wiresName, linked, list, lengthAt),
    splicesSheet(doc, t, splicesName, at),
    ...connectors.map((c) =>
      connectorSheet(t, exported(c), sheetOf.get(c)!, listName, byName, faceOf(c), at),
    ),
  ].filter((sheet): sheet is Sheet => !!sheet);
}

function diagramSheet(doc: HarnessDoc, t: Translate, name: string, picture: DrawnPicture | undefined): Sheet {
  const { meta } = doc;
  const about = (["partNumber", "revision", "company", "drawnBy", "date", "description"] as const)
    .filter((field) => meta[field].trim())
    .map((field): Cell[] => [{ value: t(`meta.${field}`), style: LABEL }, { value: meta[field].trim() }]);
  const rows: Cell[][] = [[{ value: meta.title.trim() || t("app.name"), style: TITLE }], ...about];
  return {
    name,
    rows,
    widths: [16, 30],
    landscape: !picture || picture.width > picture.height,
    onePage: true,
    pictures: picture ? [{ ...picture, col: 0, row: rows.length + 1, alt: t("book.diagram") }] : [],
  };
}

const typeOf = (table: Table | undefined): ReturnType<typeof connectorType> =>
  connectorType(table?.connector?.type);

/** How many pins a table has, and how many of them have a wire; a pin with two wires is one pin. */
function pinCount(table: Table): { all: number; used: number | undefined } {
  const cols = tableColumns(table);
  const pins = (rows: string[][]): number =>
    new Set(rows.map((row) => cell(row, cols.cavity)).filter(Boolean)).size;
  return {
    all: pins(table.rows),
    used: cols.dest === undefined ? undefined : pins(table.rows.filter((row) => !isFreeRow(row, cols))),
  };
}

function connectorsSheet(
  doc: HarnessDoc,
  t: Translate,
  name: string,
  connectors: readonly BookConnector[],
  sheetOf: ReadonlyMap<BookConnector, string>,
  wires: readonly WireRow[],
): Sheet {
  const info = pinInfo(doc);
  const housed = connectors.some((c) => c.table?.housing);
  const rows: Cell[][] = [
    [
      t("book.connector"),
      t("connector.type"),
      ...(housed ? [t("book.housing")] : []),
      t("meta.partNumber"),
      t("book.pins"),
      t("book.used"),
      t("book.goesTo"),
    ].map(heading),
  ];
  for (const connector of connectors) {
    const { table } = connector;
    const type = typeOf(table);
    const count = table && pinCount(table);
    const cavity = table && tableColumns(table).cavity;
    const here = (end: string): boolean => endpointConnector(end) === connector.name;
    const to = new Set(
      table
        ? table.rows.flatMap((row) => info(table, cell(row, cavity)).to)
        : wires.flatMap((w) =>
            here(w.from) || here(w.to) ? endpointConnector(here(w.from) ? w.to : w.from) : [],
          ),
    );
    rows.push([
      { value: connector.name, style: LINK, link: sheetOf.get(connector)! },
      body(type ? typeLabel(type, t) : ""),
      ...(housed ? [body(table?.housing ?? "")] : []),
      { value: type?.part ?? "", style: BODY },
      { value: count?.all ?? "", style: BODY },
      { value: count?.used ?? "", style: BODY },
      body([...to].sort().join(", ")),
    ]);
  }
  return { name, rows, widths: widthsOf(rows, 70), frozen: 1, filter: true, landscape: true };
}

function wiresSheet(
  t: Translate,
  name: string,
  linked: (text: string) => Cell,
  { wires, headings, cables }: ReturnType<typeof routedWireList>,
  lengthAt: ReturnType<typeof lengthsOf>,
): Sheet | undefined {
  if (!wires.length) return undefined;
  const columns = wireColumns(namesNets(wires), namesCables(wires));
  const at = (row: string[], column: WireColumn): string => row[columns.indexOf(column)] ?? "";
  // the length goes where the size was, and the size last
  const order: WireColumn[] = columns.filter((c) => c !== "section" && c !== "length");
  order.splice(order.indexOf("color") + 1, 0, "length");
  order.push("section");
  const list = wireListRows(wires, cables).map((row) =>
    order.map((c) =>
      c === "length" ? lengthAt(at(row, "from"), at(row, "to"), at(row, "length")) : at(row, c),
    ),
  );
  const titles = order.map((c) => (c === "length" ? t("book.length") : at(headings, c)));
  // a column nobody has filled in anywhere is left out, except the length, which has to be seen missing
  const keep = order.map((column, c) => column === "length" || list.some((row) => row[c]));
  const cellOf = (text: string, column: WireColumn): Cell =>
    column === "from" || column === "to" ? linked(text) : column === "color" ? colorCell(text) : body(text);
  const rows = [titles.map(heading), ...list.map((row) => row.map((text, c) => cellOf(text, order[c]!)))].map(
    (row) => row.filter((_, c) => keep[c]),
  );
  return { name, rows, widths: widthsOf(rows), frozen: 1, filter: true, landscape: true };
}

function splicesSheet(
  doc: HarnessDoc,
  t: Translate,
  name: string,
  at: ReturnType<typeof wiresAt>,
): Sheet | undefined {
  // the joints of a splice on a line are crimped one by one, and its name alone is where a drain goes
  const splices = doc.nodes
    .filter((n) => isSpliceNode(n) && n.name.trim())
    .flatMap((n) => {
      const name = n.name.trim();
      if (!isLineSplice(n)) return [name];
      return [
        ...jointsOf(n).map((joint) => `${name}.${joint}`),
        ...(at.rows(name, true).length ? [name] : []),
      ];
    });
  const joints = new Set(doc.nodes.filter(isLineSplice).map((n) => n.name.trim()));
  if (!splices.length) return undefined;
  const rows: Cell[][] = [[heading(t("book.splice")), ...at.heads]];
  for (const splice of [...new Set(splices)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )) {
    const found = at.rows(splice, splice.includes(".") || joints.has(splice));
    if (!found.length) found.push(at.heads.map(() => body("")));
    rows.push(...found.map((row) => [body(splice), ...row]));
  }
  return { name, rows, widths: widthsOf(rows), frozen: 1, filter: true };
}

/** The wires that end at something with no pins to list them by: a splice, or a connector with no table. */
function wiresAt(
  doc: HarnessDoc,
  t: Translate,
  linked: (text: string) => Cell,
  { wires, headings }: ReturnType<typeof routedWireList>,
  lengthOf: (wire: WireRow) => string,
): { heads: Cell[]; rows: (name: string, exact?: boolean) => Cell[][] } {
  const heads = [
    t("book.wireTo"),
    t("table.head.net"),
    t("table.head.color"),
    t("book.length"),
    headings[wireColumns(false, false).indexOf("section")]!,
  ].map(heading);
  const rows = (name: string, exact = false): Cell[][] => {
    const here = (end: string): boolean => (exact ? end : endpointConnector(end)) === name;
    return [
      ...wires
        .filter((w) => here(w.from) || here(w.to))
        .map((w) => [
          linked(here(w.from) ? w.to : w.from),
          body(w.net ?? w.func),
          colorCell(w.color),
          body(lengthOf(w)),
          body(w.section),
        ]),
      // the drain of a shield is no wire of the list, and is crimped in with the rest
      ...(doc.cables ?? []).flatMap((cable) =>
        (cable.shielded ? (cable.grounds ?? []) : [])
          .filter((ground) => here(ground.to))
          .map((ground) => [
            linked(ground.end),
            body(t("book.drain", { name: cable.name })),
            body(""),
            body(""),
            body(""),
          ]),
      ),
    ];
  };
  return { heads, rows };
}

/** Clear rows under a picture, and how tall a row is, in pixels. */
const GAP = 1;
const ROW = 20;

function connectorSheet(
  t: Translate,
  { name, table }: BookConnector,
  sheet: string,
  back: string,
  byName: ReadonlyMap<string, string>,
  face: DrawnPicture | undefined,
  at: ReturnType<typeof wiresAt>,
): Sheet {
  const type = typeOf(table);
  const rows: (Cell | undefined)[][] = [
    [{ value: name, style: TITLE }],
    [{ value: `← ${t("book.connectors")}`, style: BACK, link: back }],
  ];
  if (type) {
    rows.push([{ value: t("connector.type"), style: LABEL }, { value: typeLabel(type, t) }]);
    rows.push([{ value: t("meta.partNumber"), style: LABEL }, { value: type.part }]);
  }
  if (table?.housing) rows.push([{ value: t("book.housing"), style: LABEL }, { value: table.housing }]);
  rows.push([]);
  if (!table) {
    rows.push([{ value: t("book.noTable") }], []);
    const found = at.rows(name);
    const list = found.length ? [at.heads, ...found] : [];
    return {
      name: sheet,
      rows: [...rows, ...list],
      widths: widthsOf([[{ value: "" }], ...list]).map((w) => Math.max(w, 16)),
    };
  }

  const pictures: Picture[] = [];
  if (face) {
    pictures.push({ ...face, col: 0, row: rows.length, alt: `${name}, ${t("connector.wireSide")}` });
    for (let i = 0; i < Math.ceil(face.height / ROW) + GAP; i++) rows.push([]);
  }

  const pins = pinRows(table, byName);
  const widths = widthsOf(pins);
  widths[0] = Math.max(widths[0] ?? 0, 16);
  return { name: sheet, rows: [...rows, ...pins], widths, pictures, onePage: true };
}

/** A pin table as it is on the sheet, its headings first. */
function pinRows(table: Table, byName: ReadonlyMap<string, string>): Cell[][] {
  const cols = tableColumns(table);
  const width = Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length));
  return [
    Array.from({ length: width }, (_, c) => heading(table.head?.[c] ?? "")),
    ...table.rows.map((row, r) =>
      Array.from({ length: width }, (_, c): Cell => {
        const text = cell(row, c) + beyondText(table, r, c, cols);
        if (c === cols.color) return colorCell(text);
        const link =
          c === cols.dest ? byName.get(table.beyond?.[r]?.to ?? cell(row, c).replace(/\..*$/, "")) : "";
        return link ? { value: text, style: LINK, link } : body(text);
      }),
    ),
  ];
}

/** Every pin table one under the other, each with its connector's picture beside it. */
function allSheet(
  t: Translate,
  name: string,
  connectors: readonly (BookConnector & { sheet: string; face: DrawnPicture | undefined })[],
  byName: ReadonlyMap<string, string>,
  at: ReturnType<typeof wiresAt>,
): Sheet | undefined {
  if (!connectors.length) return undefined;
  const blocks = connectors.map((c) => {
    const type = typeOf(c.table);
    const wires = c.table ? [] : at.rows(c.name);
    return {
      ...c,
      about: [type && typeLabel(type, t), type?.part, c.table?.housing].filter(Boolean).join(" · "),
      body: c.table ? pinRows(c.table, byName) : wires.length ? [at.heads, ...wires] : [],
    };
  });
  const widths = widthsOf(blocks.flatMap((b) => b.body));
  const beside = widths.length + 1;
  const rows: (Cell | undefined)[][] = [];
  const pictures: Picture[] = [];
  for (const block of blocks) {
    const top = rows.length;
    rows.push([{ value: block.name, style: { ...TITLE, color: LINK.color! }, link: block.sheet }]);
    rows.push([{ value: block.about, style: { color: LABEL.color! } }], ...block.body);
    if (block.face) {
      pictures.push({
        ...block.face,
        col: beside,
        row: top + 2,
        alt: `${block.name}, ${t("connector.wireSide")}`,
      });
      const end = top + 2 + Math.ceil(block.face.height / ROW);
      while (rows.length < end) rows.push([]);
    }
    rows.push([], []);
  }
  return { name, rows, widths, pictures };
}
