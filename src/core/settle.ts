/**
 * What is worked out again after every change to the document, in one place and
 * in one order, because an edit, the end of a drag and the opening of a file all
 * have to leave the document in the same state.
 */
import { syncCables } from "./cables";
import { syncCanSplices } from "./canbus";
import { syncCatalogs } from "./catalog";
import { syncCollapsed } from "./collapse";
import { syncDefaults } from "./filldefaults";
import { syncModules } from "./modules";
import { syncNets } from "./nets";
import { syncBeyond } from "./pininfo";
import { applyScale } from "./scale";
import type { HarnessDoc } from "./types";
import { syncLengths } from "./wirelengths";

/** Brings what follows from the rest of the document in step with it. Running it twice changes nothing more. */
export function syncDerived(doc: HarnessDoc): void {
  syncNets(doc);
  syncDefaults(doc);
  syncCables(doc);
  syncLengths(doc);
  // before the scale, which leaves alone what is plugged in and measures the rest from there
  syncModules(doc);
  applyScale(doc);
  syncCollapsed(doc);
  syncCatalogs(doc);
  syncBeyond(doc);
  syncCanSplices(doc);
}
