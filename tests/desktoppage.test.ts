import { afterEach, describe, expect, it, vi } from "vitest";
import type { DesktopBridge } from "@/app/desktop";
import { Store } from "@/core/store";
import { addMessages, setLocale, t as translate } from "@/i18n";
import { en } from "@/i18n/en";
import { it as italian } from "@/i18n/it";
import { DESKTOP_MESSAGES, installDesktopPickers, listenToDesktop } from "@/io/desktop";
import { parseLink } from "@/io/filelink";
import { createFileSession } from "@/io/filesession";

/**
 * The page in the desktop app, over a bridge made of plain objects: a disk that
 * outlives the page, so that the app can be closed and opened again.
 */

const PATH = "/drive/Front.json";
const drawing = (title: string): string => JSON.stringify({ meta: { title } });
const titleOf = (text: string): string => (JSON.parse(text) as { meta: { title: string } }).meta.title;

/** The computer: its files, what the browser part keeps, and what the person picks next. */
function computer(files: Record<string, string> = {}) {
  const disk = new Map(Object.entries(files).map(([path, text]) => [path, { text, modified: 1000.5 }]));
  const state = {
    disk,
    kept: { doc: null as string | null, link: null as string | null },
    pick: null as string | null,
    writes: 0,
    /** a drive that does not answer */
    stuck: false,
    fail: "",
    suggested: "",
  };
  const file = (path: string) => ({ path, name: path.split("/").pop()! });
  const picked = () => Promise.resolve(state.pick === null ? null : file(state.pick));
  let command: (id: string) => void = () => undefined;
  let closing: () => Promise<void> = () => Promise.resolve();
  const refuse = (channel: string, text: string) =>
    Promise.reject(new Error(`Error invoking remote method '${channel}': Error: ${text}`));
  const bridge: DesktopBridge = {
    platform: "linux",
    openDialog: picked,
    saveDialog: (name) => {
      state.suggested = name;
      return picked();
    },
    known: (path) => Promise.resolve(disk.has(path) ? file(path) : null),
    stat: (path) => {
      const found = disk.get(path);
      if (state.fail || !found) return refuse("desktop:stat", state.fail || "gone");
      return Promise.resolve({ modified: found.modified, size: new TextEncoder().encode(found.text).length });
    },
    read: (path) => {
      const found = disk.get(path);
      if (state.fail || !found) return refuse("desktop:read", state.fail || "gone");
      return Promise.resolve({ ...found });
    },
    write: (path, text) => {
      if (state.stuck) return new Promise(() => undefined);
      if (state.fail) return refuse("desktop:write", state.fail);
      state.writes++;
      const modified = (disk.get(path)?.modified ?? 0) + 10;
      disk.set(path, { text, modified });
      return Promise.resolve({ modified });
    },
    onCommand: (listener) => {
      command = listener;
      return () => undefined;
    },
    onClosing: (listener) => void (closing = listener),
  };
  return {
    disk,
    state,
    bridge,
    title: (path = PATH) => titleOf(disk.get(path)!.text),
    outside: (text: string) => void disk.set(PATH, { text, modified: 9000 }),
    menu: (id: string) => command(id),
    close: () => closing(),
  };
}
type Computer = ReturnType<typeof computer>;

class Field {
  tagName = "INPUT";
  isContentEditable = false;
  blur = vi.fn();
}

/** The app is started: the page is loaded, with what the last run left. */
async function start(pc: Computer) {
  const { state } = pc;
  vi.useFakeTimers();
  vi.stubGlobal("HTMLElement", Field);
  vi.stubGlobal("window", {
    harnessDesktop: pc.bridge,
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id?: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id?: ReturnType<typeof setInterval>) => clearInterval(id),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  const page = { activeElement: null as Field | null, visibilityState: "visible" };
  vi.stubGlobal("document", Object.assign(page, { addEventListener: () => undefined }));
  installDesktopPickers(pc.bridge);

  const toast = { show: vi.fn(), error: vi.fn() };
  const dialogs = {
    confirm: vi.fn(() => Promise.resolve(true)),
    alert: vi.fn(() => Promise.resolve()),
    prompt: vi.fn(() => Promise.resolve(null)),
    choose: vi.fn(() => Promise.resolve(null)),
  };
  const store = new Store();
  const keepLink = (): void => {
    const link = session.link();
    if (link !== undefined) state.kept.link = link && JSON.stringify(link);
  };
  const session = createFileSession({
    store,
    toast,
    dialogs,
    t: (key, params) => (params ? `${key} ${Object.values(params).join()}` : key),
    openWithoutLink: vi.fn(),
    linkChanged: keepLink,
  });
  // what main.ts does with every change, and on closing
  let timer: ReturnType<typeof setTimeout> | undefined;
  const keepDrawing = (): void => {
    clearTimeout(timer);
    timer = undefined;
    state.kept.doc = JSON.stringify(store.doc);
    keepLink();
  };
  store.setPersister(() => {
    session.queueAutosave();
    clearTimeout(timer);
    timer = setTimeout(keepDrawing, 250);
  });
  const run = vi.fn();
  const modal = { open: false };
  listenToDesktop(pc.bridge, {
    run,
    isDialogOpen: () => modal.open,
    finish: () => {
      if (timer !== undefined) keepDrawing();
      return session.finish();
    },
  });

  const link = parseLink(state.kept.link);
  store.load(state.kept.doc ? JSON.parse(state.kept.doc) : {}, { reason: "init" });
  await session.restore(link);
  return {
    store,
    session,
    toast,
    dialogs,
    run,
    modal,
    page,
    edit: (title: string): void => void store.edit((d) => void (d.meta.title = title)),
    screen: (): string => store.doc.meta.title,
    pass: async (ms = 1000): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms)),
  };
}

