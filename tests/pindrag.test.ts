import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { Store } from "@/core/store";
import { attachPinDrag } from "@/ui/pindrag";
import { FakeElement } from "./fakedom";
import { at, star } from "./nethelpers";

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
function dragging(first: string, second: string) {
  const store = new Store();
  store.load(star({ A: [{ cav: "1", net: first }, { cav: "2", net: second }, { cav: "3" }] }));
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
  const start = (): void => {
    over = two;
    host.listeners.get("pointerdown")!({ ...pointer, target: one, clientX: 0 });
    move(20);
  };
  const drop = (): void => win.listeners.get("pointerup")!({ ...pointer, clientX: 20 });
  const label = (): FakeElement | undefined =>
    body.children.find((c) => c.classes().includes("pindrag__label"));
  return { store, type, start, drop, label, toast: app.toast.show };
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
