/** Drawings on their way between a file and a project. */
import { fromState, tooWide, toState } from "@/collab/state";
import type { Json, Key } from "@/collab/types";
import { isConfig } from "@/core/config";
import { emptyDoc } from "@/core/doc";
import { settle } from "@/core/settled";
import { Store } from "@/core/store";
import { t } from "@/i18n";
import { readDocFile, saveDocToFile } from "@/io/file";
import { startingCatalogs } from "@/ui/catalog";

type Pieces = [Key, Json][];

/** What the editor makes of a drawing when it opens it, older ones brought up to date included. */
function opened(raw: unknown): Pieces {
  const store = new Store();
  store.load(raw);
  settle(store.doc);
  const state = [...toState(store.doc)];
  // what is beyond that would be left out without a word
  if (tooWide(state.map(([key, value]) => ({ key, value })))) throw new Error(t("live.problem.tooWide"));
  return state;
}

export async function drawingFromFile(file: File): Promise<{ name: string; state: Pieces }> {
  const raw = await readDocFile(file);
  if (isConfig(raw)) throw new Error(t("config.notDrawing"));
  return { name: file.name.replace(/\.json$/i, ""), state: opened(raw) };
}

/** The same as File → New gives somebody who works alone. */
export const blankDrawing = (): Pieces => opened({ ...emptyDoc(), tables: startingCatalogs(t) });

export const saveDrawing = (name: string, state: Pieces): void =>
  saveDocToFile(fromState(new Map(state)), name);
