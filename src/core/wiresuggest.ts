/**
 * Where a pin with a net and no wire probably goes: the match that the list
 * under To puts at the top, worked out for every pin at once so that it can be
 * shown without opening the list.
 *
 * It is only ever offered. Nothing of it is written in the document, so it is
 * not in the wire list, the check or an export until somebody takes it.
 */
import { cavityTables, cell } from "./cavity";
import { connectAll, detailsConflict } from "./rewire";
import type { RowAt } from "./rewire";
import type { HarnessDoc } from "./types";
import { openPlaces } from "./wiretargets";

export type WireSuggestion =
  /** the one place that fits: `C3.2`, or a splice by its name */
  | { to: string; options?: never }
  /** how many fit equally well, which is for the person to choose from */
  | { options: number; to?: never };

export type RowSuggestions = ReadonlyMap<number, WireSuggestion>;

/** By table, what to suggest for each row that has a net and no wire. */
export function suggestedWires(doc: HarnessDoc): Map<string, Map<number, WireSuggestion>> {
  const out = new Map<string, Map<number, WireSuggestion>>();
  if (!doc.nets?.length) return out;
  const places = openPlaces(doc);
  for (const pin of places.open) {
    let best = -1;
    let options = 0;
    let to = "";
    for (const place of places.fitting(pin)) {
      if (place.rank < best) continue;
      if (place.rank > best) [best, options, to] = [place.rank, 0, place.to];
      options++;
    }
    if (!options) continue;
    let rows = out.get(pin.tableId);
    if (!rows) out.set(pin.tableId, (rows = new Map<number, WireSuggestion>()));
    rows.set(pin.row, options === 1 ? { to } : { options });
  }
  return out;
}

/** How many wires taking every suggestion of a table would make: two pins offered the same one make one. */
export function suggestionCount(rows: RowSuggestions | undefined): number {
  const taken = new Set<string>();
  let hubs = 0;
  for (const { to } of rows?.values() ?? []) {
    if (!to) continue;
    if (to.includes(".")) taken.add(to);
    else hubs++;
  }
  return taken.size + hubs;
}

/**
 * Takes the suggestions of a table that were on show, and no more: a pin that had
 * several to choose from is still to be chosen when the others are taken. One
 * whose two ends disagree on colour or size is left, because that is a question.
 * Mutates the document, so it has to be called from inside a store edit.
 */
export function takeSuggestions(doc: HarnessDoc, tableId: string): { made: number; differ: number } {
  const rows = suggestedWires(doc).get(tableId);
  const ct = cavityTables(doc).find(({ table }) => table.id === tableId);
  const wires: { from: string; to: string; at: RowAt }[] = [];
  const used = new Set<string>();
  let differ = 0;
  for (const [row, { to }] of rows ?? []) {
    if (!ct || !to || used.has(to)) continue;
    const from = `${ct.owner}.${cell(ct.table.rows[row], ct.cols.cavity)}`;
    const at = { tableId, row };
    // a splice takes any number of wires, and a pin one: asked about or not, this one is spoken for
    if (to.includes(".")) used.add(to);
    if (detailsConflict(doc, { kind: "new", from }, to, at)) {
      differ++;
      continue;
    }
    wires.push({ from, to, at });
  }
  return { made: connectAll(doc, wires), differ };
}
