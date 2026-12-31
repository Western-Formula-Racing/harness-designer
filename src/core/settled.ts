import { normalizeConnectors, normalizeMates } from "./normalize";
import { syncDerived } from "./settle";
import type { HarnessDoc } from "./types";

/** Every drawing that was found to need more than one pass was at rest after the second. */
const PASSES = 3;

/**
 * Works out what follows from the rest of the drawing, until that changes nothing
 * more. One pass is not always enough: a contact symbol set at the end of it can
 * make a joining point of something the nets were read from at the start.
 *
 * In a shared project whoever makes an edit does this before it is taken, the
 * check of a merge does the same, and a project begins with it, so that all mean
 * the same by a drawing at rest. False when it is still moving after the last pass.
 */
export function settle(doc: HarnessDoc): boolean {
  let before = JSON.stringify(doc);
  for (let pass = 0; pass < PASSES; pass++) {
    normalizeConnectors(doc);
    normalizeMates(doc);
    syncDerived(doc);
    const after = JSON.stringify(doc);
    if (after === before) return true;
    before = after;
  }
  return false;
}
