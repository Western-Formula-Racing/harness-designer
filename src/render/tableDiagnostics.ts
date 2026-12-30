import { otherSizeRows } from "@/core/filldefaults";
import { checkMates, mateNeeds } from "@/core/mates";
import { checkModules, neededNets } from "@/core/modules";
import { overrideRows } from "@/core/nets";
import { pinInfo } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import { checkWireEnds } from "@/core/wireends";
import type { TableMarks } from "./tables";

/** One snapshot per draw. Only wire conflicts belong in printed and exported tables. */
export function tableDiagnostics(doc: HarnessDoc, exporting = false) {
  const wireErrors = checkWireEnds(doc).rowsByTable;
  if (exporting) return { wireErrors, plugged: [], matings: [], marksFor: (): TableMarks => ({}) };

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
  return { wireErrors, plugged, matings, marksFor };
}
