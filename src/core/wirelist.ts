import { cavityTables, cell, isBlankCell, resolveDest } from "./cavity";
import { formatLengthMm, parseCutLengthMm, sameMm } from "./length";
import { wireKey } from "./wirekey";
import { columnUnit, sizeForCell, unitLabel, wireUnitOf } from "./wiresize";
import type { HarnessDoc, WireRow } from "./types";

/** What a wire list row says about the wire, as opposed to where it runs. */
const WIRE_PROPS = ["func", "color", "section"] as const;

/**
 * Builds the wire list from the cavity tables, collapsing mirrored pairs:
 * `C13.1 → CL.1` and `CL.1 → C13.1` are the same wire.
 *
 * Sizes come from tables headed in different ways ("1.5" under "Section (mm²)",
 * "1.5 mm²" under "Section"), so each is read in the unit of its own column and
 * written the way the list's own Section column writes its sizes: bare under the
 * unit the list is headed with once the drawing has one, with the unit under a
 * plain "Section". A size in the other unit keeps its unit, and text that is not
 * a size goes in as it is.
 *
 * The two ends of a wire are one row, and the end met first may be the one
 * that leaves a cell empty (or with a dash) where the other end says what the
 * wire is: the row then takes what the other end says.
 */
export function buildWireList(doc: HarnessDoc): WireRow[] {
  const rows: WireRow[] = [];
  const seen = new Map<string, WireRow>();
  const unit = wireUnitOf(doc);
  // the heading `wireListHeadings` gives the list's Section column
  const listHeading = doc.wireUnit ? unitLabel(doc.wireUnit) : undefined;

  for (const { table, cols, owner } of cavityTables(doc)) {
    const fromUnit = columnUnit(cols.section === undefined ? undefined : table.head?.[cols.section], unit);
    for (const row of table.rows) {
      const cavity = cell(row, cols.cavity);
      const raw = cell(row, cols.dest);
      if (!cavity || isBlankCell(raw)) continue;

      // the destination may be written "C3.3" or split across "Dest" and "PIN"
      const resolved = resolveDest(row, cols);
      const dest = resolved ? `${resolved.connector}.${resolved.cavity}` : raw;
      const from = `${owner}.${cavity}`;
      const key = resolved ? wireKey(from, dest) : `${from}|${dest}`;
      const props = {
        func: cell(row, cols.func),
        color: cell(row, cols.color),
        section: sizeForCell(cell(row, cols.section), fromUnit, listHeading),
      };
      const net = doc.nets ? cell(row, cols.net) : "";
      const cable = doc.cables ? cell(row, cols.cable) : "";
      const typed = parseCutLengthMm(cell(row, cols.length));
      const first = seen.get(key);
      if (first) {
        for (const prop of WIRE_PROPS)
          if (isBlankCell(first[prop]) && !isBlankCell(props[prop])) first[prop] = props[prop];
        if (!first.net && !isBlankCell(net)) first.net = net;
        if (!first.cable && !isBlankCell(cable)) first.cable = cable;
        if (typed !== null) {
          const before = first.typedMm;
          if (before === undefined) first.typedMm = typed;
          else if (before !== null && !sameMm(before, typed)) first.typedMm = null;
        }
        continue;
      }
      const wire: WireRow = { index: rows.length + 1, from, to: dest, ...props };
      if (!isBlankCell(net)) wire.net = net;
      if (!isBlankCell(cable)) wire.cable = cable;
      if (typed !== null) wire.typedMm = typed;
      seen.set(key, wire);
      rows.push(wire);
    }
  }
  return rows;
}

/**
 * A cable as the wire list shows it: one line with the length it is cut to, and
 * its wires under it. The texts come from the caller, which knows the language.
 */
export interface CableLine {
  /** `index` of the wires that are in it */
  wires: ReadonlySet<number>;
  /** those of them that are pieces of a wire cut at a splice inside it, which may be measured */
  pieces: ReadonlySet<number>;
  name: string;
  /** what kind of cable it is, in words */
  kind: string;
  from: string;
  to: string;
  lengthMm: number | null;
  /** what stands in the length column of its wires, so none is cut on its own */
  within: string;
}

