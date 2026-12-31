import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneDoc, findNode } from "@/core/doc";
import { createJunction } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import * as settle from "@/core/settle";
import type { HarnessDoc } from "@/core/types";
import { FakeShared } from "./fakeshared";

const drawing = (): HarnessDoc =>
  normalizeDoc({
    nodes: [
      { id: "n1", x: 0, y: 0 },
      { id: "n2", x: 100, y: 0 },
    ],
    segments: [{ id: "s1", a: "n1", b: "n2" }],
    tables: [{ id: "t1", x: 0, y: 0, kind: "table", head: ["A"], rows: [["1"], ["2"]] }],
  });

const moveTo = (x: number) => (doc: HarnessDoc) => {
  findNode(doc, "n1")!.x = x;
};

let store: Store;
let shared: FakeShared;
let doc: HarnessDoc;
let reasons: string[];
let paused: number;
const persist = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  persist.mockReset();
  store = new Store();
  doc = drawing();
  shared = new FakeShared(store, doc);
  store.setPersister(persist);
  reasons = [];
  paused = 0;
  store.on("doc", ({ reason }) => reasons.push(reason));
  store.on("paused", () => paused++);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("opening a shared drawing", () => {
  it("takes the drawing as it is, and lets go of what was picked and of the history", () => {
    const own = new Store();
    own.load(drawing());
    own.edit(moveTo(5));
    own.select({ type: "node", id: "n1" });
    const loaded: string[] = [];
    own.on("load", ({ reason }) => loaded.push(reason ?? ""));
    // a node on its own at an odd size is something `load` would have tidied
    const odd = { ...drawing(), lengthsMoved: false };
    const text = JSON.stringify(odd);
    new FakeShared(own, odd);
    expect(own.doc).toBe(odd);
    expect(JSON.stringify(odd)).toBe(text);
    expect(own.selection).toBeNull();
    expect(own.canUndo).toBe(false);
    expect(loaded).toEqual(["shared"]);
    // the steps from before it was opened do not come back when it is left
    own.unshare();
    expect(own.canUndo).toBe(false);
  });

  it("refuses to be replaced, until it is left", () => {
    expect(() => store.load(drawing())).toThrow();
    expect(store.doc).toBe(doc);
    store.unshare();
    store.load(drawing());
    expect(store.doc).not.toBe(doc);
  });
});

