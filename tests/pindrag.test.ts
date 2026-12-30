import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { attachPinDrag } from "@/ui/pindrag";
import { FakeElement } from "./fakedom";
import { at, goes, star } from "./nethelpers";
import type { PinRow } from "./nethelpers";

class Target extends FakeElement {
  offsetWidth = 100;
  offsetHeight = 50;
  listeners = new Map<string, (ev: unknown) => void>();
  override addEventListener(type?: string, fn?: (ev: unknown) => void): void {
    if (type && fn) this.listeners.set(type, fn);
  }
  contains(): boolean {
    return true;
  }
  getBoundingClientRect(): object {
    return { left: 0, top: 0, right: 10, bottom: 10 };
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
}

let body: Target;
let win: Target;
let over: Target;
let redraw: () => void;

beforeEach(() => {
  body = new Target("body");
  win = Object.assign(new Target("window"), { innerWidth: 1000, innerHeight: 800, getSelection: () => null });
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("window", win);
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => ((redraw = draw), 1));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("document", {
    body,
    documentElement: new Target("html"),
    createElement: (tag: string) => new Target(tag),
    elementFromPoint: () => over,
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A drawing with connector A, and the wire on its pin 1 held over its pin 2. */
function dragging(first: string | PinRow, second: string, others: Record<string, PinRow[]> = {}) {
  const store = new Store();
  const picked = typeof first === "string" ? { cav: "1", net: first } : first;
  store.load(star({ A: [picked, { cav: "2", net: second }, { cav: "3" }], ...others }));
  const type = (net: string): void => void store.edit((doc) => (doc.tables[0]!.rows[0]![1] = net));
  const [one, two] = [new Target("1"), new Target("2")];
  const host = new Target("host");
  const app = {
    store,
    get doc() {
      return store.doc;
    },
    t: (key: string, params: Record<string, string> = {}) => [key, ...Object.values(params)].join(" "),
    toast: { show: vi.fn() },
  };
  attachPinDrag(app as unknown as AppContext, host as unknown as HTMLElement, {
    spotOf: (el) => ({ table: "tA", pin: (el as unknown as Target).tag, shownBy: [el] }),
  });
  const pointer = { pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientY: 0 };
  const move = (x: number): void => win.listeners.get("pointermove")!({ ...pointer, clientX: x });
  const start = (to = "2"): void => {
    over = to === "2" ? two : new Target(to);
    host.listeners.get("pointerdown")!({ ...pointer, target: one, clientX: 0 });
    move(20);
  };
  const drop = (): void => win.listeners.get("pointerup")!({ ...pointer, clientX: 20 });
  const label = (): FakeElement | undefined =>
    body.children.find((c) => c.classes().includes("pindrag__label"));
  const status = (): FakeElement | undefined => body.children.find((c) => c.attrs["role"] === "status");
  return { store, type, start, drop, label, status, toast: app.toast.show };
}

it("lets go when an undo takes away what was picked up", () => {
  const { store, type, start, drop, label, toast } = dragging("Q", "");
  type("P");
  start();
  expect(label()).toBeDefined();
  store.undo();
  expect(label()).toBeUndefined();
  drop();
  expect(at(store.doc, "A", 0, "Net")).toBe("Q");
  expect(store.canRedo).toBe(true);
  expect(toast).not.toHaveBeenCalled();
});

it("lets go when the pin that was picked up is emptied", () => {
  const { type, start, label } = dragging("P", "");
  start();
  type("");
  expect(label()).toBeUndefined();
});

it("lets go when an undo puts another wire of the same net on the pin", () => {
  const { store, start, drop, label } = dragging({ cav: "1", net: "GND", to: "C", pin: "1" }, "", {
    C: [
      { cav: "1", net: "GND", to: "A", pin: "1" },
      { cav: "2", net: "GND" },
    ],
  });
  store.edit((doc) => {
    doc.tables[0]!.rows[0]![5] = "2";
    doc.tables[1]!.rows = [
      ["1", "GND", "", "", "", ""],
      ["2", "GND", "", "", "A", "1"],
    ];
  });
  expect(goes(store.doc, "A")[0]).toBe("C.2");
  start();
  store.undo();
  expect(label()).toBeUndefined();
  drop();
  expect(goes(store.doc, "A")[0]).toBe("C.1");
  expect(store.canRedo).toBe(true);
});

it.each([
  ["a wire", (doc: HarnessDoc) => doc.tables[1]!.rows[0]!.splice(4, 2, "A", "1")],
  [
    "a shield",
    (doc: HarnessDoc) =>
      (doc.cables = [
        { name: "W1", cores: 0, twisted: false, shielded: true, grounds: [{ end: "A", to: "A.1" }] },
      ]),
  ],
])("lets go when %s comes to the pin from elsewhere", (_, change) => {
  const { store, start, label } = dragging("P", "", { C: [{ cav: "1" }] });
  // the row on the pin stays as it is, as in a table that is not linked
  store.doc.tables.forEach((table) => (table.autoLink = false));
  start();
  store.edit((doc) => void change(doc));
  expect(label()).toBeUndefined();
});

it("tells a screen reader how many pins move instead of naming each", () => {
  const others = Array.from({ length: 40 }, (_, i) => ({ cav: String(i + 4), net: `N${i}` }));
  const few = dragging("P", "Q");
  few.start();
  expect(few.label()!.attrs["aria-hidden"]).toBe("true");
  expect(few.status()!.textContent).toBe("pindrag.move P 1 2. pindrag.others: Q 2 → 1");
  few.drop();
  expect(few.status()).toBeUndefined();
  const many = dragging("P", "Q");
  many.store.edit((doc) => {
    doc.tables[0]!.rows[2]![1] = "R";
    doc.tables[0]!.rows.push(...others.map(({ cav, net }) => [cav, net, "", "", "", ""]));
  });
  many.start("43");
  expect(many.status()!.textContent).toBe("pindrag.move P 1 43. pindrag.others: pindrag.pins 42");
});

it("goes on after an edit somewhere else, and shows what the move is now", () => {
  const { store, start, drop, label } = dragging("P", "");
  start();
  store.edit((doc) => (doc.tables[0]!.rows[1]![1] = "R"));
  redraw();
  expect(label()!.textContent).toContain("R2 → 1");
  drop();
  expect([0, 1].map((i) => at(store.doc, "A", i, "Net"))).toEqual(["R", "P"]);
});

it("does not work the preview out again for the view, the selection or the tool", () => {
  const { store, start, label } = dragging("P", "Q");
  start();
  const title = label()!.children[0];
  expect(title).toBeDefined();
  store.setView({ x: 5, y: 5, k: 2 });
  store.select({ type: "table", id: "tA" });
  store.setTool("branch");
  win.listeners.get("pointermove")!({ pointerId: 1, buttons: 1, clientX: 21, clientY: 0 });
  redraw();
  expect(label()!.children[0]).toBe(title);
});
