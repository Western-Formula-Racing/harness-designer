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
 * - a drawing that is in no file is not replaced by Open without a question;
 * - writes go one at a time, in order, and a failed Save says so.
 */
import { isConfig } from "@/core/config";
import type { DialogsApi, FileApi, ToastApi } from "@/app/context";
import type { Store } from "@/core/store";
import type { Translate } from "@/i18n";
import { DiskFile, DiskFileError } from "./diskfile";
import type { FileHandleLike } from "./diskfile";
import { fingerprint, followLink, keepHandle } from "./filelink";
import type { FileLink } from "./filelink";
import { listSaves, saveHandle, saveNameFrom, teamHandle } from "./saves";
import { documentFileName, saveDocToFile, serializeDoc } from "./file";
import { ReloadGuard } from "./reloadguard";
import { createWriteQueue } from "./writequeue";

/** Quiet time after the last edit before it is written. */
const AUTOSAVE_MS = 700;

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
  /** the fingerprint of the drawing that Open may replace without a question, to be kept beside it */
  safe(): string | undefined;
  /** takes back the file of the drawing on screen, when the page has been loaded again, with what `safe` gave */
  restore(link: FileLink | null, safe?: string): Promise<void>;
  /** the name of a file that was opened without a link, for the first Save to propose */
  openedAs(name: string): void;
  /** the drawing of the team that is on screen, by its file */
  readonly teamFile: string | null;
  /** writes what is waiting to be, and says whether the file holds the drawing as it is on screen */
  settle(): Promise<boolean>;
  /**
   * Opens a drawing of the team once `prepare` has put it in place; on the one
   * already on screen it is read again. False when it was decided not to.
   */
  openTeam(name: string, prepare: () => Promise<void>): Promise<boolean>;
  /** the drawing on screen goes to this file of the team from now on */
  moveToTeam(name: string): Promise<void>;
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
  /** the drawing as it last was in a file, or as it began: anything else on screen is work Open would lose */
  let safeText = serializeDoc(store.doc);
  /** the drawing was let go of for another, which is about to be loaded and is not work yet */
  let replacing = false;
  store.on("load", () => {
    if (replacing) safeText = serializeDoc(store.doc);
    replacing = false;
  });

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
  /** the file of the last page is still being looked for, and the drawing is still the one it belongs to */
  let restoring = true;

  const keepPlace = async (kind: FileLink["kind"]): Promise<void> => {
    const handle = disk.linked?.handle;
    if (!handle) return;
    const key = kind === "handle" ? await keepHandle(handle) : handle.name;
    if (disk.linked?.handle !== handle) return;
    place = key === null ? null : { kind, key };
    placeOf = handle;
    options.linkChanged?.();
  };

  const base = (): string => disk.name ?? "";

  /** Writes the drawing, and remembers it as safe unless the file has gone another way since. */
  const writeDoc = async (force = false): ReturnType<DiskFile["write"]> => {
    const text = serializeDoc(store.doc);
    const result = await disk.write(text, force);
    if (result === "written" && !disk.isStale) safeText = text;
    return result;
  };

  const flush = (): Promise<void> => {
    window.clearTimeout(timer);
    timer = undefined;
    return queue(async () => {
      if (!disk.canAutosave) return;
      if (guard.wouldRevert(store.historyPosition)) {
        holdForUndo();
        return;
      }
      try {
        const result = await writeDoc();
        failedOnce = false;
        if (result === "stale") tellPaused();
        // what the file holds now is what it is to be recognized by
        if (result === "written") options.linkChanged?.();
      } catch (err) {
        console.error("[harness] autosave to file failed", err);
        if (!failedOnce) toast.error(t("toast.autosaveFailed"));
        failedOnce = true;
      }
    });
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
    if (disk.attached) restoring = false;
    if (!disk.isStale) pausedTold = false;
  });

  /** Loads text read from a file as the drawing, and gives the drawing as text; throws if it is not one. */
  const adopt = (text: string, reason: "open" | "reload"): string => {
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
    safeText = after;
    if (reason === "reload") guard.arm(before, after, store.historyPosition);
    else guard.clear();
    return after;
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

  /** Whether the drawing on screen may be replaced: asked only when it is in no file as it stands. */
  const mayReplace = async (): Promise<boolean> => {
    const atRisk = (): boolean => serializeDoc(store.doc) !== safeText;
    if (!atRisk()) return true;
    // the autosave that is due, or under way, may be all that is missing
    if (timer !== undefined) await flush();
    else await queue(() => Promise.resolve());
    if (!atRisk()) return true;
    return dialogs.confirm({
      title: t("topbar.open"),
      body: t("dialog.open.body"),
      confirmLabel: t("dialog.confirm"),
      cancelLabel: t("dialog.cancel"),
      danger: true,
    });
  };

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
    if (taken && !(taken === disk.name && place?.kind === "saves")) {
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
      await writeDoc(true);
    });
    guard.clear();
    await keepPlace("saves");
    toast.show(t("toast.savedFile", { name: `saves/${base()}` }));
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
      // a file on hold may well have been read, but the drawing is not what it says: the
      // next page has to find it changed too, and no file has an empty fingerprint
      return { ...place, seen: disk.isStale ? "" : linked.seen };
    },

    get teamFile() {
      return place?.kind === "team" && placeOf === disk.linked?.handle ? place.key : null;
    },

    async settle(): Promise<boolean> {
      await flush();
      return !disk.isStale && serializeDoc(store.doc) === safeText;
    },

    async openTeam(name: string, prepare: () => Promise<void>): Promise<boolean> {
      if (session.teamFile === name) {
        await flush();
        await prepare();
        if (await disk.check()) await session.reload();
        return true;
      }
      if (!(await mayReplace())) return false;
      await prepare();
      await disk.attach(teamHandle(name), (read) => adopt(read, "open"));
      await keepPlace("team");
      return true;
    },

    async moveToTeam(name: string): Promise<void> {
      window.clearTimeout(timer);
      timer = undefined;
      await queue(async () => {
        disk.use(teamHandle(name));
        await writeDoc(true);
      });
      guard.clear();
      await keepPlace("team");
    },

    safe: () => (restoring ? undefined : fingerprint(safeText)),

    async restore(link: FileLink | null, safe = ""): Promise<void> {
      // as the page left it: an edit made while the file is looked for is in no file
      const text = serializeDoc(store.doc);
      const print = fingerprint(text);
      if (!link && print === safe) safeText = text;
      try {
        const handle = link && (await followLink(link));
        // the drawing may have been replaced, or given another file, at every wait
        if (!link || !handle || !restoring) return;
        // a file of the folder that is gone, or a page now served by something else
        if (link.kind !== "handle") await handle.getFile();
        if (!restoring) return;
        place = { kind: link.kind, key: link.key };
        placeOf = handle;
        await disk.restore(handle, link.seen, () => restoring);
        if (disk.linked?.handle !== handle) return;
        if (!disk.isStale && (print === safe || print === link.seen)) safeText = text;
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
      if (!(await mayReplace())) return;
      let text: string | null;
      const take = (read: string): string => adopt(read, "open");
      let kind: FileLink["kind"] = "handle";
      try {
        if (DiskFile.supported()) text = await disk.pick(take);
        else {
          const names = (saves && options.pickSave && (await listSaves())) || [];
          const picked = names.length ? await options.pickSave?.(names) : "elsewhere";
          if (!picked) return;
          if (picked === "elsewhere") {
            // it lets go of the file only once another has been chosen
            options.openWithoutLink();
            return;
          }
          kind = "saves";
          text = await disk.attach(saveHandle(picked.name), take);
        }
      } catch (err) {
        await complain(t("topbar.open"), err);
        return;
      }
      if (text === null) return;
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
          if (disk.isStale || guard.wouldRevert(store.historyPosition) || (await disk.check())) {
            const ok = await dialogs.confirm({
              title: t("dialog.overwrite.title"),
              body: t("dialog.overwrite.body", { name: base() }),
              confirmLabel: t("dialog.overwrite.confirm"),
              cancelLabel: t("dialog.cancel"),
              danger: true,
            });
            if (!ok) return;
          }
          // what is on screen when the turn comes, not what was when Save was pressed
          await queue(() => writeDoc(true));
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
          safeText = serializeDoc(store.doc);
          options.linkChanged?.();
          toast.show(t("toast.saved"));
          return;
        }
        let text = "";
        const ok = await queue(() => {
          text = serializeDoc(store.doc);
          return disk.pickToSave(documentFileName(store.doc, "json"), text);
        });
        if (ok) {
          safeText = text;
          guard.clear();
          await keepPlace("handle");
          toast.show(t("toast.savedFile", { name: base() }));
        }
      } catch (err) {
        reportSaveFailure(err);
      }
    },

    async reload(): Promise<void> {
      if (!disk.attached) return;
      window.clearTimeout(timer);
      timer = undefined;
      try {
        // the drawing now is the file: the autosave that load queued has nothing to write
        disk.markLoaded(adopt(await disk.readText(), "reload"));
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
      replacing = true;
      restoring = false;
      place = placeOf = null;
      disk.detach();
    },
  };
  return session;
}
