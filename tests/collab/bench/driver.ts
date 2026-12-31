/**
 * What the bench needs of live editing to test it. Whoever connects the real thing
 * writes one `Driver`; the bench never looks further in than this.
 *
 * Nothing may move by itself: a message waits until the bench delivers it, and time
 * passes only in `tick`. Any function may answer with a promise.
 */
import type { HarnessDoc } from "@/core/types";

export type Later<T> = T | Promise<T>;

export type Mutate = (doc: HarnessDoc) => void;

/** What became of an edit at the moment it was made. */
export type Did =
  /** it is on the screen of whoever made it, and on its way under this id */
  | { did: "made"; id: string }
  /** it changed nothing, so there is nothing to send and nothing to undo */
  | { did: "nothing" }
  /** it was turned down before it was sent, and there is a notice with this id */
  | { did: "refused"; id: string }
  /** there is no connection, so editing is paused and nothing changed */
  | { did: "paused" };

/** Something the person was told: an edit of theirs did not go in. */
export interface Notice {
  /** the id `edit`, `endLive`, `undo` or `redo` gave */
  edit: string;
  /** the words, in any language or as a message key; empty ones count as saying nothing */
  text: string;
}

/** One open window. */
export interface Client {
  /** the live document, as `store.doc` */
  doc(): HarnessDoc;
  /**
   * Called as an editor, a menu, a dialog or a drag opens. What it gives back is
   * handed to `edit` when that is committed.
   */
  open(): unknown;
  /**
   * One undoable change, as `store.edit`: the change, then what the store brings in
   * step after every edit. `anchored` says that the change finds its row by the array
   * it held since opening and not by a number.
   */
  edit(mutate: Mutate, label: string, how?: { opened?: unknown; anchored?: boolean }): Later<Did>;
  /** A drag, as the three functions of the store with these names. `opened` was given by `open` before it began. */
  beginLive(opened: unknown): void;
  live(mutate: Mutate): void;
  endLive(label: string): Later<Did>;
  undo(): Later<Did>;
  redo(): Later<Did>;
  /** everything this person was told since the window opened, oldest first */
  notices(): readonly Notice[];
  /** the connection breaks: what was on its way in either direction is lost */
  cut(): Later<void>;
  /** the connection is made again */
  back(): Later<void>;
}

/** An edit the server took. */
export interface Accepted {
  seq: number;
  /** the id the client gave it */
  id: string;
  /** the drawing at this number, worked out from what the server holds and not taken from a browser */
  doc(): HarnessDoc;
}

export interface Project {
  /** opens one more window, holding the newest drawing when it returns */
  join(): Later<Client>;
  /** Delivers the oldest message a client sent, or the oldest one waiting for it. False when there is none. */
  deliver(client: Client, way: "up" | "down"): Later<boolean>;
  /** Lets this many milliseconds pass for every timer of the browsers and the server. */
  tick(ms: number): Later<void>;
  /** how many edits the browsers have sent so far, those sent again included */
  sent(): number;
  /** every edit taken so far, in order */
  log(): readonly Accepted[];
  /** gives back what the project holds, such as a folder on disk */
  close(): Later<void>;
}

export interface Driver {
  name: string;
  /** false when it is allowed to replace the document or its rows; the real thing never is */
  inPlace: boolean;
  /** a project holding this drawing, which has been through `normalizeDoc`, with nobody in it */
  start(doc: HarnessDoc): Later<Project>;
}
