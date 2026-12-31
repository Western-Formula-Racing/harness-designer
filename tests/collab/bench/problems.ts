/**
 * What is wrong with a drawing whoever drew it: found here without the check of the
 * app, and then by the check as well.
 */
import { catalogOf, entryRow } from "@/core/catalog";
import { cavityTables, cell, isAutoLinkEnabled, isBlankCell } from "@/core/cavity";
import { fixedType } from "@/core/fixedpins";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { goesTo, places, stable } from "./facts";
import { asStore, markColumn } from "./marks";

/** Past this many rows the check of the app takes longer than everything else together. */
const CHECKED_ROWS = 400;

/** Values of a message that grow with a fault that was there: a net that was open is still the same open net. */
const LISTS = { list: undefined, n: undefined, cavities: undefined, pins: undefined };

export function problems(doc: HarnessDoc): Set<string> {
  const out = new Set<string>();
  const nodes = new Set(doc.nodes.map((n) => n.id));
  const segments = new Set(doc.segments.map((s) => s.id));
  const twice = (what: string, names: readonly string[]): void => {
    const seen = new Set<string>();
    for (const name of names) {
      if (name && seen.has(name)) out.add(`two ${what} are called ${name}`);
      seen.add(name);
    }
  };
  const lower = (name: string | undefined): string => (name ?? "").trim().toLowerCase();
  twice(
    "connectors",
    doc.nodes.map((n) => lower(n.name)),
  );
  twice(
    "tables",
    doc.tables.filter((t) => t.kind === "table").map((t) => lower(t.title)),
  );
  twice(
    "nets",
    (doc.nets ?? []).map((n) => lower(n.name)),
  );
  twice(
    "cables",
    (doc.cables ?? []).map((c) => lower(c.name)),
  );
  twice(
    "nodes (by id)",
    doc.nodes.map((n) => n.id),
  );
  twice(
    "branches (by id)",
    doc.segments.map((s) => s.id),
  );
  twice(
    "tables (by id)",
    doc.tables.map((t) => t.id),
  );
  twice(
    "branches (by their ends)",
    doc.segments.map((s) => [s.a, s.b].sort().join(" ")),
  );
  twice(
    "title blocks or catalogues",
    doc.tables.filter((t) => t.kind !== "table").map((t) => t.kind),
  );
  const marks = doc.tables.flatMap((t) => {
    const col = markColumn(t);
    return col < 0 ? [] : t.rows.map((row) => row[col] ?? "");
  });
  twice("rows (by mark)", marks);

  for (const s of doc.segments) {
    for (const end of [s.a, s.b])
      if (!nodes.has(end)) out.add(`branch ${s.id} ends at node ${end}, which is gone`);
  }
  for (const i of doc.inlines)
    if (!segments.has(i.seg)) out.add(`label ${i.id} is on branch ${i.seg}, which is gone`);
  for (const t of doc.tables) {
    if (t.node && !nodes.has(t.node)) out.add(`table ${t.id} is of node ${t.node}, which is gone`);
  }
  const plugged = new Set<string>();
  for (const m of doc.modules ?? []) {
    for (const s of m.sockets) {
      if (!s.node) continue;
      if (!nodes.has(s.node)) out.add(`socket ${s.id} holds node ${s.node}, which is gone`);
      if (plugged.has(s.node)) out.add(`node ${s.node} is plugged in twice`);
      plugged.add(s.node);
    }
  }
  for (const n of doc.nodes) {
    if (n.mate && doc.nodes.find((o) => o.id === n.mate)?.mate !== n.id)
      out.add(`mate of ${n.id} does not answer`);
  }

  const housings = catalogOf(doc, "housings");
  const terminations = catalogOf(doc, "terminations");
  const lists = (list: readonly { name: string }[] | undefined): Set<string> | undefined =>
    list && new Set(list.map((x) => lower(x.name)));
  const nets = lists(doc.nets);
  const cables = lists(doc.cables);
  const tables = cavityTables(doc);
  const place = places(doc, tables);
  const rows = tables
    .filter((ct) => isAutoLinkEnabled(ct.table))
    .flatMap((ct) =>
      ct.table.rows.map((row) => ({
        ct,
        row,
        pin: `${place(ct.owner)}.${cell(row, ct.cols.cavity)}`,
        goes: goesTo(row, ct, place),
      })),
    );
  const written = new Set(rows.map(({ pin, goes }) => `${pin} ${goes}`));
  const pins = new Set(rows.map(({ pin }) => pin));
  const tracked = new Set(tables.filter((ct) => isAutoLinkEnabled(ct.table)).map((ct) => place(ct.owner)));
  for (const { ct, row, pin, goes } of rows) {
    if (goes.startsWith('"') && !isBlankCell(goes.slice(1, -1)))
      out.add(`${pin} goes to ${goes}, which is not on the drawing`);
    const at = /^(<.*>)\.[^.]*$/.exec(goes)?.[1];
    if (at && tracked.has(at)) {
      if (!pins.has(goes)) out.add(`${pin} goes to ${goes}, and there is no such pin`);
      else if (!written.has(`${goes} ${pin}`))
        out.add(`half a wire: ${pin} goes to ${goes} and that does not say so`);
    }
    const net = cell(row, ct.cols.net);
    if (nets && !isBlankCell(net) && !nets.has(lower(net)))
      out.add(`${pin} is on net ${net}, which is not in the list`);
    const cable = cell(row, ct.cols.cable);
    if (cables && !isBlankCell(cable) && !cables.has(lower(cable)))
      out.add(`${pin} is in cable ${cable}, which is not in the list`);
    const contact = cell(row, ct.cols.termination);
    if (terminations && !isBlankCell(contact) && entryRow(terminations, contact) < 0)
      out.add(`${pin} has contact ${contact}, which is not in the list`);
  }
  for (const table of doc.tables) {
    if (table.housing && (!housings || entryRow(housings, table.housing) < 0))
      out.add(`table ${table.id} has housing ${table.housing}, which is not in the list`);
    const type = fixedType(table);
    const ct = type && tables.find((o) => o.table === table);
    if (!type || !ct) continue;
    const has = new Set(table.rows.map((row) => cell(row, ct.cols.cavity)));
    for (const label of type.labels)
      if (!has.has(label)) out.add(`table ${table.id} has lost pin ${label} of its ${type.id}`);
    for (const label of has)
      if (!type.labels.includes(label))
        out.add(`table ${table.id} has pin ${label}, which a ${type.id} has not`);
  }

  if (marks.length <= CHECKED_ROWS && rows.length <= CHECKED_ROWS) {
    for (const issue of validateDoc(doc, (key, values) => `${key} ${stable({ ...values, ...LISTS })}`)) {
      out.add(`check: ${issue.message}`);
    }
  }
  return out;
}

/** The drawing without what every browser works out for itself. */
export function sent(doc: HarnessDoc): string {
  return stable({ ...doc, tables: doc.tables.map((table) => ({ ...table, beyond: undefined })) })!;
}

/** Whether the values that follow from the others are what the app would work out now. */
export function isSettled(doc: HarnessDoc): boolean {
  return sent(asStore(JSON.parse(JSON.stringify(doc)) as HarnessDoc)) === sent(doc);
}
