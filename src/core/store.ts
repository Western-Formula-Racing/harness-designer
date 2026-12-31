import { dropEmptyTypeColumns, dropTerminations } from "./typecolumn";
import { syncDerived } from "./settle";
import { cloneDoc, emptyDoc } from "./doc";
import { normalizeConnectors, normalizeDoc, normalizeMates } from "./normalize";
import { settle } from "./settled";
import { moveNotesToLength, type MovedLengths } from "./wirelengths";
import type { HarnessDoc, Selection, Viewport } from "./types";

export type ToolName = "select" | "branch";

export interface StoreEvents {
  /** the document changed and the drawing needs a redraw */
  doc: { reason: string };
  /** the selection changed */
  selection: { selection: Selection | null };
  view: { view: Viewport };
  tool: { tool: ToolName };
  /** settings that are not part of the document (snap, language…) */
  settings: Record<string, never>;
  /** a change was turned away before it touched anything: the shared project takes none just now */
  paused: Record<string, never>;
  /** the document was replaced (file opened, new, sample) */
  load: {
    doc: HarnessDoc;
    reason?: string;
    /** what became of the lengths it had in Notes, when it had any and was not gone through yet */
    lengths?: MovedLengths;
    /** how many tables the columns that took made wider and left lying on something */
    stuck?: number;
    /** the drawing as it was before that, which is how its file and the last page know it */
    before?: HarnessDoc;
  };
}

/**
 * What takes the place of the store's own history and autosave while a drawing
 * is edited by several people. Whoever keeps the drawings in step provides it.
 * It never replaces `store.doc`: what it puts back, it puts back in place.
 */
export interface SharedEdits {
  /**
   * The document was changed and settled: take the difference. "refused" has
   * been said to the person, and the document was put back.
   * `since` is the `seq` the person was looking at when they began, null when
   * the change is about nothing older than now. `anchored` says that the edit
   * found its row again by itself, wherever it is now, and `atOnce` that it was
   * made in one go, and not while others were changing the document as well.
   */
  commit(
    reason: string,
    options: { since: number | null; anchored: boolean; atOnce: boolean },
  ): "made" | "nothing" | "refused";
  /** Puts the document back to how it was after the last change that was taken. */
  revert(): void;
  undo(): boolean;
  redo(): boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** what the drawing on the screen is at */
  readonly seq: number;
  /** no edits now */
  readonly paused: boolean;
}

export interface EditOptions {
  /** the edit holds its row itself, and has checked that it is still the one that was chosen */
  anchored?: boolean;
}

/** Makes a change to a drawing and room for the tables it widens; returns how many are left lying on something. */
export type Widener = (doc: HarnessDoc, change: () => void) => number;

type Listener<K extends keyof StoreEvents> = (payload: StoreEvents[K]) => void;

const HISTORY_LIMIT = 120;
/** Memory ceiling for the history: past it, the oldest states are dropped. */
const HISTORY_BYTES = 24 * 1024 * 1024;

/** What letting go of a hold does when there is nobody to hold anything against. */
const nothingHeld = (): void => {};

/**
 * Application state. Every change to the document goes through here, so that
 * history, autosave and redraw always stay in step.
 */
export class Store {
  doc: HarnessDoc = emptyDoc();
  selection: Selection | null = null;
  /**
   * Anything picked with Ctrl on top of `selection`, newest last.
   *
   * The single selection stays exactly what it was, and this sits beside it, so
   * everything built around one selected element (the strand preview, in-place
   * editing, the plugin API) carries on reading `selection` and never has to
   * ask whether it is looking at a list.
   */
  also: Selection[] = [];
  view: Viewport = { x: 0, y: 0, k: 1 };
  tool: ToolName = "select";
  snapEnabled = true;

  private undoStack: string[] = [];
  /** how many of the oldest states have been dropped, so a position in the history stays comparable */
  private dropped = 0;
  private redoStack: string[] = [];
  private undoBytes = 0;
  private liveSnapshot: string | null = null;
  private listeners = new Map<keyof StoreEvents, Set<Listener<never>>>();
  private persist: ((doc: HarnessDoc) => void) | null = null;
  private widen: Widener | null = null;