describe("edits in a shared project", () => {
  it("are handed over, and neither saved here nor kept as steps of its own", () => {
    expect(store.edit(moveTo(5), "move")).toBe(true);
    expect(shared.taken).toMatchObject([{ reason: "move", since: null, anchored: false }]);
    expect(store.doc).toBe(doc);
    expect(persist).not.toHaveBeenCalled();
    expect(reasons).toEqual(["move"]);
    store.unshare();
    expect(store.canUndo).toBe(false);
  });

  it("say when they have found their row by themselves", () => {
    store.edit(moveTo(5), "cell", { anchored: true });
    expect(shared.taken[0]!.anchored).toBe(true);
  });

  it("tell nobody when nothing changed", () => {
    expect(store.edit(() => undefined)).toBe(false);
    expect(store.refused).toBe(false);
    expect(reasons).toEqual([]);
  });

  it("say when they were turned down, and what asked for them is drawn again as it was", () => {
    shared.refusing = true;
    expect(store.edit(moveTo(5))).toBe(false);
    expect(store.refused).toBe(true);
    expect(findNode(doc, "n1")!.x).toBe(0);
    expect(reasons).toEqual(["cancel"]);
    store.beginLive();
    store.live(moveTo(5));
    expect(store.endLive()).toBe(false);
    expect(store.refused).toBe(true);

    shared.refusing = false;
    store.edit(() => undefined);
    expect(store.refused).toBe(false);
    shared.paused = true;
    store.edit(moveTo(5));
    expect(store.refused).toBe(true);
    shared.paused = false;
    store.edit(moveTo(5));
    expect(store.refused).toBe(false);
  });

  it("leave the document as it was when they throw half way", () => {
    const text = JSON.stringify(doc);
    expect(() =>
      store.edit((d) => {
        moveTo(5)(d);
        d.tables[0]!.rows.shift();
        throw new Error("half way");
      }),
    ).toThrow("half way");
    expect(JSON.stringify(doc)).toBe(text);
    expect(store.doc).toBe(doc);
    expect(shared.taken).toEqual([]);
  });

  it("work out what follows until nothing more comes of it, three times at most", () => {
    let left = 0;
    const real = settle.syncDerived;
    const spy = vi.spyOn(settle, "syncDerived").mockImplementation((d) => {
      real(d);
      if (left-- > 0) d.meta.description += "+";
    });
    store.edit(moveTo(5));
    expect(spy).toHaveBeenCalledTimes(1);

    spy.mockClear();
    left = 1;
    store.edit(moveTo(6));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(doc.meta.description).toBe("+");

    spy.mockClear();
    left = 100;
    store.edit(moveTo(7));
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("are worked out once, as ever, by somebody working alone", () => {
    const alone = new Store();
    alone.load(drawing());
    const spy = vi.spyOn(settle, "syncDerived");
    alone.edit((d) => void (d.meta.title = "x"));
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("continuous edits in a shared project", () => {
  it("are one edit, handed over at the end", () => {
    store.beginLive();
    for (const x of [1, 2, 3]) store.live(moveTo(x), "move");
    expect(store.isLive).toBe(true);
    expect(shared.taken).toEqual([]);
    expect(store.endLive("moved")).toBe(true);
    expect(store.isLive).toBe(false);
    expect(shared.taken.map((edit) => [edit.reason, edit.doc.nodes[0]!.x])).toEqual([["moved", 3]]);
    expect(reasons).toEqual(["move", "move", "move", "moved"]);
  });

  it("are put back in place when they are cancelled, turned down or throw", () => {
    const node = doc.nodes[0]!;
    const row = doc.tables[0]!.rows[1]!;
    store.beginLive();
    store.live(moveTo(9));
    store.cancelLive();
    expect([store.doc, doc.nodes[0], doc.tables[0]!.rows[1], node.x]).toEqual([doc, node, row, 0]);
    expect(store.doc).toBe(doc);
    expect(doc.nodes[0]).toBe(node);
    expect(reasons.at(-1)).toBe("cancel");

    shared.refusing = true;
    store.beginLive();
    store.live(moveTo(9));
    expect(store.endLive()).toBe(false);
    expect(node.x).toBe(0);
    // the screen has drawn the drag, and has to draw what is there now
    expect(reasons.at(-1)).toBe("cancel");

    store.beginLive();
    store.live(moveTo(9));
    expect(() =>
      store.live(() => {
        throw new Error("half way");
      }),
    ).toThrow();
    expect(node.x).toBe(0);
    store.live(moveTo(10));
    expect(node.x).toBe(0);
    expect(store.endLive()).toBe(false);
  });

  it("change nothing without a beginning", () => {
    store.live(moveTo(9));
    expect(findNode(doc, "n1")!.x).toBe(0);
    expect(store.endLive()).toBe(false);
  });

  it("are not taken into an undo that comes in the middle", () => {
    store.edit(moveTo(3));
    store.beginLive();
    store.live(moveTo(9));
    expect(store.undo()).toBe(true);
    expect(findNode(doc, "n1")!.x).toBe(3);
    // the hand is still moving, and what it does from here on is of no use
    store.live(moveTo(20));
    expect(store.endLive()).toBe(false);
    expect(findNode(doc, "n1")!.x).toBe(3);
  });
});

describe("a project that takes no edits just now", () => {
  beforeEach(() => {
    shared.paused = true;
  });

  it("is told apart before anything is touched, once for each attempt", () => {
    const run = vi.fn();
    expect(store.edit(run)).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(paused).toBe(1);

    store.beginLive();
    store.live(run);
    store.live(run);
    expect(store.endLive()).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(paused).toBe(2);

    expect(store.undo()).toBe(false);
    expect(store.redo()).toBe(false);
    expect(shared.steps).toEqual([]);
    expect(paused).toBe(4);
    // once, for the edit: nothing else had changed anything on the screen
    expect(reasons).toEqual(["cancel"]);
  });

  it("puts back a drag that was under way when it stopped", () => {
    for (const goOn of [true, false]) {
      shared.paused = false;
      paused = 0;
      store.beginLive();
      store.live(moveTo(9));
      shared.paused = true;
      if (goOn) {
        store.live(moveTo(10));
        store.live(moveTo(11));
        expect(findNode(doc, "n1")!.x).toBe(0);
      }
      expect(store.endLive()).toBe(false);
      expect(findNode(doc, "n1")!.x).toBe(0);
      expect(paused).toBe(1);
      expect(shared.taken).toEqual([]);
    }
  });
});

describe("undo and redo in a shared project", () => {
  it("are asked of the project, and lead to no other document", () => {
    expect(store.canUndo).toBe(false);
    expect(store.undo()).toBe(false);
    shared.canUndo = shared.canRedo = true;
    expect([store.canUndo, store.canRedo]).toEqual([true, true]);
    expect([store.undo(), store.redo()]).toEqual([true, true]);
    expect(shared.steps).toEqual(["undo", "undo", "redo"]);
    expect(reasons).toEqual(["undo", "redo"]);
    expect(store.doc).toBe(doc);
  });
});

describe("a change that comes from outside", () => {
  it("may have taken away what is picked next", () => {
    store.select({ type: "node", id: "n1" });
    // what was to be picked next was refused, or has just been taken away
    store.select({ type: "node", id: "gone" });
    expect(store.selection).toBeNull();
    store.select({ type: "node", id: "n1" });
    store.toggle({ type: "node", id: "gone" });
    expect(store.selected()).toEqual([{ type: "node", id: "n1" }]);
  });

  it("redraws, and lets go of what is no longer there", () => {
    store.select({ type: "node", id: "n1" });
    store.toggle({ type: "table", id: "t1" });
    reasons.length = 0;
    shared.theirs((d) => void (d.nodes[1]!.x = 50));
    expect(store.selected()).toHaveLength(2);
    expect(reasons).toEqual(["outside"]);

    shared.theirs((d) => void d.tables.shift(), [{ type: "table", id: "t1" }]);
    expect(store.selected()).toEqual([{ type: "node", id: "n1" }]);
  });
});

describe("holding on to what an interaction began with", () => {
  /** What the next edit says it is about. */
  const since = (): number | null => {
    store.edit((d) => void createJunction(d, 1, 1));
    return shared.taken.at(-1)!.since;
  };
  const others = (): void => shared.theirs((d) => void (d.nodes[1]!.x += 1));

  it("is about now when nothing is held", () => {
    others();
    expect(since()).toBeNull();
  });

  it("counts from the first of several, until the last is let go of", () => {
    const from = shared.seq;
    const first = store.hold();
    others();
    const second = store.hold();
    first();
    vi.runAllTimers();
    expect(since()).toBe(from);
    // letting go twice ends no other
    first();
    vi.runAllTimers();
    expect(since()).toBe(from);
    second();
    vi.runAllTimers();
    expect(since()).toBeNull();
  });

  it("is about a drawing that is no more once that was put back to an earlier one", () => {
    const menu = store.hold();
    store.outdateHolds();
    expect(since()).toBe(-1);
    menu();
    vi.runAllTimers();
    // nothing was held, and what comes next is about the drawing as it is
    store.outdateHolds();
    expect(since()).toBeNull();
  });

  it("goes on for what is awaited in the same task, and for what is opened in it", async () => {
    const from = shared.seq;
    const menu = store.hold();
    others();
    menu();
    await Promise.resolve();
    await Promise.resolve();
    expect(since()).toBe(from);
    const dialog = store.hold();
    vi.runAllTimers();
    others();
    dialog();
    await Promise.resolve();
    expect(since()).toBe(from);
    vi.runAllTimers();
    expect(since()).toBeNull();
  });

  it("starts again when what was held is over, unless something is still open", () => {
    const from = shared.seq;
    const outer = store.hold();
    others();
    store.hold()();
    store.forgetHold();
    expect(since()).toBe(from);
    outer();
    store.forgetHold();
    expect(since()).toBeNull();
    others();
    const now = shared.seq;
    store.hold();
    expect(since()).toBe(now);
  });

  it("does not outlive the project it was in", () => {
    const old = store.hold();
    const next = new FakeShared(store, cloneDoc(doc));
    next.seq = 40;
    const release = store.hold();
    old();
    vi.runAllTimers();
    store.edit((d) => void createJunction(d, 1, 1));
    expect(next.taken[0]!.since).toBe(40);
    release();
  });

  it("is taken by a drag or by typing that nothing else holds for", () => {
    store.beginLive();
    store.live(moveTo(3));
    shared.theirs((d) => void (d.meta.title = "theirs"));
    store.live(moveTo(4));
    store.endLive();
    expect(shared.taken[0]!.since).toBe(1);
    vi.runAllTimers();
    store.beginLive();
    store.cancelLive();
    vi.runAllTimers();
    store.edit(moveTo(5));
    expect(shared.taken[1]!.since).toBeNull();
  });

  it("is nothing at all to somebody working alone", () => {
    const alone = new Store();
    const timer = vi.spyOn(globalThis, "setTimeout");
    const release = alone.hold();
    release();
    expect(alone.hold()).toBe(release);
    expect(timer).not.toHaveBeenCalled();
  });
});
