import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/app/context";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import type { Translate } from "@/i18n";
import type { FileHandleLike } from "@/io/diskfile";
import { createFileSession } from "@/io/filesession";
import type { FileSession } from "@/io/filesession";
import { fingerprint, followLink } from "@/io/filelink";
import type { FileLink } from "@/io/filelink";

vi.mock("@/io/filelink", async (original) => ({
  ...(await original<typeof import("@/io/filelink")>()),
  keepHandle: () => Promise.resolve("kept"),
  followLink: vi.fn(),
}));

/**
 * The drawing and its file working together, the whole way through: a real
 * store, the real session and disk file, and a file that lives in memory.
 *
 * These are the paths that can lose work on disk, so they are tested as a
 * person meets them (Reload, Ctrl+Z, edit, Save, Open) and not one function at a
 * time. The clock is the test's: an autosave waits 700 ms and the file is looked
 * at every two seconds, and both are wound forward by hand.
 */

/** A file that lives in memory. Somebody else can rewrite it, or make writing to it fail. */
function memoryFile(initial: string, name = "harness.json") {
  const state = {
    text: initial,
    modified: 1000,
    writes: 0,
    permission: "granted" as PermissionState,
    failWrites: false,
  };
  const handle: FileHandleLike = {
    name,
    getFile: () => Promise.resolve(new File([state.text], name, { lastModified: state.modified })),
    createWritable: () => {
      if (state.failWrites) return Promise.reject(new Error("disk full"));
      let buffer = "";
      return Promise.resolve({
        write: (data: string) => {
          buffer += data;
          return Promise.resolve();
        },
        close: () => {
          state.text = buffer;
          state.modified += 10;
          state.writes++;
          return Promise.resolve();
        },
      });
    },
    queryPermission: () => Promise.resolve(state.permission),
    requestPermission: () => Promise.resolve(state.permission),
  };
  const outside = (text: string): void => {
    state.text = text;
    state.modified += 500;
  };
  const title = (): string => (JSON.parse(state.text) as { meta: { title: string } }).meta.title;
  return { state, handle, outside, title };
}

const drawing = (title: string): string => JSON.stringify({ meta: { title } });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const t = ((key: string) => key) as Translate;