  private sharedEdits: SharedEdits | null = null;
  /** "refused" is a live change that was put back while the hand is still moving: it takes no more until it ends */
  private sharedLive: "none" | "open" | "refused" = "none";
  /** what lets go of the hold a live change takes */
  private endLiveHold = nothingHeld;
  private wasRefused = false;
  private readonly holds = new Set<() => void>();
  private heldSince: number | null = null;

  /** Wires up the autosave function, injected by the I/O layer. */
  setPersister(fn: (doc: HarnessDoc) => void): void {
    this.persist = fn;
  }

  /**
   * Wires up what makes room for the tables a change makes wider. It is injected
   * by the UI, since only the renderer knows how wide a table is.
   */
  setWidener(fn: Widener): void {
    this.widen = fn;
  }

  /* ---------------- events ---------------- */

  on<K extends keyof StoreEvents>(event: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  emit<K extends keyof StoreEvents>(event: K, payload: StoreEvents[K]): void {
    for (const fn of this.listeners.get(event) ?? []) {
      try {
        (fn as Listener<K>)(payload);
      } catch (err) {
        console.error(`[harness] a "${String(event)}" listener threw`, err);
      }
    }
  }

  /* ---------------- a shared project ---------------- */

  /** What the changes go through while the drawing is shared, or null. */
  get shared(): SharedEdits | null {
    return this.sharedEdits;
  }

  /**
   * Opens a drawing that others are editing too. It is taken exactly as it is:
   * everybody has the same one, and making it tidy here would make it another.
   * From here on `store.doc` stays this very object until `unshare`.
   */
  share(shared: SharedEdits, doc: HarnessDoc): void {
    this.forgetEverything();
    this.sharedEdits = shared;
    this.doc = doc;
    this.emit("load", { doc, reason: "shared" });
    this.emit("selection", { selection: null });
    this.emit("doc", { reason: "shared" });
  }

  /** Leaves the shared project. The drawing stays on screen until another is loaded. */
  unshare(): void {
    if (!this.sharedEdits) return;
    this.forgetEverything();
    this.sharedEdits = null;
  }

  private forgetEverything(): void {
    this.clearHistory();
    this.liveSnapshot = null;
    this.sharedLive = "none";
    this.endLiveHold = nothingHeld;
    this.wasRefused = false;
    this.selection = null;
    this.also = [];
    this.holds.clear();
    this.forgetHold();
  }

  /**
   * The document was changed in place by somebody else. `gone` is what is no
   * longer in it, so that nothing is left picked that is not there.
   */
  changedOutside(gone: readonly unknown[]): void {
    if (gone.length) this.dropDanglingSelection();
    this.emit("doc", { reason: "outside" });
  }

  /**
   * True while a drag or typing has changed the document and nothing has taken
   * the change yet: the document is then more than what was last committed.
   */
  get isLive(): boolean {
    return this.sharedEdits ? this.sharedLive === "open" : this.liveSnapshot !== null;
  }

  /**
   * Whether the last change was turned down by the shared project, which has
   * then said why. Whoever made it has nothing to say about having done it.
   */
  get refused(): boolean {
    return this.wasRefused;
  }

  /**
   * Marks the start of an interaction: what the person decides from here on is
   * about the drawing as it is now, whatever others do to it before the change
   * is made. The result ends it, once, and may be called again without harm.
   *
   * While several are open it is the first that counts. After the last one it
   * goes on counting until the end of the task, and of what is awaited in it: a
   * menu is closed before its action runs, and a dialog before its answer is
   * acted on. A hold taken meanwhile carries on from the same start.
   */
  hold(): () => void {
    const shared = this.sharedEdits;
    if (!shared) return nothingHeld;
    this.heldSince ??= shared.seq;
    const letGo = (): void => {
      // one that was let go of before, or is from a project that has been left, ends nothing
      if (this.holds.delete(letGo)) setTimeout(() => this.forgetHold(), 0);
    };
    this.holds.add(letGo);
    return letGo;
  }

  /**
   * What comes next is a new interaction, about the drawing as it is by then.
   * For one that ended with nothing left to do, or is followed by another in the
   * same breath. A hold that is still open goes on.
   */
  forgetHold(): void {
    if (!this.holds.size) this.heldSince = null;
  }

  /**
   * The drawing was put back to an earlier one, and its numbers start again:
   * what somebody is in the middle of is about a drawing that is no more.
   */
  outdateHolds(): void {
    if (this.heldSince !== null) this.heldSince = -1;
  }

  /** Whether the shared project turns a change away just now. Says so when it does. */
  private turnedAway(shared: SharedEdits): boolean {
    this.wasRefused = shared.paused;
    if (!shared.paused) return false;
    this.emit("paused", {});
    return true;
  }

  /** Puts back what has not been committed. A drag that was changing the document takes no more. */
  private putBack(shared: SharedEdits): void {
    // before the others hear of it: nothing of it is live any more
    if (this.sharedLive === "open") this.sharedLive = "refused";
    shared.revert();
    this.emit("doc", { reason: "cancel" });
  }

  /** Runs a change on the shared document, which is as it was when it throws half way. */
  private change(shared: SharedEdits, run: () => void): void {
    try {
      run();
    } catch (error) {
      this.putBack(shared);
      throw error;
    }
  }

  private commitShared(
    shared: SharedEdits,
    reason: string,
    how: { anchored: boolean; atOnce: boolean },
  ): boolean {
    // until nothing more comes of it: the others only apply the difference, and would never catch up with the rest
    this.change(shared, () => void settle(this.doc));
    const outcome = shared.commit(reason, { since: this.heldSince, ...how });
    this.wasRefused = outcome === "refused";
    if (outcome !== "made") return false;
    this.emit("doc", { reason });
    return true;
  }

  /* ---------------- edits ---------------- */

  private settle(): void {
    normalizeConnectors(this.doc);
    normalizeMates(this.doc);
    syncDerived(this.doc);
  }

  /**
   * Changes the document as one undoable action. If the callback changes
   * nothing, no state is recorded, so undo never takes an empty step.
   */
  edit(mutate: (doc: HarnessDoc) => void, reason = "edit", options: EditOptions = {}): boolean {
    const shared = this.sharedEdits;
    if (shared) {
      if (!this.turnedAway(shared)) {
        // half a drag must not go in with it
        if (this.sharedLive === "open") this.putBack(shared);
        this.change(shared, () => mutate(this.doc));
        if (this.commitShared(shared, reason, { anchored: options.anchored === true, atOnce: true }))
          return true;
      }
      // the control that asked for it already shows it, and is told what the document still says
      if (this.wasRefused) this.emit("doc", { reason: "cancel" });
      return false;
    }
    const before = JSON.stringify(this.doc);
    mutate(this.doc);
    this.settle();
    const after = JSON.stringify(this.doc);
    if (before === after) return false;
    this.pushHistory(before);
    this.afterChange(reason);
    return true;
  }

  /** Start of a continuous edit: a drag, or typing into a field. */
  beginLive(): void {
    const shared = this.sharedEdits;
    if (shared) {
      if (this.sharedLive !== "none") return;
      this.endLiveHold = this.hold();
      this.sharedLive = this.turnedAway(shared) ? "refused" : "open";
      return;
    }
    if (this.liveSnapshot === null) this.liveSnapshot = JSON.stringify(this.doc);
  }

  /** Update during a continuous edit: redraws without touching the history. */
  live(mutate: (doc: HarnessDoc) => void, reason = "live"): void {
    const shared = this.sharedEdits;
    if (shared) {
      // the project may have stopped taking edits since the drag began
      if (this.sharedLive === "open" && this.turnedAway(shared)) this.putBack(shared);
      if (this.sharedLive !== "open") return;
      this.change(shared, () => mutate(this.doc));
      this.emit("doc", { reason });
      return;
    }
    mutate(this.doc);
    this.emit("doc", { reason });
  }

  /** End of a continuous edit: records a single undo step. */
  endLive(reason = "edit"): boolean {
    if (this.sharedEdits) return this.endSharedLive(this.sharedEdits, reason);
    const before = this.liveSnapshot;
    this.liveSnapshot = null;
    if (before === null) return false;
    this.settle();
    if (before === JSON.stringify(this.doc)) return false;
    this.pushHistory(before);
    this.afterChange(reason);
    return true;
  }

  private endSharedLive(shared: SharedEdits, reason: string): boolean {
    if (this.sharedLive === "open" && this.turnedAway(shared)) this.putBack(shared);
    const open = this.sharedLive === "open";
    this.sharedLive = "none";
    this.endLiveHold();
    if (!open) return false;
    if (this.commitShared(shared, reason, { anchored: false, atOnce: false })) return true;
    // the screen has been following the hand, and the document is as it was before that
    this.emit("doc", { reason: "cancel" });
    return false;
  }

  cancelLive(): void {
    const shared = this.sharedEdits;
    if (shared) {
      if (this.sharedLive === "open") this.putBack(shared);
      this.sharedLive = "none";
      this.endLiveHold();
      return;
    }
    if (this.liveSnapshot === null) return;
    this.doc = JSON.parse(this.liveSnapshot) as HarnessDoc;
    this.liveSnapshot = null;
    this.afterChange("cancel");
  }

  private pushHistory(snapshot: string): void {
    this.undoStack.push(snapshot);
    this.undoBytes += snapshot.length;
    while (this.undoStack.length > HISTORY_LIMIT || this.undoBytes > HISTORY_BYTES) {
      const oldest = this.undoStack.shift();
      if (oldest === undefined) break;
      this.undoBytes -= oldest.length;
      this.dropped++;
    }
    this.redoStack = [];
  }

  private clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.undoBytes = 0;
    this.dropped = 0;
  }

