/**
 * Right-click menu entries, built for whatever was clicked.
 *
 * The menu is the editor's command centre: it gathers the actions that, in a
 * properties panel, would sit far from where the user is actually working.
 * Every action touching the document goes through `store.edit`, so it stays a
 * single undo step.
 */
import { findInline, findNode, findSegment, findTable } from "@/core/doc";
import { findModule } from "@/core/modules";
import { menuContributors } from "../menu";
import type { MenuItem } from "../menu";
import { backgroundItems } from "./background";
import { inlineItems, segmentItems } from "./branch";
import { clipboardItems } from "./clipboard";
import { nodeItems } from "./connector";
import { moduleItems } from "./module";
import { tableItems } from "./table";
import type { AppContext } from "@/app/context";
import type { Point, Selection } from "@/core/types";

/** The cell the right click landed on, when the target is a table. */
export interface MenuCell {
  row: number;
  /** absent for a pin in the picture of a connector, which is a row and no one cell of it */
  col?: number;
}

export function contextMenuItems(
  app: AppContext,
  target: Selection | null,
  world: Point,
  cell?: MenuCell,
): MenuItem[] {
  const items = target ? itemsForTarget(app, target, world, cell) : backgroundItems(app, world);
  // Copying and pasting are about the pointer, not about what was clicked, so
  // they belong to every menu and always at the end of it, in one place the eye
  // learns rather than in four different ones.
  const both = clipboardItems(app, target, world);
  if (both.length) items.push({ separator: true }, ...both);
  const contributed = contributedItems(app, target, world);
  if (contributed.length) items.push({ separator: true }, ...contributed);
  return items;
}

/** If the element is gone, the document having changed under the menu, fall back to the sheet. */
function itemsForTarget(app: AppContext, target: Selection, world: Point, cell?: MenuCell): MenuItem[] {
  switch (target.type) {
    case "node":
      return findNode(app.doc, target.id) ? nodeItems(app, target.id) : backgroundItems(app, world);
    case "segment":
      return findSegment(app.doc, target.id)
        ? segmentItems(app, target.id, world)
        : backgroundItems(app, world);
    case "inline":
      return findInline(app.doc, target.id) ? inlineItems(app, target.id) : backgroundItems(app, world);
    case "table":
      return findTable(app.doc, target.id)
        ? tableItems(app, target.id, cell?.row, cell?.col)
        : backgroundItems(app, world);
    case "module":
      return findModule(app.doc, target.id) ? moduleItems(app, target.id) : backgroundItems(app, world);
    default:
      return backgroundItems(app, world);
  }
}

/**
 * Entries added from outside. Contributions come through the single registry in
 * `menu.ts`, which is also where plugins register by way of the host. A plugin
 * error must never stop the menu from opening.
 */
function contributedItems(app: AppContext, target: Selection | null, world: Point): MenuItem[] {
  const out: MenuItem[] = [];
  for (const contributor of menuContributors()) {
    try {
      const items = contributor({ target, world, app });
      if (Array.isArray(items)) out.push(...items);
    } catch (err) {
      console.error("[harness] a menu contribution failed", err);
    }
  }
  return out;
}
