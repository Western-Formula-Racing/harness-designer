import { cell, ownerName, tableColumns } from "@/core/cavity";
import type { HarnessDoc, Table } from "@/core/types";
import type { Drawing } from "./drawing";
import { placeOf, refsOf, type EntryKind, type ListName } from "./state";
import { rowId } from "./rows";
import type { Key } from "./types";

const LIST: Readonly<Record<EntryKind, ListName>> = {
  node: "nodes",
  segment: "segments",
  inline: "inlines",
  table: "tables",
  module: "modules",
  net: "nets",
  cable: "cables",
};

const tableName = (doc: HarnessDoc, table: Table): string =>
  ownerName(doc, table) || (table.title ?? "").trim();

/**
 * What somebody calls the things some changes are about: `C1.3`, `GND`, `C2 – S1`.
 * They are looked up in the drawings in turn, since the last one may not have
 * them any more. What has no name is left out.
 */
export function placesOf(keys: readonly Key[], drawings: readonly Drawing[]): string[] {
  const indexes = drawings.map(({ doc }) => {
    const byRef = new Map<string, unknown>();
    for (const [kind, list] of Object.entries(LIST) as [EntryKind, ListName][]) {
      const entries: readonly unknown[] = doc[list] ?? [];
      refsOf(list, entries).forEach((ref, i) => byRef.set(`${kind}/${ref}`, entries[i]));
    }
    return { doc, byRef };
  });

  const name = (key: Key): string => {
    const place = placeOf(key);
    if (place.on !== "entry" && place.on !== "cell" && place.on !== "rows") return "";
    const kind = place.on === "entry" ? place.kind : "table";
    for (const { doc, byRef } of indexes) {
      const entry = byRef.get(`${kind}/${place.ref}`);
      if (!entry) continue;
      if (kind === "table") {
        const table = entry as Table;
        const owner = tableName(doc, table);
        const row = place.on === "cell" ? table.rows.find((r) => rowId(r) === place.row) : undefined;
        if (place.on === "cell" && !row) continue;
        const cavity = cell(row, tableColumns(table).cavity);
        return table.kind === "table" && cavity ? `${owner}.${cavity}` : owner;
      }
      if (kind === "segment") {
        const { a, b } = entry as { a: string; b: string };
        const ends = [a, b].map((id) => doc.nodes.find((node) => node.id === id)?.name.trim());
        return ends.filter(Boolean).join(" – ");
      }
      const { name: called, text } = entry as { name?: string; text?: string };
      return (called ?? text ?? "").trim();
    }
    return "";
  };
  return [...new Set(keys.map(name))].filter(Boolean);
}