function setup(options: { permission?: PermissionState } = {}) {
  vi.useFakeTimers();
  const file = memoryFile(drawing("mine"));
  if (options.permission) file.state.permission = options.permission;
  const second = memoryFile(drawing("other file"), "second.json");
  const pickers = { open: file.handle, save: second.handle };

  vi.stubGlobal("window", {
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id?: ReturnType<typeof setInterval>) => clearInterval(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    showOpenFilePicker: () => Promise.resolve([pickers.open]),
    showSaveFilePicker: () => Promise.resolve(pickers.save),
  });
  vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });

  const toast = { show: vi.fn(), error: vi.fn() } satisfies ToastApi;
  const dialogs = {
    confirm: vi.fn(() => Promise.resolve(true)),
    alert: vi.fn(() => Promise.resolve()),
    prompt: vi.fn(() => Promise.resolve(null)),
    choose: vi.fn(() => Promise.resolve(null)),
  };
  const store = new Store();
  const session: FileSession = createFileSession({
    store,
    toast,
    dialogs,
    t,
    openWithoutLink: vi.fn(),
  });
  store.setPersister(() => session.queueAutosave());

  return {
    file,
    second,
    pickers,
    store,
    session,
    toast,
    dialogs,
    /** how many times a message was shown, by its key */
    shown: (key: string): number => toast.show.mock.calls.filter((c) => c[0] === key).length,
    edit: (title: string): void => void store.edit((d) => void (d.meta.title = title)),
    screen: (): string => store.doc.meta.title ?? "",
    /** time passes: long enough for an autosave, and for the watcher to look */
    pass: async (ms = 1000): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

type Setup = ReturnType<typeof setup>;

/** Opens the file and lets whatever that raised settle. */
async function opened(): Promise<Setup> {
  const s = setup();
  await s.session.open();
  await s.pass();
  return s;
}

/** Opened, with a link that can be kept: there is no database here to put a handle in. */
async function linkedToFile(): Promise<Setup> {
  const s = await opened();
  await s.session.restore(null);
  return s;
}

/** The file was changed from outside and the window has Reloaded: the screen holds the outside drawing. */
async function reloaded(s: Setup): Promise<void> {
  s.file.outside(drawing("theirs"));
  await s.session.reload();
  await s.pass();
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("autosave", () => {
  it("writes an edit a moment after it is made, not at once, and not when nothing changed", async () => {
    const s = await opened();
    expect(s.file.state.writes).toBe(0);
    s.edit("edited");
    await s.pass(100);
    expect(s.file.state.writes).toBe(0);
    await s.pass(800);
    expect(s.file.state.writes).toBe(1);
    expect(s.file.title()).toBe("edited");
    await s.pass(5000);
    expect(s.file.state.writes).toBe(1);
  });

  it("writes only the last of several quick edits", async () => {
    const s = await opened();
    for (const title of ["a", "b", "c"]) {
      s.edit(title);
      await s.pass(200);
    }
    await s.pass(1000);
    expect(s.file.state.writes).toBe(1);
    expect(s.file.title()).toBe("c");
  });

  it("does not write when write permission was refused", async () => {
    const s = setup({ permission: "denied" });
    await s.session.open();
    s.edit("edited");
    await s.pass(2000);
    expect(s.session.autosaving).toBe(false);
    expect(s.file.state.writes).toBe(0);
  });

  it("says once when a write fails, and goes on when it works again", async () => {
    const s = await opened();
    s.file.state.failWrites = true;
    s.edit("a");
    await s.pass(1000);
    s.edit("b");
    await s.pass(1000);
    expect(s.toast.error.mock.calls.filter((c) => c[0] === "toast.autosaveFailed")).toHaveLength(1);
    s.file.state.failWrites = false;
    s.edit("c");
    await s.pass(1000);
    expect(s.file.title()).toBe("c");
  });
});

describe("a change made from outside", () => {
  it("stops autosave, which would overwrite it, and says so once", async () => {
    const s = await opened();
    s.file.outside(drawing("theirs"));
    await s.pass(2100); // the watcher looks every two seconds
    expect(s.session.stale).toBe(true);
    s.edit("a");
    s.edit("b");
    await s.pass(2000);
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
    expect(s.shown("toast.fileChanged")).toBe(1);
  });

  it("is brought in by Reload, which writes nothing and lets autosave go on", async () => {
    const s = await opened();
    await reloaded(s);
    expect(s.screen()).toBe("theirs");
    expect(s.session.stale).toBe(false);
    expect(s.file.state.writes).toBe(0);
    s.edit("after");
    await s.pass();
    expect(s.file.title()).toBe("after");
  });
});

describe("Ctrl+Z after a Reload never puts the old drawing back on the file", () => {
  it.each([150, 500])("Reload, Ctrl+Z, then an edit %i ms later", async (later) => {
    const s = await opened();
    await reloaded(s);
    s.store.undo();
    await s.pass(later);
    s.edit("late");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
    expect(s.session.stale).toBe(true);
    expect(s.shown("toast.undoReload")).toBe(1);
  });

  it("Reload, an edit that was saved, then Ctrl+Z twice", async () => {
    const s = await opened();
    await reloaded(s);
    s.edit("edited");
    await s.pass();
    expect(s.file.state.writes).toBe(1);
    s.store.undo();
    s.store.undo();
    expect(s.screen()).toBe("mine");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(1);
    expect(s.file.title()).toBe("edited");
    expect(s.shown("toast.undoReload")).toBe(1);
  });

  it("Reload, an edit, and two Ctrl+Z inside the autosave delay", async () => {
    const s = await opened();
    await reloaded(s);
    s.edit("edited");
    s.store.undo();
    s.store.undo();
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
  });

  it("a Redo does not let it go", async () => {
    const s = await opened();
    await reloaded(s);
    s.store.undo();
    s.store.redo();
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.session.autosaving).toBe(false);
  });

  it("holds against many edits after the undo", async () => {
    const s = await opened();
    await reloaded(s);
    s.store.undo();
    for (const title of ["a", "b", "c", "d"]) {
      s.edit(title);
      await s.pass(300);
    }
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
  });

  it("still holds after a second Reload that found nothing new", async () => {
    const s = await opened();
    await reloaded(s);
    await s.session.reload(); // the file has not changed since
    await s.pass();
    s.store.undo(); // back to the drawing the first Reload brought in: the file's own
    s.store.undo(); // back to the one it replaced
    await s.pass(3000);
    expect(s.screen()).toBe("mine");
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
    expect(s.session.stale).toBe(true);
  });
});

describe("what lets the hold go", () => {
  /** Reload, then Ctrl+Z: the drawing on screen is the one the Reload replaced, and the file is on hold. */
  async function held(): Promise<Setup> {
    const s = await opened();
    await reloaded(s);
    s.store.undo();
    s.edit("late");
    await s.pass(2000);
    expect(s.file.state.writes).toBe(0);
    expect(s.session.autosaving).toBe(false);
    s.toast.show.mockClear();
    return s;
  }

  it("the next Reload does, at once: no second toast, no amber button, edits are written", async () => {
    const s = await held();
    await s.session.reload();
    await s.pass();
    expect(s.session.stale).toBe(false);
    expect(s.session.autosaving).toBe(true);
    expect(s.shown("toast.undoReload")).toBe(0);
    expect(s.shown("toast.fileChanged")).toBe(0);
    expect(s.shown("toast.reloaded")).toBe(1);
    s.edit("after");
    await s.pass();
    expect(s.file.state.writes).toBe(1);
    expect(s.file.title()).toBe("after");
  });

  it("opening the file does, and the toast does not say anything about undoing", async () => {
    const s = await held();
    await s.session.open();
    await s.pass();
    expect(s.session.stale).toBe(false);
    expect(s.session.autosaving).toBe(true);
    expect(s.shown("toast.undoReload")).toBe(0);
    expect(s.shown("toast.openedFile")).toBe(1);
    s.edit("after");
    await s.pass();
    expect(s.file.title()).toBe("after");
  });

  it("a Save that was confirmed does: the file gets what is on screen, and then autosave goes on", async () => {
    const s = await held();
    await s.session.save();
    expect(s.dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(s.file.title()).toBe("late");
    expect(s.session.stale).toBe(false);
    s.edit("after");
    await s.pass();
    expect(s.file.title()).toBe("after");
  });

  it("a Save that was not confirmed does not: nothing is written and it stays on hold", async () => {
    const s = await held();
    s.dialogs.confirm.mockResolvedValueOnce(false);
    await s.session.save();
    expect(s.file.state.writes).toBe(0);
    s.edit("after");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.file.title()).toBe("theirs");
  });

  it("Save as does: the drawing goes to the new file, and autosave follows it there", async () => {
    const s = await held();
    await s.session.saveAs();
    expect(s.second.title()).toBe("late");
    expect(s.session.name).toBe("second.json");
    expect(s.file.state.writes).toBe(0);
    s.edit("after");
    await s.pass();
    expect(s.second.title()).toBe("after");
    expect(s.file.title()).toBe("theirs");
  });

  it("unlinking the file does: nothing is written to it, and the next file starts clean", async () => {
    const s = await held();
    s.session.detach();
    expect(s.session.attached).toBe(false);
    s.edit("elsewhere");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    await s.session.open();
    await s.pass();
    s.edit("again");
    await s.pass();
    expect(s.file.title()).toBe("again");
  });

  it("nothing else does: time, further edits and the watcher leave it on hold", async () => {
    const s = await held();
    for (let i = 0; i < 5; i++) {
      s.edit(`edit ${i}`);
      await s.pass(2500);
    }
    expect(s.file.state.writes).toBe(0);
    expect(s.session.autosaving).toBe(false);
    expect(s.file.title()).toBe("theirs");
  });
});

describe("a Reload that finds nothing to protect", () => {
  it("leaves undo alone: it writes the earlier drawing, which is the file's own history", async () => {
    const s = await opened();
    await s.session.reload(); // the file says what the screen says
    await s.pass();
    s.edit("x");
    await s.pass();
    expect(s.file.title()).toBe("x");
    s.store.undo();
    await s.pass();
    expect(s.file.title()).toBe("mine");
    expect(s.shown("toast.undoReload")).toBe(0);
  });
});

describe("a file that is not a drawing", () => {
  it("is let go of when it is the setup of a project, which would open empty and be saved over", async () => {
    const s = setup();
    s.file.outside(JSON.stringify({ kind: "harness-config", version: 1, name: "WFR27", nets: [] }));
    await s.session.open();
    expect(s.dialogs.alert).toHaveBeenCalledTimes(1);
    expect(s.session.attached).toBe(false);
    s.edit("edited");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
  });

  it("is not loaded: the screen stays, the file is not written, and a good file recovers", async () => {
    const s = await opened();
    s.file.outside("this is not json");
    await s.session.reload();
    expect(s.dialogs.alert).toHaveBeenCalledTimes(1);
    expect(s.screen()).toBe("mine");
    expect(s.session.stale).toBe(true);
    s.edit("edited");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);

    s.file.outside(drawing("repaired"));
    await s.session.reload();
    await s.pass();
    expect(s.screen()).toBe("repaired");
    expect(s.session.stale).toBe(false);
    s.edit("after");
    await s.pass();
    expect(s.file.title()).toBe("after");
  });

  it("does not let go of a hold that a Reload could not finish", async () => {
    const s = await opened();
    await reloaded(s);
    s.store.undo();
    s.edit("late");
    await s.pass(2000);
    s.file.outside("this is not json");
    await s.session.reload();
    s.edit("again");
    await s.pass(3000);
    expect(s.file.state.writes).toBe(0);
    expect(s.session.autosaving).toBe(false);
  });
});

