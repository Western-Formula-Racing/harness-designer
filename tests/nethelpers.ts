import { normalizeDoc } from "@/core/normalize";
import { adoptNets } from "@/core/nets";
import type { HarnessDoc } from "@/core/types";

export type PinRow = { cav: string; net?: string; color?: string; to?: string; pin?: string };

/** Connectors round one junction, each on a branch of its own length, with the given pin-outs. */
export function star(
  connectors: Record<string, PinRow[]>,
  extra: Record<string, unknown> = {},
  lengths: Record<string, string> = {},
): HarnessDoc {
  const names = Object.keys(connectors);
  const doc = normalizeDoc({
    nodes: [
      { id: "J", x: 0, y: 0, kind: "junction" },
      ...names.map((name, i) => ({
        id: `n${name}`,
        x: Math.round(300 * Math.cos((i * 2 * Math.PI) / names.length)),
        y: Math.round(300 * Math.sin((i * 2 * Math.PI) / names.length)),
        kind: "connector",
        name,
        style: "plug",
      })),
    ],
    segments: names.map((name, i) => ({
      id: `s${name}`,
      a: `n${name}`,
      b: "J",
      len: lengths[name] ?? `${(i + 1) * 100} mm`,
    })),
    tables: names.map((name) => table(name, connectors[name]!)),
    ...extra,
  });
  // names in a Net column are only nets once the drawing is told to use them
  adoptNets(doc);
  return doc;
}

export const table = (name: string, rows: PinRow[]): Record<string, unknown> => ({
  id: `t${name}`,
  x: 0,
  y: 0,
  kind: "table",
  title: name,
  node: `n${name}`,
  head: ["Cavity", "Net", "Colour", "Section", "Wire type", "To", "PIN"],
  rows: rows.map((r) => [r.cav, r.net ?? "", r.color ?? "", "", "", r.to ?? "", r.pin ?? ""]),
});

/** One cell of a pin-out, by connector, row and heading. */
export function at(doc: HarnessDoc, name: string, row: number, heading: string): string {
  const t = doc.tables.find((x) => x.title === name)!;
  return t.rows[row]?.[t.head!.indexOf(heading)] ?? "";
}

/** Where each row of a connector goes: `B.1`, `S1` or nothing. */
export const goes = (doc: HarnessDoc, name: string): string[] =>
  doc.tables
    .find((x) => x.title === name)!
    .rows.map((_, i) => [at(doc, name, i, "To"), at(doc, name, i, "PIN")].filter(Boolean).join("."));