/** The app with Front.json open, and nothing waiting to be written. */
async function opened() {
  const pc = computer({ [PATH]: drawing("mine") });
  pc.state.pick = PATH;
  const app = await start(pc);
  await app.session.open();
  await app.pass();
  return { pc, app };
}

/** The app is gone, without a chance to finish anything, and started again. */
function restart(pc: Computer) {
  vi.clearAllTimers();
  return start(pc);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("files of the desktop app", () => {
  it("opens a file, keeps its path, and writes the edits to it", async () => {
    const { pc, app } = await opened();
    expect([app.screen(), app.session.name, app.session.autosaving]).toEqual(["mine", "Front.json", true]);
    expect(parseLink(pc.state.kept.link)).toMatchObject({ kind: "path", key: PATH });
    expect(pc.state.writes).toBe(0);
    app.edit("edited");
    await app.pass();
    expect([pc.title(), pc.state.writes]).toEqual(["edited", 1]);
  });

  it("asks where to save the first time only, and Save As moves to the other file", async () => {
    const pc = computer();
    const app = await start(pc);
    app.edit("one");
    pc.state.pick = PATH;
    await app.session.save();
    expect(pc.state.suggested).toMatch(/\.json$/);
    pc.state.pick = "/drive/Rear.json";
    app.edit("two");
    await app.session.save();
    expect([...pc.disk.keys()]).toEqual([PATH]);
    app.edit("three");
    await app.session.saveAs();
    expect([pc.title(), pc.title("/drive/Rear.json")]).toEqual(["two", "three"]);
    expect(parseLink(pc.state.kept.link)?.key).toBe("/drive/Rear.json");
  });

  it("does nothing when a dialog is dismissed", async () => {
    const { pc, app } = await opened();
    pc.state.pick = null;
    await app.session.open();
    await app.session.saveAs();
    expect([app.screen(), app.session.name, pc.state.writes]).toEqual(["mine", "Front.json", 0]);
    expect(app.dialogs.alert).not.toHaveBeenCalled();
    expect(app.toast.error).not.toHaveBeenCalled();
  });

  it("says why a Save failed without the words Electron puts in front", async () => {
    const { pc, app } = await opened();
    pc.state.fail = "The disk is full";
    await app.session.save();
    expect(app.toast.error).toHaveBeenCalledWith("toast.saveFailed The disk is full");
  });
});

describe("started again", () => {
  it("has the drawing and its file, and goes on writing without a question", async () => {
    const { pc, app } = await opened();
    app.edit("one");
    await app.pass();
    const again = await restart(pc);
    expect(again.session).toMatchObject({ name: "Front.json", autosaving: true, stale: false });
    again.edit("two");
    await again.pass();
    expect(pc.title()).toBe("two");
    expect(again.dialogs.confirm).not.toHaveBeenCalled();
  });

  it("shows a file changed in the meantime as changed, and leaves it alone", async () => {
    const { pc } = await opened();
    pc.outside(drawing("theirs"));
    const again = await restart(pc);
    expect([again.screen(), again.session.stale]).toEqual(["mine", true]);
    again.edit("late");
    await again.pass();
    await pc.close();
    expect(pc.title()).toBe("theirs");
  });

  it.each(["missing", "unreadable"])("keeps the drawing, with no file, when it is %s", async (how) => {
    const { pc } = await opened();
    if (how === "missing") pc.disk.clear();
    else pc.state.fail = "no permission";
    const again = await restart(pc);
    expect([again.screen(), again.session.attached]).toEqual(["mine", false]);
    pc.state.fail = "";
    again.edit("late");
    await again.pass();
    await pc.close();
    expect(pc.state.writes).toBe(0);
    expect(titleOf(pc.state.kept.doc!)).toBe("late");
  });

  it("still does not write over a file after an undo past a Reload", async () => {
    const { pc, app } = await opened();
    pc.outside(drawing("theirs"));
    await app.session.reload();
    app.store.undo();
    await pc.close();
    const again = await restart(pc);
    expect([again.screen(), again.session.stale]).toEqual(["mine", true]);
    again.edit("late");
    await again.pass();
    expect(pc.title()).toBe("theirs");
  });

  it("means nothing to a browser that finds the link", async () => {
    const { pc } = await opened();
    const link = parseLink(pc.state.kept.link);
    const again = await restart(pc);
    again.session.detach();
    delete window.harnessDesktop;
    await again.session.restore(link);
    expect(again.session.attached).toBe(false);
  });
});

describe("closing", () => {
  it("writes the last edit to the file and beside it, and they agree the next time", async () => {
    const { pc, app } = await opened();
    app.edit("last");
    await pc.close();
    expect([pc.title(), titleOf(pc.state.kept.doc!)]).toEqual(["last", "last"]);
    const again = await restart(pc);
    expect([again.screen(), again.session.stale]).toEqual(["last", false]);
  });

  it("takes in what is still being typed", async () => {
    const { pc, app } = await opened();
    app.page.activeElement = new Field();
    app.page.activeElement.blur.mockImplementation(() => app.edit("typed"));
    await pc.close();
    expect(pc.title()).toBe("typed");
  });

  it("writes nothing when nothing changed", async () => {
    const { pc } = await opened();
    await pc.close();
    await restart(pc);
    await pc.close();
    expect([pc.disk.get(PATH)!.text, pc.state.writes]).toEqual([drawing("mine"), 0]);
  });

  it("does not write over a file changed a moment ago", async () => {
    const { pc, app } = await opened();
    app.edit("last");
    pc.outside(drawing("theirs"));
    await pc.close();
    expect([pc.title(), titleOf(pc.state.kept.doc!)]).toEqual(["theirs", "last"]);
    expect((await restart(pc)).session.stale).toBe(true);
  });

  it("tries once more a write that had failed", async () => {
    const { pc, app } = await opened();
    pc.state.fail = "in use";
    app.edit("last");
    await app.pass();
    pc.state.fail = "";
    await pc.close();
    expect(pc.title()).toBe("last");
  });

  it("ends even if the drive never answers, with the drawing kept", async () => {
    const { pc, app } = await opened();
    pc.state.stuck = true;
    app.edit("last");
    const done = vi.fn();
    void pc.close().then(done);
    await app.pass(3900);
    expect(done).toHaveBeenCalled();
    expect(titleOf(pc.state.kept.doc!)).toBe("last");
  });
});

describe("the menu", () => {
  it("runs commands, but not behind a dialog", async () => {
    const { pc, app } = await opened();
    pc.menu("doc.save");
    app.modal.open = true;
    pc.menu("doc.new");
    expect(app.run.mock.calls).toEqual([["doc.save"]]);
  });

  it("leaves Undo and the like to the field being typed in", async () => {
    const { pc, app } = await opened();
    const field = (app.page.activeElement = new Field());
    for (const id of ["edit.undo", "edit.redo", "edit.copy", "edit.paste"]) pc.menu(id);
    expect(app.run).not.toHaveBeenCalled();
    pc.menu("view.zoomIn");
    expect(field.blur).not.toHaveBeenCalled();
    // Save has to find in the drawing what was being typed
    field.blur.mockImplementation(() => expect(app.run).not.toHaveBeenCalledWith("doc.save"));
    pc.menu("doc.save");
    expect(field.blur).toHaveBeenCalledOnce();
    expect(app.run.mock.calls).toEqual([["view.zoomIn"], ["doc.save"]]);
  });
});

it("has its own words only for messages that would not be true in the app", () => {
  for (const [messages, own] of [
    [en, DESKTOP_MESSAGES.en],
    [italian, DESKTOP_MESSAGES.it],
  ] as const) {
    for (const [key, text] of Object.entries(own)) {
      // the app asks where an export goes, and the message comes before the answer
      if (key === "toast.exported") continue;
      expect((messages as Record<string, string>)[key]).toMatch(/browser/);
      expect(text).not.toMatch(/browser/);
    }
  }
  addMessages("en", DESKTOP_MESSAGES.en);
  setLocale("en");
  expect(translate("module.keep.tip")).toBe(DESKTOP_MESSAGES.en["module.keep.tip"]);
});
