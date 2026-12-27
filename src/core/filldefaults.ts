/**
 * The defaults at work in the pin tables: the size, colour and termination that
 * a pin in use has when nobody has written another.
 *
 * They go into empty cells only, after every edit, so a table made, imported or
 * wired later has them too. A size comes from the pin's net when that has one,
 * and otherwise from the drawing. A pin with neither a net nor a wire is left
 * empty: whatever is in a row is counted and bought. A dash keeps a cell empty.
 */
import { colorsOf, wireColorKey } from "./colors";
import { CONTACT_STYLES, catalogOf, entryRow } from "./catalog";
import { setDefaults } from "./defaults";
import type { DefaultsPatch } from "./defaults";
import {
  cavityTables,
  cell,
  destLabel,
  isAutoLinkEnabled,
  isBlankCell,
  isFreeRow,
  nodeForTable,
  resolveDest,
  rowTowards,
  setCell,
} from "./doc";
import type { CavityTable } from "./doc";
import { netKey, rowNet } from "./netgraph";
import type { HarnessDoc, Net } from "./types";
import { columnUnit, parseSize, sameSize, sizeAcross, sizeForCell, wireUnitOf } from "./wiresize";

const netOf = (doc: HarnessDoc, name: string): Net | undefined =>
  name ? doc.nets?.find((n) => netKey(n.name) === netKey(name)) : undefined;

/** The size a wire on this net starts with: the net's own, or the drawing's. */
export const defaultSize = (doc: HarnessDoc, net: string): string =>
  netOf(doc, net)?.size || doc.defaults?.size || "";

const tablesOf = (doc: HarnessDoc): CavityTable[] =>
  cavityTables(doc).filter((ct) => isAutoLinkEnabled(ct.table));

const written = (row: string[], col: number | undefined): boolean =>
  col === undefined || (row[col] ?? "").trim() !== "";

/** A size as a cell of this table holds it, against one in the drawing's unit. */
function isSize(doc: HarnessDoc, ct: CavityTable, row: string[], size: string): boolean {
  const value = cell(row, ct.cols.section);
  if (!size || isBlankCell(value)) return false;
  const unit = wireUnitOf(doc);
  return sameSize(value, columnUnit(ct.table.head?.[ct.cols.section ?? -1], unit), size, unit);
}

/** The row at the other end of the wire, when it points back. */
function farRow(tables: CavityTable[], ct: CavityTable, row: string[]): [CavityTable, string[]] | undefined {
  const dest = resolveDest(row, ct.cols);
  const target = dest && tables.find((c) => c.owner === dest.connector);
  if (!dest || !target) return undefined;
  const own = { connector: ct.owner, cavity: cell(row, ct.cols.cavity) };
  const far = rowTowards(target, dest.cavity, own);
  return far && destLabel(far, target.cols) === `${own.connector}.${own.cavity}` ? [target, far] : undefined;
}

/** Fills the empty cells of every pin in use. Running it twice changes nothing more. */
export function syncDefaults(doc: HarnessDoc): void {
  if (!doc.defaults && !doc.nets?.some((net) => net.size)) return;
  const tables = tablesOf(doc);
  const unit = wireUnitOf(doc);
  const contact = doc.defaults?.termination ?? "";
  const catalog = catalogOf(doc, "terminations");
  // one the termination table no longer has would be counted nowhere
  const known = !!contact && !!catalog && entryRow(catalog, contact) >= 0;

  for (const ct of tables) {
    const { cols, table } = ct;
    const node = nodeForTable(doc, table);
    // a ring or a faston is itself the contact
    const crimped = known && !(node && (node.style === "splice" || CONTACT_STYLES.has(node.style)));
    for (const row of table.rows) {
      if (!rowNet(row, cols.net) && isFreeRow(row, cols)) continue;
      const far = farRow(tables, ct, row);
      const heading = (c: CavityTable): string | undefined => c.table.head?.[c.cols.section ?? -1];

      // one wire has one size and one colour, so what the other end says comes first
      if (cols.section !== undefined && !written(row, cols.section)) {
        const other = far ? cell(far[1], far[0].cols.section) : "";
        const size = defaultSize(doc, rowNet(row, cols.net));
        if (far && !isBlankCell(other)) {
          setCell(row, cols.section, sizeAcross(other, heading(far[0]), heading(ct), unit));
        } else if (size) setCell(row, cols.section, sizeForCell(size, unit, heading(ct)));
      }
      if (cols.color !== undefined && !written(row, cols.color) && doc.defaults?.color) {
        const other = far ? cell(far[1], far[0].cols.color) : "";
        setCell(row, cols.color, isBlankCell(other) ? doc.defaults.color : other);
      }
      if (cols.termination !== undefined && crimped && !written(row, cols.termination)) {
        setCell(row, cols.termination, contact);
      }
    }
  }
}