describe("an Open that fails", () => {
  /** Linked to its own file, with a second one about to be picked. */
  const about = async (): Promise<Setup> => {
    const s = await opened();
    s.pickers.open = s.second.handle;
    return s;
  };
  /** The next edit goes to the file the drawing always had, and the other is left as it was. */
  const stillItsOwn = async (s: Setup, other: string): Promise<void> => {
    expect(s.dialogs.alert).toHaveBeenCalledTimes(1);
    expect([s.session.name, s.session.autosaving, s.screen()]).toEqual(["harness.json", true, "mine"]);
    s.edit("edited");
    await s.pass(3000);
    expect(s.file.title()).toBe("edited");
    expect([s.second.state.text, s.second.state.writes]).toEqual([other, 0]);
  };

  it("because the file cannot be read leaves the drawing with its own file", async () => {
    const s = await about();
    vi.spyOn(s.second.handle, "getFile").mockRejectedValueOnce(new Error("gone"));
    await s.session.open();
    await stillItsOwn(s, drawing("other file"));
  });

  it("because the file is no drawing leaves the drawing with its own file", async () => {
    const s = await about();
    s.second.outside("this is not json");
    await s.session.open();
    await stillItsOwn(s, "this is not json");
  });

  it("links nothing to a drawing that had no file", async () => {
    const s = setup();
    vi.spyOn(s.file.handle, "getFile").mockRejectedValueOnce(new Error("gone"));
    await s.session.open();
    expect(s.session.attached).toBe(false);
    s.edit("edited");
    await s.pass(3000);
    expect([s.file.title(), s.file.state.writes]).toEqual(["mine", 0]);
  });

  it("keeps a file on hold on hold", async () => {
    const s = await about();
    s.file.outside(drawing("theirs"));
    await s.pass(3000);
    s.second.outside("this is not json");
    await s.session.open();
    expect([s.session.name, s.session.stale]).toEqual(["harness.json", true]);
    s.edit("edited");
    await s.pass(3000);
    expect(s.file.title()).toBe("theirs");
  });
});

