/**
 * What a change is about besides the place it is made in: the connector a wire
 * goes to, the note a number stands for, the branch a label is measured along.
 */
import { cell, tableColumns } from "@/core/cavity";
import { notesIn, notesTable } from "@/core/doc";
import { netKey, rowNet } from "@/core/netgraph";
import type { HarnessDoc, Table } from "@/core/types";
import type { Drawing } from "./drawing";
import { entryKey, refOf, refsIn, refsOf, rowsKey, same, schematicEntry, unpart, type Place } from "./state";
import type { Json } from "./types";
import { rowAt, rowsOfPin, type WireEnd } from "./wiring";

/* ============================ where a change is ============================ */

/** The entry a change is inside of, `node/n4`, and the row, `table/t2/r7`. */
export const entryOf = (place: Place): string | null =>
  place.on === "entry"
    ? `${place.kind}/${place.ref}`
    : place.on === "cell" || place.on === "rows"
      ? `table/${place.ref}`
      : null;
export const rowOf = (place: Place): string | null =>
  place.on === "cell" ? rowAt(place.ref, place.row) : null;

/* ============================ what it refers to ============================ */

/** What a value refers to: entries as `node/n4`, rows as `t2/r7`. */
export function pointsTo(drawing: Drawing, place: Place, value: Json | undefined): string[] {
  if (value === undefined) return [];
  const { named, ends } = drawing.wiring;
  const connector = (name: unknown): string[] =>
    typeof name === "string" ? (named.get(name.trim().split(".")[0]!) ?? []) : [];
  if (place.on === "cell") {
    const at = rowAt(place.ref, place.row);
    const end = ends.get(at);
    const table = drawing.table(place.ref);
    if (!table) return [];
    const cols = tableColumns(table);
    const text = String(value).trim();
    if (place.col === cols.net) return [`net/${refNamed(drawing.doc.nets, text)}`];
    if (place.col === cols.cable) return [`cable/${refNamed(drawing.doc.cables, text)}`];
    if (place.col === cols.termination) return rowsMeant(drawing, place, value);
    if (!end || (place.col !== cols.dest && place.col !== cols.destPin)) return [];
    return end.far ? [end.far, ...end.reaches] : end.reaches;
  }
  if (place.on === "schematic") return connector(schematicEntry(place.ref, value)[0]);
  if (place.on !== "entry") return [];
  const node = (id: unknown): string[] => (typeof id === "string" && id ? [`node/${refOf(id)}`] : []);
  const each = (read: (entry: Record<string, unknown>) => string[]): string[] =>
    Array.isArray(value) ? value.flatMap((entry) => read(entry as Record<string, unknown>)) : [];
  switch (`${place.kind}.${place.field}`) {
    case "segment.a":
    case "segment.b":
    case "table.node":
    case "node.mate":
      return node(value);
    case "inline.seg":
      return [`segment/${refOf(String(value))}`];
    case "module.sockets":
      return each((socket) => [
        ...node(socket["node"]),
        ...((socket["pins"] ?? []) as { net?: string }[]).flatMap(({ net }) =>
          net ? [`net/${refNamed(drawing.doc.nets, net)}`] : [],
        ),
      ]);
    case "net.from":
      return connector(value);
    case "net.order":
      return Array.isArray(value) ? value.flatMap(connector) : [];
    case "cable.grounds":
      return each((ground) => [...connector(ground["end"]), ...connector(ground["to"])]);
    default:
      return rowsMeant(drawing, place, value);
  }
}

/** The rows of a list that a value picks by name or by number: a contact, a housing, a note. */
export function rowsMeant(drawing: Drawing, place: Place, value: Json | undefined): string[] {
  if (typeof value !== "string") return [];
  const { doc } = drawing;
  const catalog = (kind: Table["kind"]): string[] =>
    rowsCalled(
      drawing,
      doc.tables.find((table) => table.kind === kind),
      [value],
    ).slice(0, 1);
  if (place.on === "cell") {
    const table = drawing.table(place.ref);
    return table && place.col === tableColumns(table).termination ? catalog("terminations") : [];
  }
  if (place.on !== "entry") return [];
  if (place.kind === "table" && place.field === "housing") return catalog("housings");
  return place.field === "refs" ? rowsCalled(drawing, notesTable(doc), notesIn(value)) : [];
}

