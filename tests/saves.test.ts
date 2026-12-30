import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "@/core/store";
import { serializeDoc } from "@/io/file";
import { fingerprint, parseLink } from "@/io/filelink";
import type { FileLink } from "@/io/filelink";
import { createFileSession } from "@/io/filesession";
import { saveNameFrom } from "@/io/saves";
import { answerSaves, isOwnPage, isSaveName } from "../saves.plugin";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "saves-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe("the saves folder", () => {
  it("writes, lists and reads a drawing, and leaves nothing else behind", async () => {
    expect((await answerSaves(dir, "write", { name: "Front.json", text: "{}" })).status).toBe(200);
    await writeFile(join(dir, ".gitignore"), "*");
    expect((await answerSaves(dir, "list", {})).body).toMatchObject([{ name: "Front.json" }]);
    expect((await answerSaves(dir, "read", { name: "Front.json" })).body).toMatchObject({ text: "{}" });
    expect((await answerSaves(dir, "read", { name: "Rear.json" })).status).toBe(404);
    expect((await readdir(dir)).sort()).toEqual([".gitignore", "Front.json"]);
  });

  it("has no way out of the folder", async () => {
    const bad = [
      "../x.json",
      "a/b.json",
      "a\\b.json",
      ".hidden.json",
      "/etc/x.json",
      "x.txt",
      "C:x.json",
      "",
      3,
    ];
    for (const name of bad) {
      expect(isSaveName(name)).toBe(false);
      expect((await answerSaves(dir, "write", { name, text: "{}" })).status).toBe(400);
    }
    expect(isSaveName("2027 Master Nets.json")).toBe(true);
  });

  it("answers this page only", () => {
    const from = (headers: Record<string, string>, method = "POST") => isOwnPage({ method, headers });
    const ok = { host: "localhost:5173", "x-harness-saves": "1", origin: "http://localhost:5173" };
    expect(from(ok)).toBe(true);
    expect(from(ok, "GET")).toBe(false);
    expect(from({ ...ok, origin: "https://elsewhere.example" })).toBe(false);
    expect(from({ ...ok, host: "elsewhere.example" })).toBe(false);
    expect(from({ host: ok.host, origin: ok.origin })).toBe(false);
  });

  it("makes a file name of what is typed", () => {
    expect(["Front harness", "a/b: c.json", "  ..x. ", "///"].map(saveNameFrom)).toEqual([
      "Front harness.json",
      "a b c.json",
      "x.json",
      "",
    ]);
  });
});

/** A page in a browser that cannot write files, with the folder behind it. */
function page(typed: string | null = "Front") {
  const kept: { link: FileLink | null } = { link: null };
  vi.stubGlobal("location", { hostname: "localhost" });
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    const { status, body } = await answerSaves(dir, url.replace("__saves/", ""), JSON.parse(init.body));
    return { ok: status === 200, status, json: () => Promise.resolve(body) };
  });
  const dialogs = {
    confirm: vi.fn(() => Promise.resolve(true)),
    alert: vi.fn(() => Promise.resolve()),
    prompt: vi.fn(() => Promise.resolve(typed)),
    choose: vi.fn(() => Promise.resolve(null)),
  };
  const toast = { show: vi.fn(), error: vi.fn() };
  const store = new Store();
  const pickSave = vi.fn((names: string[]): Promise<{ name: string } | "elsewhere" | null> =>
    Promise.resolve({ name: names[0]! }),
  );
  const session = createFileSession({
    store,
    toast,
    dialogs,
    t: (key: string) => key,
    openWithoutLink: vi.fn(),
    linkChanged: () => {
      const link = session.link();
      if (link !== undefined) kept.link = link;
    },
    pickSave,
  });
  store.setPersister(() => session.queueAutosave());
  const retitle = (title: string): void => void store.edit((d) => void (d.meta.title = title));
  return { session, store, dialogs, toast, kept, retitle, pickSave };
}
const onDisk = async (name = "Front.json"): Promise<string> =>
  (JSON.parse(await readFile(join(dir, name), "utf8")) as { meta: { title: string } }).meta.title;