describe("a new drawing begun while the file of the last one is being found", () => {
  const link = (s: Setup): FileLink => ({
    kind: "handle",
    key: "k",
    seen: fingerprint(s.file.state.text),
  });
  const begin = (s: Setup): void => {
    s.session.detach();
    s.store.load({ meta: { title: "new" } });
  };
  const notLinked = async (s: Setup): Promise<void> => {
    expect([s.session.attached, s.session.link()]).toEqual([false, null]);
    s.edit("new drawing");
    await s.pass(3000);
    expect([s.file.title(), s.file.state.writes]).toEqual(["mine", 0]);
  };

  it("is not given that file when the handle arrives", async () => {
    const s = setup();
    const found = deferred<FileHandleLike | null>();
    vi.mocked(followLink).mockReturnValueOnce(found.promise);
    const restoring = s.session.restore(link(s));
    begin(s);
    // the browser's copy is written before the search ends, and must not keep the old link
    expect(s.session.link()).toBeNull();
    found.resolve(s.file.handle);
    await restoring;
    await notLinked(s);
  });

  it("is not given that file when the saves folder answers", async () => {
    const s = setup();
    const read = deferred<File>();
    vi.mocked(followLink).mockResolvedValueOnce(s.file.handle);
    const getFile = vi.spyOn(s.file.handle, "getFile").mockReturnValueOnce(read.promise);
    const restoring = s.session.restore({ ...link(s), kind: "saves" });
    await s.pass(0);
    expect(getFile).toHaveBeenCalledTimes(1);
    begin(s);
    read.resolve(new File([s.file.state.text], "harness.json"));
    await restoring;
    await notLinked(s);
  });

  it("is not given that file when the browser says whether it can be written", async () => {
    const s = setup();
    const allowed = deferred<PermissionState>();
    vi.mocked(followLink).mockResolvedValueOnce(s.file.handle);
    const query = vi.spyOn(s.file.handle, "queryPermission").mockReturnValueOnce(allowed.promise);
    const restoring = s.session.restore(link(s));
    await s.pass(0);
    expect(query).toHaveBeenCalledTimes(1);
    begin(s);
    allowed.resolve("granted");
    await restoring;
    await notLinked(s);
  });

  it("keeps the file it was opened from, when another was opened meanwhile", async () => {
    const s = setup();
    const allowed = deferred<PermissionState>();
    vi.mocked(followLink).mockResolvedValueOnce(s.file.handle);
    vi.spyOn(s.file.handle, "queryPermission").mockReturnValueOnce(allowed.promise);
    const restoring = s.session.restore(link(s));
    await s.pass(0);
    s.pickers.open = s.second.handle;
    await s.session.open();
    allowed.resolve("granted");
    await restoring;
    expect(s.session.name).toBe("second.json");
    s.edit("edited");
    await s.pass(3000);
    expect([s.file.title(), s.second.title()]).toEqual(["mine", "edited"]);
  });
});

