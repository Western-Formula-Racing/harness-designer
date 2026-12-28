/**
 * The whole harness as sheets of a workbook: the diagram, the connectors, the
 * wire list, the splices, and a sheet for every connector with its pin-out.
 *
 * Only what the sheets say is worked out here. The pictures are made by the
 * caller, which has a browser to draw them with.
 */
import { colorsOf, isLightColor } from "@/core/colors";
import { connectorType } from "@/core/connectortypes";
import { cavityTables, cell, destLabel, isCavityTable, isFreeRow, ownerName, tableColumns } from "@/core/doc";
import { cableLines, wireListHeadings } from "@/core/factories";
import { pinInfo } from "@/core/pininfo";
import { endpointConnector, wireRowsWithLength } from "@/core/routing";
import type { HarnessDoc, Table } from "@/core/types";
import { namesCables, namesNets, wireListRows } from "@/core/wirelist";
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
    .filter(isPinTable)
    .map((table) => ({ name: ownerName(doc, table).trim() || table.title?.trim() || "?", table }));
  const named = new Set(out.map((c) => c.name));
  for (const node of doc.nodes) {
    const name = node.name.trim();
    if (node.kind === "connector" && node.style !== "splice" && name && !named.has(name)) out.push({ name });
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

/** What both ends of a wire say in their Notes column, each thing once. */
function wireNotes(doc: HarnessDoc): (from: string, to: string) => string {
  const notes = new Map<string, string[]>();
  for (const { table, cols, owner } of cavityTables(doc)) {
    const col = (table.head ?? []).findIndex((h) => /^(notes?|note)$/i.test(h.trim()));
    if (col < 0) continue;
    for (const row of table.rows) {
      const note = cell(row, col);
      if (!note) continue;
      const key = [`${owner}.${cell(row, cols.cavity)}`, destLabel(row, cols)].sort().join("|");
      const known = notes.get(key) ?? [];
      if (!known.includes(note)) notes.set(key, [...known, note]);
    }
  }
  return (from, to) => (notes.get([from, to].sort().join("|")) ?? []).join("; ");
}

export function harnessBook(doc: HarnessDoc, t: Translate, pictures: BookPictures): Sheet[] {
  const connectors = bookConnectors(doc);
  const fixed = [t("book.diagram"), t("book.connectors"), t("table.title.wirelist"), t("book.splices")];
  const names = sheetNames([...fixed, ...connectors.map((c) => c.name)]);
  const [diagramName, listName, wiresName, splicesName] = names as [string, string, string, string];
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

  const at = wiresAt(doc, t, linked);
  return [
    diagramSheet(doc, t, diagramName, pictures.diagram),
    connectorsSheet(doc, t, listName, connectors, sheetOf),
    wiresSheet(doc, t, wiresName, linked),
    splicesSheet(doc, t, splicesName, linked),
    ...connectors.map((c) =>
      connectorSheet(t, c, sheetOf.get(c)!, listName, byName, pictures.faces.get(c.table?.id ?? ""), at),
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
): Sheet {
  const info = pinInfo(doc);
  const wires = wireRowsWithLength(doc);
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
  doc: HarnessDoc,
  t: Translate,
  name: string,
  linked: (text: string) => Cell,
): Sheet | undefined {
  const wires = wireRowsWithLength(doc);
  if (!wires.length) return undefined;
  const heads = wireListHeadings(t, doc.wireUnit, namesNets(wires), namesCables(wires));
  const noteOf = wireNotes(doc);
  const list = wireListRows(wires, cableLines(t, doc)).map((row) => [...row, noteOf(row[1]!, row[2]!)]);
  heads.push(t("table.head.notes"));
  // a column nobody has filled in anywhere is left out, except the length, which has to be seen missing
  const keep = heads.map((_, c) => c === 6 || list.some((row) => row[c]));
  const rows = [
    heads.map(heading),
    ...list.map((row) =>
      row.map((text, c) => (c === 1 || c === 2 ? linked(text) : c === 4 ? colorCell(text) : body(text))),
    ),
  ].map((row) => row.filter((_, c) => keep[c]));
  return { name, rows, widths: widthsOf(rows), frozen: 1, filter: true, landscape: true };
}

function splicesSheet(
  doc: HarnessDoc,
  t: Translate,
  name: string,
  linked: (text: string) => Cell,
): Sheet | undefined {
  const splices = doc.nodes.filter((n) => n.style === "splice" && n.name.trim()).map((n) => n.name.trim());
  if (!splices.length) return undefined;
  const at = wiresAt(doc, t, linked);
  const rows: Cell[][] = [[heading(t("book.splice")), ...at.heads]];
  for (const splice of [...new Set(splices)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  )) {
    const found = at.rows(splice);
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
): { heads: Cell[]; rows: (name: string) => Cell[][] } {
  const wires = wireRowsWithLength(doc);
  const noteOf = wireNotes(doc);
  const heads = [
    t("book.wireTo"),
    t("table.head.net"),
    t("table.head.color"),
    wireListHeadings(t, doc.wireUnit)[5]!,
    t("table.head.notes"),
  ].map(heading);
  const rows = (name: string): Cell[][] => {
    const here = (end: string): boolean => endpointConnector(end) === name;
    return [
      ...wires
        .filter((w) => here(w.from) || here(w.to))
        .map((w) => [
          linked(here(w.from) ? w.to : w.from),
          body(w.net ?? w.func),
          colorCell(w.color),
          body(w.section),
          body(noteOf(w.from, w.to)),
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

  const cols = tableColumns(table);
  const width = Math.max(table.head?.length ?? 0, ...table.rows.map((r) => r.length));
  const pins: (Cell | undefined)[][] = [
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
  const widths = widthsOf(pins);
  widths[0] = Math.max(widths[0] ?? 0, 16);
  return { name: sheet, rows: [...rows, ...pins], widths, pictures, onePage: true };
}
