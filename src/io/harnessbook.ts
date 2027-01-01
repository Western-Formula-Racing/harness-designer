/**
 * The whole harness as sheets of a workbook: the diagram, the connectors, the
 * wire list, the splices, and a sheet for every connector with its pin-out.
 *
 * Only what the sheets say is worked out here. The pictures are made by the
 * caller, which has a browser to draw them with.
 */
import { colorsOf, isLightColor } from "@/core/colors";
import { connectorType } from "@/core/connectortypes";
import { cell, destLabel, isCavityTable, isFreeRow, ownerName, setCell, tableColumns } from "@/core/cavity";
import { isLineSplice, isSpliceNode, jointsOf, nodeForTable } from "@/core/doc";
import { routedWireList } from "@/core/factories";
import { pinInfo } from "@/core/pininfo";
import { endpointConnector } from "@/core/routing";
import type { HarnessDoc, Table, WireRow } from "@/core/types";
import { mmText, parseCutLengthMm } from "@/core/length";
import { namesCables, namesNets, wireColumns, wireLength, wireListRows } from "@/core/wirelist";
import type { WireColumn } from "@/core/wirelist";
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
/** One in millimetres is a number, tenths and all; the cable a wire is in, and text that is no length, stay text. */
const lengthCell = (text: string): Cell => ({
  value: /^\d+(\.\d)?$/.test(text) ? Number(text) : text,
  style: BODY,
});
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

/* ---------------- lengths ---------------- */

/** The drawing as it is exported: in every pin table with lengths the wire size comes last, and the length takes its place. */
export function sizeLast(source: HarnessDoc): HarnessDoc {
  const doc = structuredClone(source);
  for (const table of doc.tables) {
    if (!isPinTable(table) || !table.head) continue;
    const { section, length } = tableColumns(table);
    if (section === undefined || length === undefined) continue;
    const width = Math.max(table.head.length, ...table.rows.map((row) => row.length));
    for (const row of [table.head, ...table.rows]) {
      while (row.length < width) row.push("");
      const size = row.splice(section, 1)[0]!;
      const [text] = row.splice(length > section ? length - 1 : length, 1);
      row.splice(length > section ? section : section - 1, 0, text!);
      row.push(size);
    }
  }
  return doc;
}

/**
 * Writes the lengths of a copy of the drawing as its wire list has them, in
 * millimetres, so that a pin table, the picture of it and the list never give
 * one wire two lengths. A wire in a cable has the length of the cable.
 *
 * Where the list has none, text that is no length stays, since it says why. A
 * number does not: the other end says another, and somebody would cut to it.
 */
export function lengthsAsListed(
  copy: HarnessDoc,
  { wires, cables }: ReturnType<typeof routedWireList>,
): void {
  const listed = new Map<string, number | null>();
  for (const wire of wires) {
    const { lengthMm = null } = cables.find((c) => c.wires.has(wire.index)) ?? wire;
    listed.set(`${wire.from}|${wire.to}`, lengthMm);
  }
  for (const table of copy.tables) {
    const cols = tableColumns(table);
    const { length } = cols;
    if (length === undefined || !isPinTable(table)) continue;
    const heading = table.head![length]!;
    if (!/mm/i.test(heading)) table.head![length] = `${heading.trim()} (mm)`;
    const owner = ownerName(copy, table);
    for (const row of table.rows) {
      const typed = cell(row, length);
      const from = `${owner}.${cell(row, cols.cavity)}`;
      const to = destLabel(row, cols);
      // a wire is in the list once, from the end that was read first
      const wire = [`${from}|${to}`, `${to}|${from}`].find((key) => listed.has(key));
      const own = parseCutLengthMm(typed);
      const mm = wire === undefined ? own : listed.get(wire);
      setCell(row, length, mm ? mmText(mm) : own === null ? typed : "");
    }
  }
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
  const at = wiresAt(doc, t, linked, list);
  const copy = sizeLast(doc);
  lengthsAsListed(copy, list);
  const shown = new Map(copy.tables.map((table) => [table.id, table]));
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
    wiresSheet(t, wiresName, linked, list),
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
): Sheet | undefined {
  if (!wires.length) return undefined;
  const columns = wireColumns(namesNets(wires), namesCables(wires));
  const at = (row: string[], column: WireColumn): string => row[columns.indexOf(column)] ?? "";
  // the length goes where the size was, and the size last
  const order: WireColumn[] = columns.filter((c) => c !== "section" && c !== "length");
  order.splice(order.indexOf("color") + 1, 0, "length");
  order.push("section");
  const list = wireListRows(wires, cables, mmText).map((row) => order.map((c) => at(row, c)));
  const titles = order.map((c) => (c === "length" ? t("table.head.wireLength") : at(headings, c)));
  // a column nobody has filled in anywhere is left out, except the length, which has to be seen missing
  const keep = order.map((column, c) => column === "length" || list.some((row) => row[c]));
  const cellOf = (text: string, column: WireColumn): Cell =>
    column === "from" || column === "to"
      ? linked(text)
      : column === "color"
        ? colorCell(text)
        : column === "length"
          ? lengthCell(text)
          : body(text);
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
  // the joints of a splice that has some are crimped one by one, and its name alone is where a drain goes
  const splices = doc.nodes
    .filter((n) => isSpliceNode(n) && n.name.trim())
    .flatMap((n) => {
      const name = n.name.trim();
      if (!isLineSplice(n)) return [name];
      const joints = jointsOf(n).map((joint) => `${name}.${joint}`);
      return [...joints, ...(at.rows(name, true).length ? [name] : [])];
    });
  const jointed = new Set(doc.nodes.filter(isLineSplice).map((n) => n.name.trim()));
  if (!splices.length) return undefined;
  const rows: Cell[][] = [[heading(t("book.splice")), ...at.heads]];
  for (const splice of [...new Set(splices)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )) {
    const found = at.rows(splice, splice.includes(".") || jointed.has(splice));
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
  { wires, headings, cables }: ReturnType<typeof routedWireList>,
): { heads: Cell[]; rows: (name: string, exact?: boolean) => Cell[][] } {
  const heads = [
    t("book.wireTo"),
    t("table.head.net"),
    t("table.head.color"),
    t("table.head.wireLength"),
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
          lengthCell(wireLength(w, cables, mmText)),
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
        if (c === cols.length) return lengthCell(text);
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
