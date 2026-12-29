/**
 * The drawing and its file, working together.
 *
 * `DiskFile` moves text; this decides when. It is where the rules live that
 * keep an autosave from doing damage:
 *
 * - edits are written a moment after they stop, never in the middle of a drag;
 * - a file changed from outside is never overwritten by an autosave: the
 *   writing stops, the Reload button lights up, and the person decides;
 * - a drawing that stops being the file's (new, sample) is unlinked first, or
 *   the next autosave would replace the file with something unrelated;
 * - undoing past a Reload, however it is done, does not write the drawing it
 *   replaced back over the file;
 * - writes go one at a time, in order, and a failed Save says so.
 */
import { isConfig } from "@/core/config";
import type { DialogsApi, FileApi, ToastApi } from "@/app/context";
import type { Store } from "@/core/store";
import type { Translate } from "@/i18n";
import { pathOf } from "./desktop";
import { DiskFile, DiskFileError } from "./diskfile";
import type { FileHandleLike } from "./diskfile";
import { followLink, keepHandle } from "./filelink";
import type { FileLink } from "./filelink";
import { listSaves, saveHandle, saveNameFrom } from "./saves";
import { documentFileName, saveDocToFile, serializeDoc } from "./file";
import { ReloadGuard } from "./reloadguard";
import { createWriteQueue } from "./writequeue";

/** Quiet time after the last edit before it is written. */
const AUTOSAVE_MS = 700;
/** How long after a write that failed it is tried again: a file held by a sync client is soon let go. */
const RETRY_MS = 5000;

export interface FileSessionOptions {
  store: Store;
  toast: ToastApi;
  dialogs: DialogsApi;
  t: Translate;
  /** how a document is opened where the browser cannot keep a link to the file */
  openWithoutLink(): void;
  /** the link to the file is another, and what was kept of it is out of date */
  linkChanged?(): void;
  /** which drawing of the saves folder to open, or a file from elsewhere */
  pickSave?(names: string[]): Promise<{ name: string } | "elsewhere" | null>;
}

export interface FileSession extends FileApi {
  /** called after every change to the drawing */
  queueAutosave(): void;
  /** which file the drawing belongs to, to be kept beside it; undefined while that is not known yet */
  link(): FileLink | null | undefined;
  /** takes back the file of the drawing on screen, when the page has been loaded again */
  restore(link: FileLink | null): Promise<void>;
  /** the name of a file that was opened without a link, for the first Save to propose */
  openedAs(name: string): void;
  /** writes at once what is waiting to be written, and waits for it: the window is closing */
  finish(): Promise<void>;
}

