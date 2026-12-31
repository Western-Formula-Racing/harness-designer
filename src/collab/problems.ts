import { netKey } from "@/core/netgraph";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import type { Translate } from "@/i18n";
import type { Wiring } from "./wiring";

/** Tells two messages apart, whatever language the app is in. */
const asWritten: Translate = (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key);

/**
 * Everything that is wrong with a drawing, each fault as one text, so that two
 * drawings can be compared. Besides what the check of the app reports this has
 * ids that lead nowhere, wires written at one end only and names given twice.
 */
export function problemsOf(doc: HarnessDoc, wiring: Wiring): Set<string> {
  const found = new Set(validateDoc(doc, asWritten).map((issue) => `${issue.rule} ${issue.message}`));

  const nodes = new Set(doc.nodes.map((node) => node.id));
  const segments = new Set(doc.segments.map((segment) => segment.id));
  const needs = (there: boolean, what: string, id: string): void => {
    if (!there) found.add(`${what} is on ${id}, which does not exist`);
  };
  for (const { id, a, b } of doc.segments) {
    needs(nodes.has(a), `segment ${id}`, a);
    needs(nodes.has(b), `segment ${id}`, b);
  }
  for (const { id, seg } of doc.inlines) needs(segments.has(seg), `inline ${id}`, seg);
  for (const { id, node } of doc.tables) if (node) needs(nodes.has(node), `table ${id}`, node);
  for (const { id, mate } of doc.nodes) if (mate) needs(nodes.has(mate), `node ${id}`, mate);
  for (const { id, sockets } of doc.modules ?? []) {
    for (const { node } of sockets) if (node) needs(nodes.has(node), `module ${id}`, node);
  }

  for (const [at, { half }] of wiring.ends) if (half) found.add(`${at} is a wire with one end`);

  const once = (what: string, names: readonly string[]): void => {
    const seen = new Set<string>();
    for (const name of names) {
      if (name && seen.has(name)) found.add(`two ${what} called ${name}`);
      seen.add(name);
    }
  };
  once(
    "connectors",
    doc.nodes.map((node) => node.name.trim()),
  );
  once(
    "nets",
    (doc.nets ?? []).map((net) => netKey(net.name)),
  );
  once(
    "cables",
    (doc.cables ?? []).map((cable) => netKey(cable.name)),
  );
  // of these a file has one, and whatever comes second is gone when it is opened again
  once(
    "tables of the kind",
    doc.tables.map(({ kind }) => (kind === "table" ? "" : kind)),
  );
  once(
    "branches",
    doc.segments.map(({ a, b }) => [a, b].sort().join(" ")),
  );
  for (const { id, kind, rows } of doc.tables) {
    if (kind === "housings" || kind === "terminations")
      once(
        `${kind} in ${id}`,
        rows.map((row) => netKey(row[0] ?? "")),
      );
  }
  for (const list of [doc.nodes, doc.segments, doc.inlines, doc.tables, doc.modules ?? []]) {
    once(
      "things",
      list.map(({ id }) => id),
    );
  }
  return found;
}