/**
 * Makes a change that gives pins another default, and takes along every cell
 * that held the old one. A cell that says something else was changed by hand and
 * stays. A default that is cleared leaves what it had written.
 */
export function followingDefaults(doc: HarnessDoc, change: () => void): void {
  const now = (ct: CavityTable, row: string[]) => {
    const net = rowNet(row, ct.cols.net);
    return {
      size: defaultSize(doc, net),
      color: netOf(doc, net)?.color ? "" : (doc.defaults?.color ?? ""),
      contact: doc.defaults?.termination ?? "",
    };
  };
  const before = tablesOf(doc).flatMap((ct) => ct.table.rows.map((row) => ({ ct, row, was: now(ct, row) })));
  change();
  const unit = wireUnitOf(doc);
  for (const { ct, row, was } of before) {
    const { cols, table } = ct;
    const to = now(ct, row);
    if (cols.section !== undefined && to.size && to.size !== was.size && isSize(doc, ct, row, was.size)) {
      setCell(row, cols.section, sizeForCell(to.size, unit, table.head?.[cols.section]));
    }
    const color = cell(row, cols.color);
    if (cols.color !== undefined && to.color && was.color && colorsOf(color)) {
      if (wireColorKey(color) === wireColorKey(was.color)) setCell(row, cols.color, to.color);
    }
    if (cols.termination !== undefined && to.contact && was.contact) {
      if (cell(row, cols.termination).toLowerCase() === was.contact.toLowerCase()) {
        setCell(row, cols.termination, to.contact);
      }
    }
  }
}

/** Changes the defaults of the drawing, and with them the pins that were using them. */
export const changeDefaults = (doc: HarnessDoc, patch: DefaultsPatch): void =>
  followingDefaults(doc, () => setDefaults(doc, patch));

/** Gives a net a size of its own, or takes it away. A size in the drawing's unit is kept as the bare number. */
export function setNetSize(doc: HarnessDoc, name: string, size: string): void {
  const net = netOf(doc, name);
  if (!net) return;
  const parsed = parseSize(size, wireUnitOf(doc));
  const value = parsed?.unit === wireUnitOf(doc) ? parsed.figure : size.trim();
  followingDefaults(doc, () => {
    if (value) net.size = value;
    else delete net.size;
  });
}

/** Whether a pin on a net with a size of its own has another one. */
function isOtherSize(doc: HarnessDoc, ct: CavityTable, row: string[], net: Net | undefined): boolean {
  if (!net?.size || isBlankCell(cell(row, ct.cols.section))) return false;
  return !isSize(doc, ct, row, net.size);
}

/** Rows of each table whose size is not the one of their net. */
export function otherSizeRows(doc: HarnessDoc): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  if (!doc.nets?.some((net) => net.size)) return out;
  for (const ct of tablesOf(doc)) {
    ct.table.rows.forEach((row, index) => {
      if (!isOtherSize(doc, ct, row, netOf(doc, rowNet(row, ct.cols.net)))) return;
      out.set(ct.table.id, (out.get(ct.table.id) ?? new Set<number>()).add(index));
    });
  }
  return out;
}

/** The pins of a net whose size is not the net's, `C1.3`. */
export function otherSizePins(doc: HarnessDoc, net: Net): string[] {
  const pins = tablesOf(doc).flatMap((ct) =>
    ct.table.rows
      .filter(
        (row) => netKey(rowNet(row, ct.cols.net)) === netKey(net.name) && isOtherSize(doc, ct, row, net),
      )
      .map((row) => `${ct.owner}.${cell(row, ct.cols.cavity)}`),
  );
  return [...new Set(pins)];
}

/** Gives every wire of a net the net's size again. */
export function resetNetSize(doc: HarnessDoc, name: string): void {
  const net = netOf(doc, name);
  for (const ct of tablesOf(doc)) {
    const { section } = ct.cols;
    if (section === undefined) continue;
    for (const row of ct.table.rows) {
      if (netOf(doc, rowNet(row, ct.cols.net)) !== net || !isOtherSize(doc, ct, row, net)) continue;
      setCell(row, section, sizeForCell(net?.size ?? "", wireUnitOf(doc), ct.table.head?.[section]));
    }
  }
}
