/**
 * The drawing kept in the browser, with the link to its file.
 *
 * The two are only of use as a pair: an old drawing beside the newer state of
 * its file passes for an up-to-date one when the page is loaded again, and the
 * next autosave writes it over the file. So the link is never written alone, and
 * where either of the two cannot be written no link is left.
 */
import { normalizeDoc } from "@/core/normalize";
import type { HarnessDoc } from "@/core/types";
import { LINK_KEY, parseLink } from "./filelink";
import type { FileLink } from "./filelink";
import { DOC_KEY } from "./storage";
import type { SaveResult } from "./storage";

/** Where a drawing that could not be read is put, before another takes its place. */
export const UNREADABLE_KEY = "harness.doc.unreadable";

/**
 * The fingerprint of the drawing that Open may replace without a question. It
 * names one exact text, so it cannot vouch for a drawing it was not written with.
 */
export const SAFE_KEY = "harness.safe";

/** Quiet time after the last change before it is written. */
const DELAY_MS = 250;

export interface AutosaveOptions {
  storage: {
    get(key: string): string | null;
    set(key: string, value: string): SaveResult;
    remove(key: string): void;
  };
  doc(): HarnessDoc;
  /** the file of the drawing, null for none, undefined while that is not known yet */
  link(): FileLink | null | undefined;
  /** the fingerprint of the drawing as it last was in a file, or as it began, undefined while that is not known yet */
  safe(): string | undefined;
  /** a drawing other than the one that was there has been written */
  onSaved(): void;
  onFailed(result: Exclude<SaveResult, "ok">): void;
}

export interface Restored {
  doc: HarnessDoc | null;
  link: FileLink | null;
  /** what `safe` gave when the drawing was written, empty when that is not known */
  safe: string;
  /** there was a drawing, but it could not be read, and a copy of it has been kept */
  unreadable: boolean;
}

export interface Autosave {
  /** what the last page left; to be asked before anything is written */
  restore(): Restored;
  /** writes the drawing and its link a moment after the last call */
  queue(): void;
  /** writes them now */
  save(): void;
  /** writes them now if they were waiting to be */
  flush(): void;
}

export function createAutosave(options: AutosaveOptions): Autosave {
  const { storage } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** why the drawing that is there must stay: it can be neither read nor copied */
  let blocked: Exclude<SaveResult, "ok"> | null = null;

  const save = (): void => {
    clearTimeout(timer);
    timer = undefined;
    const text = JSON.stringify(options.doc());
    const known = storage.get(DOC_KEY) === text;
    const result = blocked ?? (known ? "ok" : storage.set(DOC_KEY, text));
    if (result !== "ok") {
      storage.remove(LINK_KEY);
      storage.remove(SAFE_KEY);
      options.onFailed(result);
      return;
    }
    const link = options.link();
    if (link === null || (link && storage.set(LINK_KEY, JSON.stringify(link)) !== "ok")) {
      storage.remove(LINK_KEY);
    }
    const safe = options.safe();
    if (safe !== undefined && storage.set(SAFE_KEY, safe) !== "ok") storage.remove(SAFE_KEY);
    if (!known) options.onSaved();
  };

  return {
    restore() {
      const saved = storage.get(DOC_KEY);
      if (!saved) return { doc: null, link: null, safe: "", unreadable: false };
      try {
        const doc = normalizeDoc(JSON.parse(saved));
        const safe = storage.get(SAFE_KEY) ?? "";
        return { doc, link: parseLink(storage.get(LINK_KEY)), safe, unreadable: false };
      } catch {
        const copied = storage.set(UNREADABLE_KEY, saved);
        if (copied !== "ok") blocked = copied;
        // without its drawing the link would hand the file to whatever is shown instead
        return { doc: null, link: null, safe: "", unreadable: copied === "ok" };
      }
    },
    queue() {
      clearTimeout(timer);
      timer = setTimeout(save, DELAY_MS);
    },
    save,
    flush() {
      if (timer !== undefined) save();
    },
  };
}