  private afterChange(reason: string): void {
    this.persist?.(this.doc);
    this.emit("doc", { reason });
  }

  /**
   * Where the drawing is in its history: one more for every edit and redo, one
   * less for every undo. It does not fall when the oldest states are dropped to
   * make room, so two positions can always be compared.
   */
  get historyPosition(): number {
    return this.dropped + this.undoStack.length;
  }

  get canUndo(): boolean {
    if (this.sharedEdits) return this.sharedEdits.canUndo;
    return this.undoStack.length > 0;
  }
  get canRedo(): boolean {
    if (this.sharedEdits) return this.sharedEdits.canRedo;
    return this.redoStack.length > 0;
  }

  /** An undo or redo in a shared project, where it is a new edit on the drawing as it is now. */
  private stepShared(shared: SharedEdits, step: "undo" | "redo"): boolean {
    if (this.turnedAway(shared)) return false;
    // what a drag has changed so far is in no edit yet, and would be taken for part of this one
    if (this.sharedLive === "open") this.putBack(shared);
    if (!shared[step]()) return false;
    this.dropDanglingSelection();
    this.emit("doc", { reason: step });
    return true;
  }

  undo(): boolean {
    if (this.sharedEdits) return this.stepShared(this.sharedEdits, "undo");
    const snapshot = this.undoStack.pop();
    if (snapshot === undefined) return false;
    this.undoBytes -= snapshot.length;
    this.redoStack.push(JSON.stringify(this.doc));
    this.doc = JSON.parse(snapshot) as HarnessDoc;
    this.dropDanglingSelection();
    this.afterChange("undo");
    return true;
  }

