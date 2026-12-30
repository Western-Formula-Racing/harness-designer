import { findNode, tableForNode, titleMatchesName, titleProblem } from "./doc";
import { renameNode } from "./graphedit";
import type { HarnessDoc } from "./types";

export interface RenameOutcome {
  /** the name as it is written: a cell cannot refer to one with a space or a dot in it */
  name: string;
  /** another node has the name, or the connector's table would share its title with another */
  taken: boolean;
  /** cells of the tables that followed the rename */
  updated: number;
}

/**
 * Gives a connector the name somebody typed, wherever they typed it.
 *
 * Splices, rings and junctions go by the same rule, since cells and routes find
 * them by name too. A name left as it was is accepted whatever it is, so a file
 * from before the rule stays editable, and clearing one is not a duplicate of
 * the others without a name. Mutates the document unless the name is taken.
 */
export function renameConnector(doc: HarnessDoc, nodeId: string, typed: string): RenameOutcome {
  const node = findNode(doc, nodeId);
  const old = node?.name.trim() ?? "";
  if (!node || typed.trim() === old) return { name: old, taken: false, updated: 0 };

  const name = typed.trim().replace(/[\s.]+/g, "_");
  if (name) {
    const key = name.toLowerCase();
    const table = tableForNode(doc, nodeId);
    // the title follows the name only when it starts with it
    const title = table && titleMatchesName(table.title, old) ? name + table.title!.slice(old.length) : "";
    const taken =
      doc.nodes.some((n) => n.id !== nodeId && n.name.trim().toLowerCase() === key) ||
      (!!table && !!title && titleProblem(doc, table, title) === "taken");
    if (taken) return { name, taken, updated: 0 };
  }
  return { name, taken: false, updated: renameNode(doc, node, name) };
}
