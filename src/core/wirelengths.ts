/**
 * The length a wire is cut to, as somebody has typed it in the Length column.
 *
 * It is the length of that one wire, end to end. To a splice it is the piece as
 * far as the splice, since that is what is cut. A bare number is millimetres.
 */
import {
  cavityTables,
  cell,
  destLabel,
  insertColumn,
  isAutoLinkEnabled,
  isBlankCell,
  isCavityTable,
  resolveDest,
  setCell,
  tableColumns,
  type CavityTable,
  type TableColumns,
} from "./cavity";
import { isSpliceNode } from "./doc";
import { cutLengthText, parseCutLengthMm, parseLengthMm, sameMm, typedLengthMm } from "./length";
import { crossesJoint } from "./routing";
import type { HarnessDoc, HNode, Table } from "./types";
import { wireKey } from "./wirekey";

/** Whether two cells give one length: `1.2 m` is `1200`. Text that is no length is compared as it is. */
export function sameLength(a: string, b: string): boolean {
  const [x, y] = [parseCutLengthMm(a), parseCutLengthMm(b)];
  return x !== null && y !== null ? sameMm(x, y) : a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Forgets the length in a row whose wire is no longer the one that was measured.
 * True when there was one, which a dash is not.
 */
export function dropLength(ct: { cols: TableColumns }, row: string[]): boolean {
  const { length } = ct.cols;
  const text = cell(row, length);
  if (length === undefined || !text) return false;
  setCell(row, length, "");
  return !isBlankCell(text);
}

/**
 * Adds a Length column to every cavity table that does not have one, before
 * where the wire goes. Returns the ids of the tables that got it.
 */
export function addLengthColumn(doc: HarnessDoc, heading: (table: Table) => string): string[] {
  const added: string[] = [];
  for (const table of doc.tables) {
    if (!isCavityTable(table)) continue;
    const cols = tableColumns(table);
    if (cols.length !== undefined) continue;
    insertColumn(table, cols.section === undefined ? cols.dest! : cols.section + 1, heading(table));
    added.push(table.id);
  }
  return added;
}

const NOTES_HEAD = /^notes?$/i;
const ITALIAN_HEAD = /^(cavità|rete|colore|sezione|verso)$/i;

/**
 * In the language of the table it is for: a file is opened the same way whoever
 * opens it. Written out here because `t` only speaks the language of the screen.
 */
const headingFor = (table: Table): string =>
  table.head?.some((h) => ITALIAN_HEAD.test(h.trim())) ? "Lunghezza (mm)" : "Length (mm)";

/** Below this a number in Notes is that of a note: no wire is so short. */
const SHORTEST_MM = 10;

/** The length a note gives in millimetres, or null when it does not clearly give one. */
function noteMm(text: string): number | null {
  const mm = typedLengthMm(text);
  return mm !== null && mm >= SHORTEST_MM ? parseCutLengthMm(text) : null;
}

/** A number and the word after it. One that belongs to a name, as in `S1`, `C1.12` or `DR-25`, is not one. */
const NUMBER = /(?<![\w#]|\w-|\d[.,])(\d+(?:[.,]\d+)*)\s*([^\s\d.,;)]*[²2]?)/g;
/** One with a unit of length is, whatever is before it: `L700mm`, `cut-to-700 mm`. */
const MEASURE = /\d\s*(?:[mc]?m|ft|in)(?![\w²])/i;
const OTHER_UNIT = /^(?:[mk]?[avw](?:[ad]c)?|awg|ga|[mk]?(?:ohms?|Ω)|[mk]?hz|mm[²2]|nm|°.*|%)$/i;

/** Whether a note may be about the length of the wire, if not in a way that can be read: `approx 830`. */
const mayBeLength = (text: string): boolean =>
  parseLengthMm(text) !== null ||
  MEASURE.test(text) ||
  [...text.matchAll(NUMBER)].some(
    ([, number = "", unit = ""]) =>
      !OTHER_UNIT.test(unit) &&
      (number.replace(/\D/g, "").length > 1 || (!!unit && parseLengthMm(number + unit) !== null)),
  );

/** A pin or a name as it is compared: one may be typed in another case, or with a space too many. */
const plain = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/\s*\.\s*/g, ".");

/** Whether a text starts with a name and not with a longer one: `S1.2`, `S1 → W1` and `S1->W1` do with `S1`. */
export const startsWithName = (text: string, name: string): boolean =>
  text.startsWith(name) && !/^(?:[\w+]|-(?!-*>))/.test(text.slice(name.length));

/**
 * Finds which of the nodes a text names, by itself or with more after it: `S 1`,
 * `C1.2`, `S/1 → W1`, `S1->W1`. Names are free text, so they are looked for whole.
 */
function nodeFinder(nodes: readonly HNode[]): (text: string) => HNode | undefined {
  const byName = nodes
    .map((node) => ({ node, name: plain(node.name) }))
    .filter(({ name }) => name)
    .sort((a, b) => b.name.length - a.name.length);
  return (text) => {
    const said = plain(text);
    return byName.find(({ name }) => startsWithName(said, name))?.node;
  };
}

/** How many wires had something like a length in Notes, by what became of it. */
export interface MovedLengths {
  /** got their length from Notes */
  moved: number;
  /** go to a splice, so the note is left alone */
  spliced: number;
  /** are given different lengths at their two ends, left alone too */
  differ: number;
  /** have a note that is not clearly the length of that one wire, and keep it */
  unclear: number;
}

/**
 * Takes the lengths out of Notes, where they were kept before there was a
 * column for them. `Store.load` has it done once for each drawing. A table with
 * lengths of its own keeps its Notes, as whoever typed them knew of the column.
 *
 * What is moved is what a wire is cut to from then on, so anything that is not
 * plainly the length of that one wire stays for somebody to look at. That is
 * the note of a wire to a splice, which was the whole run up to the connector
 * past it and would have the piece cut too long; two ends that say different
 * things, in Notes or in Length; the wire of a mated pair, whose far end is
 * another wire; a row with no cavity, or a connector with the name of another;
 * and a number too small to be one.
 *
 * Every cavity table gets the column if there was anything to look at. Returns
 * null, with the drawing untouched, when there was not.
 */
export function moveNotesToLength(doc: HarnessDoc): MovedLengths | null {
  interface Wire {
    splice: boolean;
    /** the connectors at its ends, or null when it is not certain which pins those are */
    ends: [string, string] | null;
    /** the notes to be moved, which are those of tables still without lengths */
    notes: { row: string[]; col: number; text: string; linked: boolean }[];
    /** what each end gives as the length, null where it is not clear */
    given: (number | null)[];
  }
  const nodeAt = nodeFinder(doc.nodes);
  const spliceAt = nodeFinder(doc.nodes.filter(isSpliceNode));
  const bearers = new Map<string, number>();
  for (const { name } of doc.nodes) bearers.set(plain(name), (bearers.get(plain(name)) ?? 0) + 1);
  const isShared = (name: string): boolean => (bearers.get(plain(name)) ?? 0) > 1;

  /** The pins whose rows send a wire to a pin, by that pin. */
  const arrivals = new Map<string, Set<string>>();
  for (const { table, cols, owner } of cavityTables(doc))
    for (const row of table.rows) {
      const dest = resolveDest(row, cols);
      const cavity = cell(row, cols.cavity);
      if (!dest || isBlankCell(cavity)) continue;
      const at = plain(`${dest.connector}.${dest.cavity}`);
      arrivals.set(at, (arrivals.get(at) ?? new Set()).add(plain(`${owner}.${cavity}`)));
    }

  /** One key for a wire from either end, though one end may not say where it goes, or not to which pin. */
  const wireOf = ({ table, cols, owner }: CavityTable, row: string[], index: number) => {
    const to = destLabel(row, cols);
    // rows with no cavity are not the two ends of anything
    const from = plain(`${owner}.${cell(row, cols.cavity) || `#${index}`}`);
    const near = spliceAt(owner) ?? spliceAt(table.title ?? "");
    const far = spliceAt(to) ?? spliceAt(cell(row, cols.dest));
    if (near ?? far) {
      const key =
        near && far ? wireKey(from, plain(to)) : near ? `${plain(to)}|${near.name}` : `${from}|${far!.name}`;
      return { to, key, splice: true, vague: false };
    }
    const vague = !resolveDest(row, cols);
    const others = vague
      ? [...(arrivals.get(from) ?? [])].filter((pin) => !to || pin.startsWith(`${plain(to)}.`))
      : [];
    const other = others.length === 1 ? others[0]! : to;
    return { to: other, key: wireKey(from, plain(other)), splice: false, vague };
  };

  const wires = new Map<string, Wire>();
  for (const ct of cavityTables(doc)) {
    const { table, cols, owner } = ct;
    const col = (table.head ?? []).findIndex((h) => NOTES_HEAD.test(h.trim()));
    const pending = table.rows.every((row) => isBlankCell(cell(row, cols.length)));
    table.rows.forEach((row, index) => {
      const text = col < 0 ? "" : cell(row, col);
      const typed = cell(row, cols.length);
      const noted = mayBeLength(text);
      const { to, key, splice } = wireOf(ct, row, index);
      if (!to || (!noted && isBlankCell(typed))) return;
      let wire = wires.get(key);
      if (!wire) {
        const far = nodeAt(to)?.name ?? "";
        const certain = !isBlankCell(cell(row, cols.cavity)) && !isShared(owner) && !isShared(far);
        wires.set(
          key,
          (wire = { splice, ends: certain ? [owner.trim(), far.trim()] : null, notes: [], given: [] }),
        );
      }
      if (!isBlankCell(typed)) wire.given.push(parseCutLengthMm(typed));
      if (!noted) return;
      wire.given.push(noteMm(text));
      // a row that says nothing of a wire has its note read, and keeps it
      if (pending && destLabel(row, cols))
        wire.notes.push({ row, col, text, linked: isAutoLinkEnabled(table) });
    });
  }

  const out: MovedLengths = { moved: 0, spliced: 0, differ: 0, unclear: 0 };
  const agreed = new Map<string, Wire>();
  for (const [key, wire] of wires) {
    if (!wire.notes.length) continue;
    const clear = wire.given.filter((mm) => mm !== null);
    if (wire.splice) out.spliced++;
    else if (!wire.ends || !clear.length || crossesJoint(doc, ...wire.ends)) out.unclear++;
    else if (clear.length < wire.given.length || !sameMm(...clear)) out.differ++;
    else {
      out.moved++;
      agreed.set(key, wire);
    }
  }
  if (!Object.values(out).some(Boolean)) return null;

  // the notes are emptied before the columns move to make room
  for (const { notes } of agreed.values()) for (const { row, col } of notes) row[col] = "";
  addLengthColumn(doc, headingFor);
  for (const ct of cavityTables(doc)) {
    const { length } = ct.cols;
    if (length === undefined) continue;
    ct.table.rows.forEach((row, index) => {
      const { key, vague } = wireOf(ct, row, index);
      const notes = agreed.get(key)?.notes;
      if (!notes || !isBlankCell(cell(row, length))) return;
      // the other end of the wire is given it as well, as when it is typed, if it says that it is that
      const note =
        notes.find((n) => n.row === row) ??
        (!vague && isAutoLinkEnabled(ct.table) ? notes.find((n) => n.linked) : undefined);
      if (note) setCell(row, length, cutLengthText(note.text));
    });
  }
  return out;
}