/** The net and the cable that a row names. */
export function namedIn(drawing: Drawing, { table: ref, row: name }: WireEnd): string[] {
  const { doc, state } = drawing;
  const table = drawing.table(ref)!;
  const row = table.rows[refsIn(state, rowsKey(ref)).indexOf(name)]!;
  const cols = tableColumns(table);
  const [net, cable] = [rowNet(row, cols.net), cell(row, cols.cable)];
  return [
    ...(net ? [`net/${refNamed(doc.nets, net)}`] : []),
    ...(cable ? [`cable/${refNamed(doc.cables, cable)}`] : []),
  ];
}

/* ============================ by name ============================ */

/** Names are the same whatever their case, as the app takes them for nets and cables. */
export const asWord = netKey;

/** Every name that may be in a value: each text in it, and `C1` out of `C1.3`. */
export function wordsIn(value: Json | undefined): string[] {
  if (typeof value === "string") {
    const text = asWord(value);
    const points = [...text].flatMap((char, i) => (char === "." ? [text.slice(0, i)] : []));
    return text ? [text, ...points] : [];
  }
  return value && typeof value === "object" ? Object.values(value).flatMap(wordsIn) : [];
}

/** The name in the key of what goes by its name: nets, cables, and the boxes of the schematic. */
export const namedBy = (place: Place): string[] =>
  place.on === "schematic" || (place.on === "entry" && (place.kind === "net" || place.kind === "cable"))
    ? [asWord(unpart(place.ref))]
    : [];

/** Nets, cables and catalogue entries are found the way the app finds them, whatever the case. */
function refNamed(list: readonly { name: string }[] | undefined, name: string): string {
  const at = (list ?? []).findIndex((x) => netKey(x.name) === netKey(name));
  return at < 0 ? refOf(name) : refOf(list![at]!.name);
}

/** The rows of a table that have one of these in their first column. */
function rowsCalled({ doc, state }: Drawing, table: Table | undefined, names: readonly string[]): string[] {
  if (!table || !names.length) return [];
  const ref = refsOf("tables", doc.tables)[doc.tables.indexOf(table)]!;
  const rows = refsIn(state, rowsKey(ref));
  const wanted = new Set(names.map(netKey));
  return table.rows.flatMap((row, i) => (wanted.has(netKey(row[0] ?? "")) ? [rowAt(ref, rows[i]!)] : []));
}

/** The rows of the pins that a shield is grounded at, and of the pins they are mated with. */
export function groundedAt({ doc, wiring }: Drawing, grounds: Json | undefined): WireEnd[] {
  if (!Array.isArray(grounds)) return [];
  return grounds.flatMap((ground) => {
    const ends = rowsOfPin(wiring, (ground as { to?: unknown }).to);
    const mated = ({ owner, pin }: WireEnd): WireEnd[] =>
      wiring.pins.get(`${mateOf(doc, owner)}${pin.slice(owner.length)}`) ?? [];
    return [...ends, ...ends.flatMap(mated)];
  });
}

/** The connector that `node/n4` is mated with. */
export function mateOf(doc: HarnessDoc, node: string): string | null {
  const mate = doc.nodes.find(({ id }) => `node/${refOf(id)}` === node)?.mate;
  return mate ? `node/${refOf(mate)}` : null;
}

/** The branch that a change gives a length to, or puts a label on. */
export function measuredOn(drawing: Drawing, place: Place): string[] {
  if (place.on !== "entry") return [];
  if (place.kind === "segment") return place.field === "len" ? [`segment/${place.ref}`] : [];
  if (place.kind !== "inline" || (place.field !== "seg" && place.field !== "t")) return [];
  const branch = drawing.state.get(entryKey("inline", place.ref, "seg"));
  return typeof branch === "string" ? [`segment/${refOf(branch)}`] : [];
}

interface Socket {
  id: string;
  node?: string;
  pins: { pin: string }[];
}

/** The pins that a module says the net of, and that others have made it say another one of, or none. */
export function toldOtherwise(before: Json | undefined, after: Json | undefined): string[] {
  const [was, is] = [before, after].map((v) => (Array.isArray(v) ? v : []) as unknown as Socket[]);
  return was!.flatMap(({ id, node, pins }) => {
    if (!node) return [];
    const now = is!.find((socket) => socket.id === id);
    const kept = now?.node === node ? now.pins : [];
    return pins
      .filter((pin) => kept.every((other) => !same(other, pin)))
      .map(({ pin }) => `node/${refOf(node)}.${pin}`);
  });
}