describe("Open, after the page is loaded again", () => {
  /** Another page, with what the first one left in the browser. */
  const loadedAgain = async (first: Setup): Promise<Setup> => {
    const left = { doc: first.store.snapshot(), link: first.session.link(), safe: first.session.safe() };
    const s = setup();
    s.file.state.text = first.file.state.text;
    s.store.load(left.doc, { reason: "init" });
    // an answer nobody asks for would be left for the next search
    if (left.link) vi.mocked(followLink).mockResolvedValueOnce(s.file.handle);
    await s.session.restore(left.link ?? null, left.safe);
    return s;
  };
  const asked = async (s: Setup): Promise<number> => {
    await s.session.open();
    return s.dialogs.confirm.mock.calls.length;
  };
  const sample = (): Setup => {
    const s = setup();
    s.session.detach();
    s.store.load(sampleDoc(t), { reason: "init" });
    return s;
  };

  it("does not ask about the sample, or a file, that nobody touched", async () => {
    expect(await asked(await loadedAgain(sample()))).toBe(0);
    // the file is not written as the editor writes it, so its own text cannot tell
    const linked = await loadedAgain(await linkedToFile());
    expect(linked.session.autosaving).toBe(true);
    expect(await asked(linked)).toBe(0);
  });

  it("asks when it was edited, before or after", async () => {
    const before = sample();
    before.edit("work");
    expect(await asked(await loadedAgain(before))).toBe(1);
    const after = await loadedAgain(sample());
    after.edit("work");
    expect(await asked(after)).toBe(1);
  });

  it("asks when the edits could not reach the file", async () => {
    const s = await linkedToFile();
    s.file.state.failWrites = true;
    s.edit("nowhere");
    await s.pass();
    expect(await asked(await loadedAgain(s))).toBe(1);
  });

  it("asks when the file no longer holds the drawing, or cannot be found", async () => {
    const s = await linkedToFile();
    s.file.outside(drawing("theirs"));
    const changed = await loadedAgain(s);
    expect(changed.session.stale).toBe(true);
    expect(await asked(changed)).toBe(1);

    const first = await linkedToFile();
    const lost = setup();
    lost.store.load(first.store.snapshot(), { reason: "init" });
    vi.mocked(followLink).mockResolvedValueOnce(null);
    await lost.session.restore(first.session.link() ?? null, first.session.safe());
    expect(await asked(lost)).toBe(1);
  });

  it("asks about an edit made while the file was being found", async () => {
    const first = await linkedToFile();
    const s = setup();
    s.store.load(first.store.snapshot(), { reason: "init" });
    const found = deferred<FileHandleLike | null>();
    vi.mocked(followLink).mockReturnValueOnce(found.promise);
    const restoring = s.session.restore(first.session.link() ?? null, first.session.safe());
    expect(s.session.safe()).toBeUndefined();
    s.edit("quick");
    found.resolve(s.file.handle);
    await restoring;
    expect(s.session.safe()).toBeDefined();
    expect(await asked(s)).toBe(1);
  });
});