/** Whether any wire is on a net, which is what gives the list a column for them. */
export const namesNets = (rows: readonly WireRow[]): boolean => rows.some((r) => !!r.net);
/** And the same for cables. */
export const namesCables = (rows: readonly WireRow[]): boolean => rows.some((r) => !!r.cable);

export type WireColumn = "num" | "from" | "to" | "func" | "color" | "section" | "length" | "net" | "cable";

/** The columns of the wire list in order, so that a cell and its heading are found by name. */
export const wireColumns = (nets: boolean, cables: boolean): WireColumn[] => [
  "num",
  "from",
  "to",
  "func",
  "color",
  "section",
  "length",
  ...(nets ? (["net"] as const) : []),
  ...(cables ? (["cable"] as const) : []),
];

type WriteMm = (mm: number) => string;

const cut = (mm: number | null | undefined, write: WriteMm): string => (mm ? write(mm) : "");

/** What stands in the length column of a wire: its own cut length, or the cable it is cut with. */
export function wireLength(wire: WireRow, cables: readonly CableLine[], write: WriteMm): string {
  const own = cut(wire.lengthMm, write);
  const cable = cables.find((c) => c.wires.has(wire.index));
  return !cable || (own && cable.pieces.has(wire.index)) ? own : cable.within;
}

/**
 * The wire list as cells. The cut length is left blank rather than guessed when
 * it is unknown, so a blank in that column reads as "measure it", never as zero.
 *
 * What is cut as one piece is one numbered line. The wires of a cable come under
 * it, lettered, with no length of their own: read as loose wires they would be
 * cut twice, once in the cable and once on the reel.
 *
 * `write` puts a length into words, for a list that is headed with its unit.
 */
export function wireListRows(
  rows: readonly WireRow[],
  cables: readonly CableLine[] = [],
  write: WriteMm = formatLengthMm,
): string[][] {
  const columns = wireColumns(namesNets(rows), namesCables(rows));
  const cells = (r: WireRow, number: string, length: string): string[] => {
    const named: Record<WireColumn, string> = {
      num: number,
      from: r.from,
      to: r.to,
      func: r.func,
      color: r.color,
      section: r.section,
      length,
      net: r.net ?? "",
      cable: r.cable ?? "",
    };
    return columns.map((column) => named[column]);
  };

  const out: string[][] = [];
  const done = new Set<CableLine>();
  let number = 0;
  for (const row of rows) {
    const cable = cables.find((c) => c.wires.has(row.index));
    if (!cable) {
      // with no cable in the list the numbers are the ones the wires came with
      number++;
      out.push(cells(row, String(cables.length ? number : row.index), wireLength(row, cables, write)));
      continue;
    }
    if (done.has(cable)) continue;
    done.add(cable);
    number++;
    const whole = {
      index: 0,
      from: cable.from,
      to: cable.to,
      func: cable.kind,
      color: "",
      section: "",
      cable: cable.name,
    };
    out.push(cells(whole, String(number), cut(cable.lengthMm, write)));
    rows
      .filter((r) => cable.wires.has(r.index))
      .forEach((r, i) => out.push(cells(r, `${number}${letter(i)}`, wireLength(r, cables, write))));
  }
  return out;
}

/** a, b … z, aa, ab … */
const letter = (i: number): string =>
  (i >= 26 ? letter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(97 + (i % 26));

/**
 * Wire list as CSV with `;` separator and a leading BOM, which is what a
 * European Excel opens correctly on a double click.
 */
export function wireListCsv(
  rows: readonly WireRow[],
  headings: string[],
  cables: readonly CableLine[] = [],
): string {
  const escape = (v: string): string => (/[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [headings, ...wireListRows(rows, cables)].map((row) => row.map(escape).join(";"));
  return "\uFEFF" + lines.join("\r\n");
}

/** Reads a CSV (`;` or `,`) honouring quotes: used by the table import. */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const delimiter = (clean.split("\n")[0]?.match(/;/g)?.length ?? 0) >= 1 ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}