/** Longer than any machine takes, and within the time a test that waits for a save is given. */
const SLOW = 10_000;
/** Waits until the drawing is in the file and the link kept in the browser knows it, however long that takes. */
const autosaved = (p: ReturnType<typeof page>): Promise<void> =>
  vi.waitFor(() => expect(p.kept.link?.seen).toBe(fingerprint(serializeDoc(p.store.doc))), { timeout: SLOW });
/** Long enough for an autosave to have started, where there should be none. */
const autosaveDue = (): Promise<void> => new Promise((done) => setTimeout(done, 900));

describe("saving where the browser cannot write files", () => {
  it("asks for a name once, and then keeps to that file", async () => {
    const p = page();
    await p.session.restore(null);
    p.retitle("one");
    await p.session.save();
    p.retitle("two");
    await p.session.save();
    expect(await onDisk()).toBe("two");
    p.retitle("three");
    await autosaved(p);
    expect(await onDisk()).toBe("three");
    expect(p.dialogs.prompt).toHaveBeenCalledTimes(1);
    expect(await readdir(dir)).toEqual(["Front.json"]);
  }, 15_000);

  it("goes on with the same file after the page is loaded again, without a question", async () => {
    const first = page();
    await first.session.restore(null);
    first.retitle("one");
    await first.session.save();
    first.retitle("two");
    await autosaved(first);

    const again = page();
    again.store.load(JSON.parse(JSON.stringify(first.store.doc)));
    await again.session.restore(first.kept.link);
    expect(again.session).toMatchObject({ name: "Front.json", autosaving: true, stale: false });
    again.retitle("three");
    await again.session.save();
    expect(await onDisk()).toBe("three");
    expect(again.dialogs.prompt).not.toHaveBeenCalled();
    expect(again.dialogs.confirm).not.toHaveBeenCalled();
  }, 15_000);

  it("asks before writing over a file somebody changed in the meantime", async () => {
    const first = page();
    await first.session.restore(null);
    await first.session.save();
    await writeFile(join(dir, "Front.json"), JSON.stringify({ meta: { title: "theirs" } }));

    const again = page();
    await again.session.restore(first.kept.link);
    expect(again.session.stale).toBe(true);
    again.retitle("mine");
    await autosaveDue();
    expect(await onDisk()).toBe("theirs");
    again.dialogs.confirm.mockResolvedValueOnce(false);
    await again.session.save();
    expect(await onDisk()).toBe("theirs");
  });

  it("starts with no file when the one it had is gone, and asks before taking a name in use", async () => {
    const p = page();
    await p.session.restore({ kind: "saves", key: "Gone.json", seen: "" });
    expect(p.session.attached).toBe(false);
    await writeFile(join(dir, "Front.json"), JSON.stringify({ meta: { title: "theirs" } }));
    p.dialogs.confirm.mockResolvedValueOnce(false);
    await p.session.save();
    expect(await onDisk()).toBe("theirs");
  });

  it("opens from the folder, and lets go of the file with a new drawing", async () => {
    await writeFile(join(dir, "Rear.json"), JSON.stringify({ meta: { title: "rear" } }));
    const p = page("Other");
    await p.session.restore(null);
    await p.session.open();
    expect([p.session.name, p.store.doc.meta.title]).toEqual(["Rear.json", "rear"]);
    p.session.detach();
    p.retitle("new");
    await p.session.save();
    expect([await onDisk("Rear.json"), await onDisk("Other.json")]).toEqual(["rear", "new"]);
  });

  it("keeps the file when a drawing from elsewhere is looked for and none is chosen", async () => {
    const p = page();
    await p.session.restore(null);
    await p.session.save();
    p.pickSave.mockResolvedValueOnce("elsewhere");
    await p.session.open();
    expect(p.session.name).toBe("Front.json");
  });
});

describe("the link kept in the browser", () => {
  it("is believed only when it is whole", () => {
    expect(parseLink('{"kind":"saves","key":"a.json","seen":"1"}')).toEqual({
      kind: "saves",
      key: "a.json",
      seen: "1",
    });
    for (const raw of [null, "", "{", "null", '{"kind":"other","key":"a","seen":"1"}'])
      expect(parseLink(raw)).toBeNull();
    expect(fingerprint("ab")).not.toBe(fingerprint("ba"));
  });
});