export function createFileSession(options: FileSessionOptions): FileSession {
  const { store, toast, dialogs, t } = options;
  const disk = new DiskFile();
  const guard = new ReloadGuard();
  const queue = createWriteQueue();
  // what the file is asked at any other moment waits behind the writes
  disk.serializeWith(queue);
  let timer: number | undefined;
  let failedOnce = false;
  let pausedTold = false;
  /** the drawing is being replaced by what the file holds: the autosave that raises has nothing to write */
  let loading = false;

  /** the saves folder can be written to, in a browser that cannot write to a file of its own */
  let saves = false;
  /** looked for once: a Save pressed before the answer waits for it */
  const looking = DiskFile.supported()
    ? Promise.resolve()
    : listSaves().then((names) => {
        saves = names !== null;
        if (saves) for (const fn of supportListeners) fn();
      });
  const supportListeners = new Set<() => void>();
  let proposed = "";

  /** Where the linked file can be found again, once that is known. */
  let place: Pick<FileLink, "kind" | "key"> | null = null;
  let placeOf: FileHandleLike | null = null;
  let restoring = true;

  const keepPlace = async (from: "saves" | "handle"): Promise<void> => {
    const handle = disk.linked?.handle;
    if (!handle) return;
    // a file of the desktop app has a path, which is all there is to keep
    const path = pathOf(handle);
    const kind = path === null ? from : "path";
    const key = path ?? (from === "saves" ? handle.name : await keepHandle(handle));
    if (disk.linked?.handle !== handle) return;
    place = key === null ? null : { kind, key };
    placeOf = handle;
    options.linkChanged?.();
  };

  const base = (): string => disk.name ?? "";

  const flush = (): Promise<void> => {
    window.clearTimeout(timer);
    timer = undefined;
    const handle = disk.linked?.handle;
    return queue(async () => {
      // another file has been opened meanwhile, and what is on screen may be neither's
      if (disk.linked?.handle !== handle) return;
      if (!disk.canAutosave) return;
      if (guard.wouldRevert(store.historyPosition)) {
        holdForUndo();
        return;
      }
      try {
        const result = await disk.write(serializeDoc(store.doc));
        failedOnce = false;
        if (result === "stale") tellPaused();
        // what the file holds now is what it is to be recognized by
        if (result === "written") options.linkChanged?.();
      } catch (err) {
        console.error("[harness] autosave to file failed", err);
        if (!failedOnce) toast.error(t("toast.autosaveFailed"));
        failedOnce = true;
        if (disk.linked?.handle === handle && timer === undefined)
          timer = window.setTimeout(() => void flush(), RETRY_MS);
      }
    });
  };

  /** Writes what is waiting to be written, before the drawing on screen becomes another. */
  const settle = async (): Promise<void> => {
    if (timer !== undefined) await flush();
  };

  /**
   * An undo has put back the drawing a Reload replaced. Writing it would take the
   * changes that Reload read out of the file, so autosave stops, as it does for
   * any change from outside, and the person chooses: Reload, or Save to overwrite.
   */
  const holdForUndo = (): void => {
    window.clearTimeout(timer);
    timer = undefined;
    disk.flagChanged();
    if (pausedTold) return;
    pausedTold = true;
    toast.show(t("toast.undoReload"), { duration: 8000 });
  };

  /** Said once per outside change: the button is lit, but nobody watches a button. */
  const tellPaused = (): void => {
    if (pausedTold) return;
    pausedTold = true;
    toast.show(t("toast.fileChanged"), { duration: 8000 });
  };

  disk.onChange(() => {
    if (!disk.isStale) pausedTold = false;
  });

  /** Loads text read from the file as the drawing; throws if it is not a drawing. */
  const adopt = (text: string, reason: "open" | "reload"): void => {
    const parsed: unknown = JSON.parse(text);
    // it would open as an empty drawing, and be saved over as one
    if (isConfig(parsed)) throw new Error(t("config.notDrawing"));
    const before = serializeDoc(store.doc);
    // `load` raises an autosave, which would find the guard still tripped by the undo
    // that the Reload or Open is putting right, and put the file straight back on hold
    loading = true;
    try {
      store.load(parsed, reason === "open" ? { reason } : { reason, resetHistory: false });
    } finally {
      loading = false;
    }
    const after = serializeDoc(store.doc);
    // the drawing now is the file: the autosave that load queued has nothing to write
    disk.markLoaded(after);
    if (reason === "reload") guard.arm(before, after, store.historyPosition);
    else guard.clear();
  };

  const complain = (title: string, err: unknown): Promise<void> =>
    dialogs.alert({
      title,
      body: t("dialog.invalidFile", { error: err instanceof Error ? err.message : String(err) }),
    });

  /** What went wrong, in the person's language where it is a case we know. */
  const describe = (err: unknown): string => {
    if (err instanceof DiskFileError)
      return t(err.problem === "permission" ? "file.error.permission" : "file.error.noFile");
    return err instanceof Error ? err.message : String(err);
  };

  /** A Save the person asked for did not happen: the file is not up to date, and they must know. */
  const reportSaveFailure = (err: unknown): void => {
    console.error("[harness] save to file failed", err);
    toast.error(t("toast.saveFailed", { error: describe(err) }));
  };

  // a tab that goes to the background is the last chance to write before it may be discarded
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer !== undefined) void flush();
  });

  /** Save for the first time, or under another name, in the saves folder. */
  const saveToFolder = async (): Promise<void> => {
    const typed = await dialogs.prompt({
      title: t("saves.title"),
      label: t("saves.name"),
      value: (disk.name ?? (proposed || documentFileName(store.doc, "json"))).replace(/\.json$/i, ""),
    });
    if (typed === null) return;
    const name = saveNameFrom(typed);
    if (!name) return;
    const taken = (await listSaves())?.find((other) => other.toLowerCase() === name.toLowerCase());
    if (taken && taken !== disk.name) {
      const ok = await dialogs.confirm({
        title: t("dialog.overwrite.title"),
        body: t("saves.taken", { name: taken }),
        confirmLabel: t("dialog.overwrite.confirm"),
        cancelLabel: t("dialog.cancel"),
        danger: true,
      });
      if (!ok) return;
    }
    await queue(async () => {
      disk.use(saveHandle(taken ?? name));
      await disk.write(serializeDoc(store.doc), true);
    });
    guard.clear();
    await keepPlace("saves");
    toast.show(t("toast.savedFile", { name: `saves/${base()}` }));
  };

  /** The app's own copy is on screen and looks the same as ever: nobody would notice by themselves. */
  const tellGone = (path: string): void => {
    toast.show(t("toast.fileGone", { name: path.split(/[\\/]/).pop() ?? path }), { duration: 0 });
  };

  const session: FileSession = {
    get attached() {
      return disk.attached;
    },
    get name() {
      return disk.name;
    },
    get supported() {
      return DiskFile.supported() || saves;
    },
    get autosaving() {
      return disk.canAutosave;
    },
    get stale() {
      return disk.isStale;
    },
    onChange(fn) {
      supportListeners.add(fn);
      const off = disk.onChange(fn);
      return () => {
        supportListeners.delete(fn);
        off();
      };
    },

    link(): FileLink | null | undefined {
      if (restoring) return undefined;
      const linked = disk.linked;
      if (!linked || !place || placeOf !== linked.handle) return null;
      // a file that must not be written over now must not be after the page has been
      // loaded again either: an undo past a Reload has the file as last seen, and
      // would pass for unchanged
      const seen = disk.isStale ? "" : linked.seen;
      return { ...place, seen };
    },

    async restore(link: FileLink | null): Promise<void> {
      try {
        const handle = link && (await followLink(link));
        if (link?.kind === "path" && !handle) tellGone(link.key);
        // something may have been opened or saved while it was being looked for
        if (!link || !handle || disk.attached) return;
        // a file that is gone or cannot be read, or a page now served by something else
        if (link.kind !== "handle") await handle.getFile();
        if (disk.attached) return;
        place = { kind: link.kind, key: link.key };
        placeOf = handle;
        await disk.restore(handle, link.seen);
      } catch {
        /* the drawing is on screen all the same, with no file */
      } finally {
        restoring = false;
        options.linkChanged?.();
      }
    },

    openedAs(name: string): void {
      proposed = name;
    },

    finish(): Promise<void> {
      // a write that failed is worth one more try: there will not be another edit
      if (timer !== undefined || failedOnce) return flush();
      return queue(() => Promise.resolve());
    },

    queueAutosave(): void {
      if (!disk.attached || loading) return;
      // asked at every change, not when the write is due: an edit made after an
      // undo past a Reload would otherwise bring the position back up in time
      if (guard.wouldRevert(store.historyPosition)) {
        holdForUndo();
        return;
      }
      if (disk.isStale) {
        tellPaused();
        return;
      }
      if (!disk.canAutosave) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void flush(), AUTOSAVE_MS);
    },

    async open(): Promise<void> {
      await looking;
      let text: string | null;
      let kind: "saves" | "handle" = "handle";
      try {
        if (DiskFile.supported()) text = await disk.pick(settle);
        else {
          const names = (saves && options.pickSave && (await listSaves())) || [];
          const picked = names.length ? await options.pickSave?.(names) : "elsewhere";
          if (!picked) return;
          if (picked === "elsewhere") {
            // the plain file input cannot give back a file to write to
            session.detach();
            options.openWithoutLink();
            return;
          }
          kind = "saves";
          text = await disk.attach(saveHandle(picked.name), settle);
        }
      } catch (err) {
        await complain(t("topbar.open"), err);
        return;
      }
      if (text === null) return;
      try {
        adopt(text, "open");
      } catch (err) {
        disk.detach();
        await complain(t("topbar.open"), err);
        return;
      }
      await keepPlace(kind);
      toast.show(t("toast.openedFile", { name: base() }));
    },

    async save(): Promise<void> {
      window.clearTimeout(timer);
      timer = undefined;
      try {
        if (disk.attached) {
          // after a reload the browser wants to be asked again, before the file can even be looked at
          await disk.unlock();
          if (
            disk.isStale ||
            guard.wouldRevert(store.historyPosition) ||
            (await disk.check()) ||
            disk.isUnreadable
          ) {
            const ok = await dialogs.confirm({
              title: t("dialog.overwrite.title"),
              body: t(disk.isUnreadable ? "dialog.overwrite.unread" : "dialog.overwrite.body", {
                name: base(),
              }),
              confirmLabel: t("dialog.overwrite.confirm"),
              cancelLabel: t("dialog.cancel"),
              danger: true,
            });
            if (!ok) return;
          }
          // what is on screen when the turn comes, not what was when Save was pressed
          await queue(() => disk.write(serializeDoc(store.doc), true));
          guard.clear();
          options.linkChanged?.();
          toast.show(t("toast.saved"));
          return;
        }
      } catch (err) {
        reportSaveFailure(err);
        return;
      }
      await session.saveAs();
    },

    async saveAs(): Promise<void> {
      const waiting = timer !== undefined;
      window.clearTimeout(timer);
      timer = undefined;
      try {
        await looking;
        if (!DiskFile.supported() && saves) {
          await saveToFolder();
          return;
        }
        if (!DiskFile.supported()) {
          saveDocToFile(store.doc);
          toast.show(t("toast.saved"));
          return;
        }
        const ok = await queue(() =>
          disk.pickToSave(documentFileName(store.doc, "json"), serializeDoc(store.doc)),
        );
        if (ok) {
          guard.clear();
          await keepPlace("handle");
          toast.show(t("toast.savedFile", { name: base() }));
        }
      } catch (err) {
        reportSaveFailure(err);
      } finally {
        // called off, the edits that were waiting still belong in the file from before
        if (waiting && timer === undefined) session.queueAutosave();
      }
    },

    async reload(): Promise<void> {
      if (!disk.attached) return;
      window.clearTimeout(timer);
      timer = undefined;
      try {
        adopt(await disk.readText(), "reload");
      } catch (err) {
        // read, but not usable: keep what is on screen, and keep the file safe from autosave
        disk.flagChanged();
        await complain(t("topbar.reload"), err);
        return;
      }
      toast.show(t("toast.reloaded", { name: base() }));
    },

    detach(): void {
      window.clearTimeout(timer);
      timer = undefined;
      guard.clear();
      proposed = "";
      place = placeOf = null;
      disk.detach();
    },
  };
  return session;
}