  redo(): boolean {
    if (this.sharedEdits) return this.stepShared(this.sharedEdits, "redo");
    const snapshot = this.redoStack.pop();
    if (snapshot === undefined) return false;
    this.pushHistoryWithoutClearingRedo(JSON.stringify(this.doc));
    this.doc = JSON.parse(snapshot) as HarnessDoc;
    this.dropDanglingSelection();
    this.afterChange("redo");
    return true;
  }

  private pushHistoryWithoutClearingRedo(snapshot: string): void {
    this.undoStack.push(snapshot);
    this.undoBytes += snapshot.length;
  }

  private exists(s: Selection): boolean {
    const pools = {
      node: this.doc.nodes,
      segment: this.doc.segments,
      inline: this.doc.inlines,
      table: this.doc.tables,
      module: this.doc.modules ?? [],
    } as const;
    return pools[s.type].some((e: { id: string }) => e.id === s.id);
  }

  /** After undo or redo the selection may point at an element that is gone. */
  private dropDanglingSelection(): void {
    const exists = (s: Selection): boolean => this.exists(s);
    this.also = this.also.filter(exists);
    if (this.selection && !exists(this.selection)) {
      // the primary went, but Ctrl may have gathered survivors worth keeping
      const rest = this.also;
      this.selection = rest[0] ?? null;
      this.also = rest.slice(1);
      this.emit("selection", { selection: this.selection });
    }
  }

  /* ---------------- document ---------------- */

