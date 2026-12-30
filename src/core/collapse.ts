/**
 * A cavity table folded away: on the sheet it is only a tag with its name, under
 * its connector, until it is opened again.
 *
 * Nothing about the table changes while it is folded, so the schematic, the wire
 * list and the check go on reading it. What is kept is where it belongs from its
 * connector, so that it opens beside it wherever the connector has gone since.
 */
import { nodeForTable } from "./doc";
import { isCavityTable } from "./cavity";
import type { HarnessDoc, Point, Table } from "./types";

/** Where a table belongs that was folded with no connector to measure from, should it be given one. */
const BESIDE: Readonly<Point> = { x: 60, y: -120 };

/** Only a table of cavities folds: a tag has to stand for a connector's pins. */
export const isCollapsed = (table: Table): boolean => !!table.collapsed && isCavityTable(table);

export function collapseTable(doc: HarnessDoc, table: Table): void {
  if (!isCavityTable(table) || table.collapsed) return;
  const node = nodeForTable(doc, table);
  table.collapsed = node ? { x: table.x - node.x, y: table.y - node.y } : { ...BESIDE };
}

export function expandTable(doc: HarnessDoc, table: Table): void {
  placeCollapsed(doc, table);
  delete table.collapsed;
}

function placeCollapsed(doc: HarnessDoc, table: Table): void {
  const node = table.collapsed ? nodeForTable(doc, table) : undefined;
  if (!node || !table.collapsed) return;
  table.x = node.x + table.collapsed.x;
  table.y = node.y + table.collapsed.y;
}

/** Folded tables go where their connectors went. */
export function syncCollapsed(doc: HarnessDoc): void {
  for (const table of doc.tables) placeCollapsed(doc, table);
}

/** The field as a file has it. */
export function normalizeCollapsed(raw: unknown): Point | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { x, y } = raw as Partial<Point>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : undefined;
}
