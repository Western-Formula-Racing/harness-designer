import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { createAutosave, SAFE_KEY, UNREADABLE_KEY } from "@/io/autosave";
import { LINK_KEY } from "@/io/filelink";
import type { FileLink } from "@/io/filelink";
import { DOC_KEY } from "@/io/storage";

const linkTo = (key: string, seen = "1:a"): FileLink => ({ kind: "saves", key, seen });

/** The storage every tab of the site shares. `refuses` are the keys there is no room for. */
function sharedStorage() {
  const kept = new Map<string, string>();
  const refuses = new Set<string>();
  return {
    kept,
    refuses,
    get: (key: string) => kept.get(key) ?? null,
    set: (key: string, value: string) => {
      if (refuses.has(key)) return "quota" as const;
      kept.set(key, value);
      return "ok" as const;
    },
    remove: (key: string) => void kept.delete(key),
    title: () => (JSON.parse(kept.get(DOC_KEY) ?? "{}") as { meta?: { title: string } }).meta?.title,
    link: () => JSON.parse(kept.get(LINK_KEY) ?? "null") as FileLink | null,
  };
}

function tab(storage: ReturnType<typeof sharedStorage>, title: string, link: FileLink | null | undefined) {
  const state = { title, link, safe: "2:b" as string | undefined };
  const onSaved = vi.fn();
  const onFailed = vi.fn();
  const autosave = createAutosave({
    storage,
    doc: () => normalizeDoc({ meta: { title: state.title } }),
    link: () => state.link,
    safe: () => state.safe,
    onSaved,
    onFailed,
  });
  return { state, autosave, onSaved, onFailed };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the drawing and its link in the browser", () => {
  it("are written together, a moment after the last change", () => {
    const storage = sharedStorage();
    const a = tab(storage, "one", linkTo("A.json"));
    a.autosave.queue();
    vi.advanceTimersByTime(200);
    a.state.title = "two";
    a.autosave.queue();
    vi.advanceTimersByTime(200);
    expect(storage.kept.size).toBe(0);
    vi.advanceTimersByTime(100);
    expect([storage.title(), storage.link()?.key]).toEqual(["two", "A.json"]);
    expect(a.onSaved).toHaveBeenCalledTimes(1);
  });

  it("do not leave an old drawing with the newer state of its file when there is no room", () => {
    const storage = sharedStorage();
    const a = tab(storage, "old", linkTo("A.json", "old"));
    a.autosave.queue();
    vi.runAllTimers();
    storage.refuses.add(DOC_KEY);
    a.state.title = "new";
    a.autosave.queue();
    vi.runAllTimers();
    expect(a.onFailed).toHaveBeenCalledWith("quota");
    expect([storage.title(), storage.link()]).toEqual(["old", null]);
    // the file takes the edit, and what it holds is now known
    a.state.link = linkTo("A.json", "new");
    a.autosave.save();
    expect([storage.title(), storage.link()]).toEqual(["old", null]);
    storage.refuses.clear();
    a.autosave.save();
    expect([storage.title(), storage.link()?.seen]).toEqual(["new", "new"]);
  });

  it("do not leave the link of an earlier file when only the link finds no room", () => {
    const storage = sharedStorage();
    const a = tab(storage, "one", linkTo("A.json"));
    a.autosave.save();
    storage.refuses.add(LINK_KEY);
    a.state.title = "two";
    a.state.link = linkTo("B.json");
    a.autosave.save();
    expect([storage.title(), storage.link()]).toEqual(["two", null]);
  });

  it("keep the word of what is safe while the file is still being found", () => {
    const storage = sharedStorage();
    const a = tab(storage, "one", undefined);
    a.autosave.save();
    a.state.safe = undefined;
    a.autosave.save();
    expect(storage.get(SAFE_KEY)).toBe("2:b");
  });

  it("leave no word of what is safe when that finds no room", () => {
    const storage = sharedStorage();
    const a = tab(storage, "one", null);
    a.autosave.save();
    storage.refuses.add(SAFE_KEY);
    a.autosave.save();
    expect([storage.title(), storage.get(SAFE_KEY)]).toEqual(["one", null]);
  });

  it("stay a pair when another tab saved in between", () => {
    const storage = sharedStorage();
    const a = tab(storage, "drawing A", linkTo("A.json"));
    const b = tab(storage, "drawing B", linkTo("B.json"));
    a.autosave.queue();
    vi.runAllTimers();
    b.autosave.queue();
    vi.runAllTimers();
    a.autosave.save(); // the file of A was written, a little after B saved
    expect([storage.title(), storage.link()?.key]).toEqual(["drawing A", "A.json"]);
  });

  it("leave the link alone while the file is still being looked for", () => {
    const storage = sharedStorage();
    storage.set(LINK_KEY, JSON.stringify(linkTo("A.json")));
    tab(storage, "one", undefined).autosave.save();
    expect(storage.link()?.key).toBe("A.json");
  });

  it("do not tell the other tabs about a drawing that was already there", () => {
    const a = tab(sharedStorage(), "one", null);
    a.autosave.save();
    a.autosave.save();
    expect(a.onSaved).toHaveBeenCalledTimes(1);
  });
});

describe("a page that is going away", () => {
  it("writes what was waiting, once, and nothing when nothing was", () => {
    const storage = sharedStorage();
    const a = tab(storage, "last edit", null);
    a.autosave.flush();
    expect(storage.kept.size).toBe(0);
    a.autosave.queue();
    a.autosave.flush();
    expect(storage.title()).toBe("last edit");
    // another tab saves, and the timer that was waiting must not come after it
    tab(storage, "other tab", null).autosave.save();
    vi.runAllTimers();
    expect(storage.title()).toBe("other tab");
  });
});

describe("what a page finds when it is loaded", () => {
  it("is the drawing with its link, or nothing", () => {
    const storage = sharedStorage();
    expect(tab(storage, "", null).autosave.restore()).toEqual({
      doc: null,
      link: null,
      safe: "",
      unreadable: false,
    });
    tab(storage, "one", linkTo("A.json")).autosave.save();
    const found = tab(storage, "", null).autosave.restore();
    expect([found.doc?.meta.title, found.link?.key, found.safe]).toEqual(["one", "A.json", "2:b"]);
  });

  it("keeps a copy of a drawing it cannot read, and does not give its file to the sample", () => {
    const storage = sharedStorage();
    storage.set(DOC_KEY, '{"meta":{"title":"cut o');
    storage.set(LINK_KEY, JSON.stringify(linkTo("A.json")));
    const a = tab(storage, "sample", null);
    expect(a.autosave.restore()).toEqual({ doc: null, link: null, safe: "", unreadable: true });
    a.autosave.save();
    expect(storage.title()).toBe("sample");
    expect(storage.get(UNREADABLE_KEY)).toBe('{"meta":{"title":"cut o');
  });

  it("does not write over a drawing it can neither read nor copy", () => {
    const storage = sharedStorage();
    storage.set(DOC_KEY, "{cut");
    storage.refuses.add(UNREADABLE_KEY);
    const a = tab(storage, "sample", null);
    a.autosave.restore();
    a.autosave.save();
    expect(storage.get(DOC_KEY)).toBe("{cut");
    expect(a.onFailed).toHaveBeenCalledWith("quota");
  });
});
