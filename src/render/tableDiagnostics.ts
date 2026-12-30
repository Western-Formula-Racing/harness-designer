import { otherSizeRows } from "@/core/filldefaults";
import { checkMates, mateNeeds } from "@/core/mates";
import { checkModules, neededNets } from "@/core/modules";
import { overrideRows } from "@/core/nets";
import { pinInfo } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import { checkWireEnds } from "@/core/wireends";
import { suggestedWires } from "@/core/wiresuggest";
import type { RowSuggestions } from "@/core/wiresuggest";
import type { TableMarks } from "./tables";

/** One snapshot per draw. Only wire conflicts belong in printed and exported tables. */
export function tableDiagnostics(doc: HarnessDoc, exporting = false) {
  const wireErrors = checkWireEnds(doc).rowsByTable;
  const none: ReadonlyMap<string, RowSuggestions> = new Map();
  if (exporting)
    return { wireErrors, plugged: [], matings: [], offers: none, marksFor: (): TableMarks => ({}) };

  const plugged = checkModules(doc);
  const matings = checkMates(doc);
  const needs = new Map([...neededNets(plugged), ...mateNeeds(matings)]);
  const overrides = overrideRows(doc);
  const otherSizes = otherSizeRows(doc);
  const info = pinInfo(doc);
  const marksFor = (id: string): TableMarks => ({
    overrides: overrides.get(id),
    otherSizes: otherSizes.get(id),
    needs: needs.get(id),
    info,
  });
  const offers: ReadonlyMap<string, RowSuggestions> = suggestedWires(doc);
  return { wireErrors, plugged, matings, offers, marksFor };
}