describe("Save", () => {
  it("says why it failed, and writes nothing", async () => {
    const s = await opened();
    s.file.state.failWrites = true;
    await s.session.save();
    expect(s.toast.error).toHaveBeenCalledTimes(1);
    expect(s.toast.error.mock.calls[0]?.[0]).toBe("toast.saveFailed");
    expect(s.file.state.writes).toBe(0);
  });

  it("asks before overwriting a file that was changed from outside, and writes on a yes", async () => {
    const s = await opened();
    s.file.outside(drawing("theirs"));
    await s.pass(2100);
    s.edit("mine again");
    await s.session.save();
    expect(s.dialogs.confirm).toHaveBeenCalledTimes(1);
    expect(s.file.title()).toBe("mine again");
  });
});

describe("the link kept beside a drawing the file must not be given", () => {
  /** The page is loaded again: another session, with the drawing and the link the first one left. */
  const pageLoadedAgain = async (s: Setup): Promise<FileSession> => {
    const link = s.session.link();
    vi.mocked(followLink).mockResolvedValueOnce(s.file.handle);
    const again = createFileSession({ ...s, t, openWithoutLink: vi.fn() });
    await again.restore(link ?? null);
    return again;
  };

  it("does not call the file unchanged after an undo past a Reload", async () => {
    const s = await linkedToFile();
    await reloaded(s);
    s.store.undo();
    const again = await pageLoadedAgain(s);
    expect(again).toMatchObject({ attached: true, stale: true, autosaving: false });
  });

  it("does not call the file unchanged after a Reload that could not use it", async () => {
    const s = await linkedToFile();
    s.file.outside("{ not a drawing");
    await s.session.reload();
    const again = await pageLoadedAgain(s);
    expect(again).toMatchObject({ attached: true, stale: true, autosaving: false });
  });

  it("goes on as before when the two agree", async () => {
    const again = await pageLoadedAgain(await linkedToFile());
    expect(again).toMatchObject({ attached: true, stale: false, autosaving: true });
  });
});

describe("Open, with a drawing on screen", () => {
  const asked = (s: Setup): number => s.dialogs.confirm.mock.calls.length;

  it("asks before it replaces work that is in no file, and a no leaves it there", async () => {
    const s = setup();
    s.edit("only here");
    s.dialogs.confirm.mockResolvedValueOnce(false);
    await s.session.open();
    expect([asked(s), s.screen(), s.session.attached]).toEqual([1, "only here", false]);
    await s.session.open();
    expect([asked(s), s.screen()]).toEqual([2, "mine"]);
  });

  it("asks about a drawing the browser had kept from another time", async () => {
    const s = setup();
    s.store.load({ meta: { title: "from yesterday" } }, { reason: "init" });
    s.dialogs.confirm.mockResolvedValueOnce(false);
    await s.session.open();
    expect(s.screen()).toBe("from yesterday");
  });

  it("does not ask when nothing was drawn since a new drawing, or since it was undone", async () => {
    const s = setup();
    s.session.detach();
    s.store.load({ meta: { title: "a new one" } });
    s.edit("x");
    s.store.undo();
    await s.session.open();
    expect([asked(s), s.screen()]).toEqual([0, "mine"]);
  });

  it("writes an edit still waiting to its own file first, and does not ask", async () => {
    const s = await opened();
    s.edit("last moment");
    s.pickers.open = s.second.handle;
    await s.session.open();
    expect([asked(s), s.file.title(), s.screen()]).toEqual([0, "last moment", "other file"]);
  });

  it("asks when the edits could not reach the file", async () => {
    const s = await opened();
    s.file.state.failWrites = true;
    s.edit("nowhere");
    await s.pass();
    s.dialogs.confirm.mockResolvedValueOnce(false);
    await s.session.open();
    expect(s.screen()).toBe("nowhere");
  });

  it("does not ask after a Save as", async () => {
    const s = setup();
    s.edit("drawn");
    await s.session.save();
    expect(s.second.title()).toBe("drawn");
    await s.session.open();
    expect([asked(s), s.screen()]).toEqual([0, "mine"]);
  });
});