  /**
   * Replaces the document: file opened, new, or sample. With `keepNotes` the
   * lengths of an older drawing stay in Notes, for a copy that is only drawn.
   * A shared project is never replaced: that would throw away everybody's work.
   */
  load(input: unknown, options: { resetHistory?: boolean; reason?: string; keepNotes?: boolean } = {}): void {
    if (this.sharedEdits) throw new Error("a shared project cannot be replaced by another drawing");
    const next = normalizeDoc(input);
    dropEmptyTypeColumns(next);
    // the contact an older file fills its tables with, which is no longer a default
    const contact = (input as { defaults?: { termination?: unknown } } | null)?.defaults?.termination;
    dropTerminations(next, typeof contact === "string" ? contact : "");
    const previous = this.doc;
    this.doc = next;
    let converted: ReturnType<Store["moveLengths"]> = {};
    try {
      if (!options.keepNotes) converted = this.moveLengths();
    } catch (error) {
      // whoever asked still has the last drawing, and its file: this one must not be saved there
      this.doc = previous;
      throw error;
    }
    if (options.resetHistory !== false) {
      this.clearHistory();
    } else {
      this.pushHistory(JSON.stringify(previous));
    }
    this.selection = null;
    this.also = [];
    this.liveSnapshot = null;
    this.persist?.(this.doc);
    this.emit("load", { doc: next, ...(options.reason ? { reason: options.reason } : {}), ...converted });
    this.emit("selection", { selection: null });
    this.emit("doc", { reason: options.reason ?? "load" });
  }

  /** Moves the lengths an older drawing keeps in Notes, once. It is part of opening it, and no undo step. */
  private moveLengths(): Pick<StoreEvents["load"], "lengths" | "stuck" | "before"> {
    const { doc } = this;
    if (doc.lengthsMoved) return {};
    const before = cloneDoc(doc);
    delete before.lengthsMoved;
    const found: Pick<StoreEvents["load"], "lengths" | "stuck"> = {};
    const move = (): void => {
      const lengths = moveNotesToLength(doc);
      if (lengths) found.lengths = lengths;
    };
    if (this.widen) found.stuck = this.widen(doc, move);
    else move();
    doc.lengthsMoved = true;
    return { before, ...found };
  }

  snapshot(): HarnessDoc {
    return cloneDoc(this.doc);
  }

  /* ---------------- selection, view, tool ---------------- */

  select(wanted: Selection | null, options: { silent?: boolean } = {}): void {
    // in a shared project what was to be made may have been refused, or somebody has just taken it away
    const selection = wanted && this.sharedEdits && !this.exists(wanted) ? null : wanted;
    const same =
      !this.also.length &&
      ((selection === null && this.selection === null) ||
        (selection !== null &&
          this.selection !== null &&
          selection.type === this.selection.type &&
          selection.id === this.selection.id));
    this.selection = selection;
    // an ordinary click is a fresh start: whatever Ctrl had gathered goes
    this.also = [];
    if (same || options.silent) return;
    this.emit("selection", { selection });
    this.emit("doc", { reason: "selection" });
  }

  /** Everything selected, the primary one first. */
  selected(): Selection[] {
    return this.selection ? [this.selection, ...this.also] : [];
  }

  isSelected(selection: Selection): boolean {
    return this.selected().some((s) => s.type === selection.type && s.id === selection.id);
  }

  /**
   * Adds an element to the selection, or takes it out if it was already in.
   *
   * Whatever is added becomes the primary one, because that is the element the
   * pointer is on and so the one every menu and preview should be about.
   */
  toggle(selection: Selection): void {
    if (this.sharedEdits && !this.exists(selection)) return;
    const rest = this.selected().filter((s) => !(s.type === selection.type && s.id === selection.id));
    if (rest.length === this.selected().length) {
      this.selection = selection;
      this.also = rest;
    } else {
      this.selection = rest[0] ?? null;
      this.also = rest.slice(1);
    }
    this.emit("selection", { selection: this.selection });
    this.emit("doc", { reason: "selection" });
  }

  setView(view: Viewport): void {
    this.view = view;
    this.emit("view", { view });
    this.emit("doc", { reason: "view" });
  }

  setTool(tool: ToolName): void {
    if (this.tool === tool) return;
    this.tool = tool;
    this.emit("tool", { tool });
    this.emit("doc", { reason: "tool" });
  }

  setSnap(enabled: boolean): void {
    this.snapEnabled = enabled;
    this.emit("settings", {});
  }
}
