/**
 * The wire list put on the sheet: a plain table with the lengths as they were
 * when it was inserted. Edits do not follow into it, as it belongs to whoever
 * put it there, so what can be done is to notice when somebody cutting from it
 * would cut a wire wrong.
 */
import { cableKey, cutLengths, type CableState } from "./cables";
import { cell, isBlankCell } from "./cavity";
import { parseCutLengthMm, sameMm } from "./length";
import type { RoutedWire } from "./routing";
import type { HarnessDoc, Table } from "./types";
import { wireKey } from "./wirekey";
import type { Translate } from "@/i18n";

/**
 * What the list says in the languages the program comes in. Written out here
 * because `t` only speaks the one of the screen, and a drawing may have been
 * made in the other.
 */
const TITLES = ["Wire list", "Distinta fili"];
const HEADINGS = {
  from: /^(from|da)$/i,
  to: /^(to|a)$/i,
  length: /^(length|lunghezza)(\s*\(mm\))?$/i,
  cable: /^(cable|cavo)$/i,
};

const isTitled = (table: Table, title: string): boolean => table.kind === "table" && table.title === title;

/** Whether a table is a wire list, in either language. */
export const isWireList = (table: Table): boolean => TITLES.some((title) => isTitled(table, title));

/** The wire list that is on the sheet already, which inserting it again refreshes. */
export const wireListOnSheet = (t: Translate, doc: HarnessDoc): Table | undefined =>
  doc.tables.find((table) => isTitled(table, t("table.title.wirelist")));

/** A line of the list on the sheet. */
interface Line {
  from: string;
  to: string;
  length: string;
  /** key of the cable it names, or nothing */
  cable: string;
}

/** The lines of a list, or none when the columns to compare are not there any more. */
function linesOf(t: Translate, { head = [], rows }: Table): Line[] {
  const column = (name: keyof typeof HEADINGS): number =>
    head.findIndex((h) => HEADINGS[name].test(h.trim()) || h.trim() === t(`table.head.${name}`));
  const [from, to, length, cable] = [column("from"), column("to"), column("length"), column("cable")];
  if (from < 0 || to < 0 || length < 0) return [];
  return rows.map((row) => ({
    from: cell(row, from),
    to: cell(row, to),
    length: cell(row, length),
    cable: cableKey(cell(row, cable)),
  }));
}

/** The length in a cell, 0 for none. Words are somebody's note, and give nothing to compare. */
const lengthMm = (text: string): number | null => (isBlankCell(text) ? 0 : parseCutLengthMm(text));

/** A cable runs between two connectors, and a wire starts from a pin of one. */
const isCableLine = ({ cable, from }: Line): boolean => !!cable && !from.includes(".");

const lineKey = (line: Line): string => (isCableLine(line) ? line.cable : wireKey(line.from, line.to));

/** What the drawing cuts its wires and cables to, by the key of their line, with 0 for no length. */
function cutNow(
  doc: HarnessDoc,
  routes: readonly RoutedWire[],
  cables: readonly CableState[],
): Map<string, number[]> {
  const now = new Map<string, number[]>();
  // two wires to places that are not pins can have one key
  const add = (key: string, mm: number | null = null): void =>
    void now.set(key, [...(now.get(key) ?? []), mm ?? 0]);
  const cuts = cutLengths(doc, routes, cables);
  for (const { wire } of routes) add(wireKey(wire.from.trim(), wire.to.trim()), cuts.get(wire.index)?.mm);
  for (const { cable, runs, ends, lengthMm } of cables) {
    // one that cannot be made has no line, only its wires do
    if (!ends) continue;
    add(cableKey(cable.name), lengthMm);
    // a piece of a wire that nobody has measured says it is in the cable, as the other wires do
    for (const { wire } of runs.flatMap((run) => (run.length > 1 ? run : [])))
      if (!cuts.get(wire.index)?.mm) add(wireKey(wire.from.trim(), wire.to.trim()), lengthMm);
  }
  return now;
}

/**
 * Whether a list gives a wire another length than it is cut to now. Only lengths
 * count: the rest of the table may have been edited, sorted or added to. A wire
 * that only the list or only the drawing has is left out, as it may have been
 * renamed, or taken out of the list on purpose.
 */
function isOutdated(lines: readonly Line[], now: ReadonlyMap<string, readonly number[]>): boolean {
  const cables = new Map(lines.filter(isCableLine).map((line) => [line.cable, line]));
  return lines.some((line) => {
    // the wires of a cable only say that they are in it, and its own line has the length
    const text = lengthMm(line.length) ? line.length : (cables.get(line.cable) ?? line).length;
    const mm = lengthMm(text);
    const cut = now.get(lineKey(line));
    return mm !== null && !!cut && !cut.some((length) => sameMm(length, mm));
  });
}

/** The wire lists on the sheet, in either language, with lengths that are not true any more. */
export function outdatedWireLists(
  t: Translate,
  doc: HarnessDoc,
  routes: readonly RoutedWire[],
  cables: readonly CableState[],
): Table[] {
  const titles = [t("table.title.wirelist"), ...TITLES];
  const lists = doc.tables.filter((table) => titles.some((title) => isTitled(table, title)));
  if (!lists.length) return [];
  const now = cutNow(doc, routes, cables);
  return lists.filter((table) => isOutdated(linesOf(t, table), now));
}
