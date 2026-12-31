import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { findNode } from "@/core/doc";
import { moduleShape } from "@/core/modules";
import { buildSchematic, portOffset } from "@/core/schematic";
import type { Store } from "@/core/store";
import type { HarnessDoc, Module, ModuleSocket, Table } from "@/core/types";
import { t } from "@/i18n";
import type { SchematicRenderer } from "@/render/schematic";
import { attachInteraction } from "@/ui/interaction";
import { attachPinDrag, tablePin } from "@/ui/pindrag";
import { attachSchematicInteraction } from "@/ui/schematic";
import { setViewMode } from "@/ui/viewmode";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, openApp, pick } from "./liveapp";
import { LiveElement, openPage, page } from "./livedom";
import { at, goes, star } from "./nethelpers";

/** What is in hand while somebody else changes the drawing goes to what was marked, or nowhere. */

const MOVED = t("toast.drawingMoved");
type Said = ReturnType<typeof vi.fn<(message: string, kind?: string) => void>>;
let store: Store;
let app: AppContext;
let shared: FakeShared;
let show: Said;
let error: Said;

const open = (doc: HarnessDoc): void => {
  ({ store, app, shared, show, error } = openApp(doc, true));
};
beforeEach(() => openPage());
afterEach(() => {
  closeApp();
  vi.unstubAllGlobals();
});

const tableOf = (doc: HarnessDoc, name: string): Table => doc.tables.find((it) => it.title === name)!;
/** A pin with nothing on it is added above the others, so that each of them is a row further down. */
const above =
  (name: string) =>
  (doc: HarnessDoc): void => {
    const { head, rows } = tableOf(doc, name);
    rows.unshift(head!.map((_, i) => (i ? "" : "9")));
  };
/** Writes where a pin goes, `B.2` or nothing. */
const send = (doc: HarnessDoc, name: string, row: number, to: string): void => {
  const { head, rows } = tableOf(doc, name);
  const [box = "", pin = ""] = to.split(".");
  rows[row]![head!.indexOf("To")] = box;
  rows[row]![head!.indexOf("PIN")] = pin;
};

const pointer = (x: number, y: number, more: object = {}): Record<string, unknown> => ({
  pointerId: 1,
  isPrimary: true,
  button: 0,
  buttons: 1,
  clientX: x,
  clientY: y,
  timeStamp: 1000,
  ...more,
});

describe("a wire dragged from pin to pin of a connector", () => {
  const ROW = 20;
  let view: LiveElement;
  let moved: ReturnType<typeof vi.fn<(table: string, pin: string) => void>>;

  /** The rows of the table one under the other, all new each time, as both views draw them. */
  const draw = (): void => {
    const rows = (store.doc.tables[0]?.rows ?? []).map((cells, i) => {
      const row = new LiveElement("tr");
      Object.assign(row.dataset, { ent: "table", id: "tA", row: String(i) });
      row.textContent = cells[0]!;
      row.box = { ...row.box, top: i * ROW, bottom: (i + 1) * ROW, y: i * ROW, height: ROW };
      return row;
    });
    view.replaceChildren(...rows);
  };
  const row = (i: number): LiveElement => view.children[i] as LiveElement;
  const middle = (i: number): number => i * ROW + ROW / 2;

  beforeEach(() => {
    open(star({ A: [{ cav: "1", net: "P" }, { cav: "2" }, { cav: "3", net: "R" }, { cav: "4" }] }));
    view = new LiveElement("table");
    page.body.append(view);
    draw();
    store.on("doc", draw);
    Object.assign(page.document, {
      elementFromPoint: (_x: number, y: number) => view.children[Math.floor(y / ROW)] ?? null,
    });
    moved = vi.fn();
    attachPinDrag(app, view as unknown as HTMLElement, { spotOf: (el) => tablePin(app, el), onMoved: moved });
  });

  const press = (i: number): void => void row(i).fire("pointerdown", pointer(0, middle(i)));
  const over = (i: number): void => void page.window.fire("pointermove", pointer(0, middle(i)));
  const drop = (i: number): void => void page.window.fire("pointerup", pointer(0, middle(i)));
  const nets = (): Record<string, string> =>
    Object.fromEntries(store.doc.tables[0]!.rows.map((cells) => [cells[0]!, cells[1]!]));
  const marker = (): LiveElement | undefined => all(".pindrag__marker")[0];

  it("goes to the pin that was marked, and not to the one that came under the pointer", () => {
    press(0);
    over(1);
    page.frame();
    shared.theirs(above("A"));
    drop(1);
    expect(nets()).toEqual({ 9: "", 1: "", 2: "P", 3: "R", 4: "" });
    expect(moved).toHaveBeenCalledWith("tA", "2");
    expect(error).not.toHaveBeenCalled();
  });

  it("keeps the mark on that pin where it is drawn by now, until the pointer moves", () => {
    press(0);
    over(1);
    page.frame();
    expect(marker()!.style["top"]).toBe(`${ROW}px`);
    shared.theirs(above("A"));
    page.frame();
    page.frame();
    expect(marker()!.style["top"]).toBe(`${2 * ROW}px`);
    over(3);
    page.frame();
    expect(marker()!.style["top"]).toBe(`${3 * ROW}px`);
    drop(3);
    expect(nets()).toMatchObject({ 1: "", 2: "R", 3: "P" });
  });

  it("goes to the last pin that was marked when it is let go of before another one is", () => {
    press(0);
    over(1);
    page.frame();
    shared.theirs(above("A"));
    over(3);
    drop(3);
    expect(nets()).toMatchObject({ 2: "P", 3: "R" });
  });

  it("goes to the pin it is let go of over once the change has been seen, and in the next drag", () => {
    press(0);
    over(1);
    shared.theirs(above("A"));
    over(2);
    page.frame();
    over(3);
    drop(3);
    expect(nets()).toMatchObject({ 1: "", 2: "R", 3: "P" });
    press(3);
    over(4);
    shared.theirs(() => undefined);
    page.window.fire("keydown", { key: "Escape" });
    press(3);
    over(2);
    over(4);
    drop(4);
    expect(nets()).toMatchObject({ 3: "", 4: "P" });
  });

  it("goes nowhere when no pin was marked", () => {
    press(0);
    over(8);
    page.frame();
    shared.theirs(above("A"));
    drop(1);
    expect(nets()).toEqual({ 9: "", 1: "P", 2: "", 3: "R", 4: "" });
    expect(error).not.toHaveBeenCalled();
  });

  it("is not shown where the pin it goes to cannot be seen", () => {
    press(0);
    over(1);
    page.frame();
    store.on("doc", () => view.replaceChildren());
    shared.theirs(() => undefined);
    page.frame();
    expect(marker()!.hidden).toBe(true);
    drop(1);
    expect(nets()).toMatchObject({ 1: "", 2: "P" });
  });

  it.each([
    ["the pin it was over", (doc: HarnessDoc) => void doc.tables[0]!.rows.splice(1, 1)],
    ["the number of the pin it was over", (doc: HarnessDoc) => void (doc.tables[0]!.rows[1]![0] = "7")],
    ["what was picked up", (doc: HarnessDoc) => void (doc.tables[0]!.rows[0]![1] = "Q")],
    ["the whole connector", (doc: HarnessDoc) => void doc.tables.splice(0, 1)],
  ])("writes nothing and says so when somebody takes away %s", (_name, change) => {
    press(0);
    over(1);
    page.frame();
    shared.theirs(change);
    const before = JSON.stringify(store.doc);
    expect(marker()).toBeUndefined();
    expect(error.mock.calls).toEqual([[MOVED]]);
    drop(1);
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(show).not.toHaveBeenCalled();
  });

  it("says nothing about a press that had not become a drag", () => {
    press(0);
    shared.theirs((doc) => void (doc.tables[0]!.rows[0]![1] = "Q"));
    over(1);
    drop(1);
    expect(nets()).toMatchObject({ 1: "Q", 2: "" });
    expect(error).not.toHaveBeenCalled();
  });

  it("does not say that it was moved when the edit was refused", () => {
    press(0);
    over(1);
    shared.refusing = true;
    drop(1);
    expect(nets()).toMatchObject({ 1: "P", 2: "" });
    expect(show).not.toHaveBeenCalled();
    expect(moved).not.toHaveBeenCalled();
  });

  it("counts from when it was picked up", () => {
    const from = shared.seq;
    press(0);
    over(1);
    page.frame();
    shared.theirs(above("A"));
    drop(1);
    expect(shared.taken.at(-1)).toMatchObject({ reason: "move-pin", since: from });
  });
});

describe("a wire dragged in the schematic", () => {
  let svg: LiveElement;
  let notify: Said;
  let view: SchematicRenderer;
  let off: () => void;

  beforeEach(() => {
    open(
      star({
        A: [{ cav: "1", to: "B", pin: "1" }, { cav: "2" }],
        B: [{ cav: "1", to: "A", pin: "1" }, { cav: "2" }, { cav: "3" }],
        C: [{ cav: "1" }, { cav: "2" }],
      }),
    );
    // each stays where it is, whatever comes to be in it
    store.doc.schematic = { A: { x: 0, y: 0 }, B: { x: 400, y: 0 }, C: { x: 800, y: 0 } };
    svg = new LiveElement("svg");
    svg.box = { ...svg.box, width: 1000 };
    page.body.append(svg);
    notify = vi.fn();
    view = {
      model: () => buildSchematic(store.doc),
      screenToWorld: (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX, y: ev.clientY }),
      requestRedraw: vi.fn(),
      setPan: vi.fn(),
      ghost: null,
      focusedWire: null,
      net: "",
      view: { x: 0, y: 0, k: 1 },
    } as unknown as SchematicRenderer;
    off = attachSchematicInteraction({
      store,
      schematic: view,
      svg: svg as unknown as SVGSVGElement,
      onFocusChange: () => undefined,
      notify,
    });
  });
  afterEach(() => off());

  const spot = (box: string, pin: number): [number, number] => {
    const on = view.model().byName.get(box)!;
    return [on.x + on.w / 2, on.y + portOffset(on, pin)];
  };
  const handle = (attrs: Record<string, string>): LiveElement => {
    const el = new LiveElement("g");
    el.attrs = attrs;
    svg.append(el);
    return el;
  };
  /** picks up the end that a wire has at B.1 */
  const pickUp = (): void => {
    const wire = view.model().wires[0]!;
    const end = wire.fromLabel === "B.1" ? "0" : "1";
    handle({ "data-sch": "end", "data-wire": wire.id, "data-end": end }).fire(
      "pointerdown",
      pointer(-900, -900),
    );
  };
  /** starts a wire from the free pin A.2 */
  const begin = (): void =>
    void handle({ "data-sch": "port", "data-id": "A", "data-pin": "1" }).fire(
      "pointerdown",
      pointer(-900, -900),
    );
  const over = (...to: [number, number]): void => void svg.fire("pointermove", pointer(...to));
  const drop = (...to: [number, number]): void => void svg.fire("pointerup", pointer(...to));

  it("goes to the cavity that was marked, and not to the one that came under the pointer", () => {
    pickUp();
    const to = spot("B", 1);
    over(...to);
    shared.theirs(above("B"));
    expect(view.ghost!.hot).toEqual({ box: "B", pin: 2, ok: true });
    page.frame();
    drop(...to);
    expect(goes(store.doc, "A")).toEqual(["B.2", ""]);
    expect(at(store.doc, "B", 2, "Cavity")).toBe("2");
    expect(goes(store.doc, "B")).toEqual(["", "", "A.1", ""]);
  });

  it("goes to another cavity once that one has been marked on the new drawing", () => {
    pickUp();
    over(...spot("B", 1));
    shared.theirs(above("B"));
    over(...spot("B", 3));
    expect(view.ghost!.hot).toMatchObject({ pin: 2 });
    page.frame();
    over(...spot("B", 3));
    expect(view.ghost!.hot).toMatchObject({ pin: 3 });
    // from here on it is as it always was: it goes to what it is let go of over
    drop(...spot("C", 0));
    expect(goes(store.doc, "A")).toEqual(["C.1", ""]);
  });

  it("goes nowhere when no cavity was marked", () => {
    pickUp();
    over(-500, -500);
    shared.theirs(above("B"));
    page.frame();
    drop(...spot("B", 1));
    expect(goes(store.doc, "A")).toEqual(["B.1", ""]);
    expect(notify).not.toHaveBeenCalled();
  });

  it("asks again whether the cavity would take it", () => {
    pickUp();
    over(...spot("B", 1));
    expect(view.ghost!.hot!.ok).toBe(true);
    shared.theirs((doc) => {
      send(doc, "B", 1, "C.1");
      send(doc, "C", 0, "B.2");
    });
    expect(view.ghost!.hot!.ok).toBe(false);
  });

  it("is drawn from where its other end is by now", () => {
    begin();
    over(...spot("B", 1));
    const from = view.ghost!.from;
    shared.theirs(above("A"));
    const box = view.model().byName.get("A")!;
    expect(view.ghost!.from).not.toEqual(from);
    expect(view.ghost!.from.y).toBe(box.y + portOffset(box, 2));
    page.frame();
    over(...spot("B", 1));
    expect(view.ghost!.from.y).toBe(box.y + portOffset(box, 2));
    drop(...spot("B", 1));
    expect(goes(store.doc, "A")).toEqual(["", "B.1", "B.2"]);
  });

  it("is drawn from where the end that stays is by now", () => {
    pickUp();
    over(...spot("B", 1));
    const { y } = view.ghost!.from;
    shared.theirs(above("A"));
    expect(view.ghost!.from.y).toBeGreaterThan(y);
  });

  it("says nothing about a press that had not become a drag", () => {
    pickUp();
    shared.theirs((doc) => ["A", "B"].forEach((name) => send(doc, name, 0, "")));
    drop(-900, -900);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, (doc: HarnessDoc) => void]>([
    ["the cavity it was over", pickUp, (doc) => void doc.tables[1]!.rows.splice(1, 1)],
    ["the wire", pickUp, (doc) => ["A", "B"].forEach((name) => send(doc, name, 0, ""))],
    ["the cavity it starts from", begin, (doc) => void doc.tables[0]!.rows.splice(1, 1)],
  ])("writes nothing and says so when somebody takes away %s", (_name, take, change) => {
    take();
    const to = spot("B", 1);
    over(...to);
    shared.theirs(change);
    const before = JSON.stringify(store.doc);
    expect(notify.mock.calls).toEqual([[MOVED, "error"]]);
    expect(view.ghost).toBeNull();
    page.frame();
    drop(...to);
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(shared.taken).toEqual([]);
  });

  it("says nothing of what came of an edit that was refused", () => {
    pickUp();
    over(...spot("B", 1));
    shared.refusing = true;
    drop(...spot("B", 1));
    expect(goes(store.doc, "A")).toEqual(["B.1", ""]);
    expect(notify).not.toHaveBeenCalled();
    view.focusedWire = view.model().wires[0]!.id;
    page.window.fire("keydown", { key: "Delete" });
    expect(goes(store.doc, "A")).toEqual(["B.1", ""]);
    expect(notify).not.toHaveBeenCalled();
    expect(view.focusedWire).not.toBeNull();
  });

  it("says nothing of a colour that could not be written", () => {
    const wire = handle({ "data-sch": "wire", "data-id": view.model().wires[0]!.id });
    wire.fire("contextmenu", pointer(0, 0));
    pick(t("menu.wireColor"));
    shared.paused = true;
    all(".picker__cell")[1]!.fire("click");
    expect(notify).not.toHaveBeenCalled();
  });

  it("is not picked up from a drawing that is not on the screen yet", () => {
    shared.theirs(above("B"));
    begin();
    const menu = handle({ "data-sch": "wire", "data-id": view.model().wires[0]!.id });
    menu.fire("contextmenu", pointer(0, 0));
    expect(all(".menu")).toEqual([]);
    page.frame();
    over(...spot("B", 2));
    expect(view.ghost).toBeNull();
    begin();
    over(...spot("B", 2));
    expect(view.ghost).not.toBeNull();
    drop(-900, -900);
    menu.fire("contextmenu", pointer(0, 0));
    expect(all(".menu")).toHaveLength(1);
  });

  it("lets go of a box that is not there any more", () => {
    const box = handle({ "data-sch": "box", "data-id": "C" });
    const [x, y] = spot("C", 0);
    box.fire("pointerdown", pointer(x, y));
    over(x + 50, y);
    expect(store.isLive).toBe(true);
    shared.theirs((doc) => {
      doc.tables.splice(2, 1);
      doc.nodes = doc.nodes.filter((n) => n.name !== "C");
    });
    expect(store.isLive).toBe(false);
    expect(notify.mock.calls).toEqual([[MOVED, "error"]]);
  });
});

describe("a drag on the sheet", () => {
  let svg: LiveElement;
  let notify: Said;
  let off: () => void;

  beforeEach(() => {
    const doc = star({ A: [{ cav: "1" }], B: [{ cav: "1" }] });
    doc.segments[0]!.points = [
      { x: 200, y: 50 },
      { x: 100, y: 50 },
    ];
    open(doc);
    svg = new LiveElement("svg");
    page.body.append(svg);
    notify = vi.fn();
    off = attachInteraction({
      store,
      renderer: app.renderer,
      svg: svg as unknown as SVGSVGElement,
      hint: new LiveElement("p") as unknown as HTMLElement,
      t,
      onContextMenu: () => undefined,
      notify,
    });
  });
  afterEach(() => off());

  const press = (attrs: Record<string, string>, x = 0, y = 0): void => {
    const el = new LiveElement("g");
    el.attrs = attrs;
    svg.append(el);
    el.fire("pointerdown", pointer(x, y));
  };
  const over = (x: number, y: number): void => void svg.fire("pointermove", pointer(x, y));
  const drop = (x: number, y: number): void => void svg.fire("pointerup", pointer(x, y));

  it("finds the sheet drawn as it is by now, at once", () => {
    const draw = vi.mocked(app.renderer.redrawNow);
    store.edit((doc) => void (doc.meta.title = "mine"));
    expect(draw).not.toHaveBeenCalled();
    shared.theirs(() => undefined);
    expect(draw).toHaveBeenCalledTimes(1);
    setViewMode("tables");
    shared.theirs(() => undefined);
    setViewMode("board");
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Record<string, string>, (doc: HarnessDoc) => void]>([
    ["a connector", { "data-ent": "node", "data-id": "nA" }, (doc) => void doc.nodes.splice(1, 1)],
    ["a table", { "data-ent": "table", "data-id": "tA" }, (doc) => void doc.tables.splice(0, 1)],
    [
      "a branch with a bend",
      { "data-ent": "bend", "data-id": "sA", "data-bend": "1" },
      (doc) => void doc.segments.splice(0, 1),
    ],
  ])("lets go of %s that is not there any more", (_name, attrs, change) => {
    press(attrs);
    over(40, 0);
    expect(store.isLive).toBe(true);
    shared.theirs(change);
    const before = JSON.stringify(store.doc);
    expect(store.isLive).toBe(false);
    expect(notify.mock.calls).toEqual([[MOVED]]);
    over(80, 0);
    drop(80, 0);
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("does not take hold of another bend than the one that was pressed", () => {
    press({ "data-ent": "bend", "data-id": "sA", "data-bend": "0" });
    shared.theirs((doc) => void doc.segments[0]!.points!.shift());
    over(40, 40);
    drop(40, 40);
    expect(store.doc.segments[0]!.points).toEqual([{ x: 100, y: 50 }]);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each([
    ["a connector", { "data-ent": "node", "data-id": "nA" }],
    ["a table", { "data-ent": "table", "data-id": "tA" }],
    ["a module", { "data-ent": "module", "data-id": "M" }],
    ["a protection", { "data-ent": "inline", "data-id": "i" }],
    ["a bend", { "data-ent": "bend", "data-id": "sA", "data-bend": "0" }],
  ])("goes on with %s when somebody changes something else", (_name, attrs) => {
    store.edit((doc) => {
      doc.modules = [
        {
          id: "M",
          x: 600,
          y: 600,
          name: "ECU",
          partNumber: "",
          revision: "",
          maker: "",
          notes: "",
          sockets: [],
        },
      ];
      doc.inlines.push({ id: "i", seg: "sA", t: 0.2, text: "", color: "" });
    });
    const theirs = (): void => shared.theirs((doc) => void (doc.meta.title += "theirs"));
    press(attrs);
    theirs();
    over(40, 40);
    expect(store.isLive).toBe(true);
    theirs();
    expect(store.isLive).toBe(true);
    over(80, 80);
    drop(80, 80);
    expect(shared.taken.at(-1)!.reason).toBe("moved");
    expect(notify).not.toHaveBeenCalled();
  });

  describe("of a connector to a module", () => {
    beforeEach(() => {
      store.edit((doc) => {
        const socket = (id: string): ModuleSocket => ({
          id,
          name: id,
          type: "",
          pins: [{ pin: "1", net: "" }],
        });
        doc.modules = [
          {
            id: "M",
            x: 600,
            y: 600,
            name: "ECU",
            partNumber: "",
            revision: "",
            maker: "",
            notes: "",
            sockets: [socket("one"), socket("two")],
          },
        ];
      });
      const node = findNode(store.doc, "nA")!;
      press({ "data-ent": "node", "data-id": "nA" }, node.x, node.y);
    });
    const module = (): Module => store.doc.modules![0]!;
    const inFrontOf = (i: number): [number, number] => {
      const { x, y } = moduleShape(store.doc, module()).sockets[i]!.spot;
      return [x, y];
    };
    const plugged = (): string[] => module().sockets.map((s) => s.node ?? "");

    it("goes into the socket that was marked", () => {
      over(...inFrontOf(1));
      drop(...inFrontOf(1));
      expect(plugged()).toEqual(["", "nA"]);
      expect(notify.mock.calls).toEqual([[t("toast.plugged", { name: "A", module: "ECU" })]]);
    });

    it("does not go into another one that has come to be there", () => {
      over(...inFrontOf(1));
      shared.theirs(() => void module().sockets.reverse());
      drop(...inFrontOf(1));
      expect(plugged()).toEqual(["", ""]);
    });

    it("says nothing when it was refused", () => {
      over(...inFrontOf(1));
      shared.refusing = true;
      drop(...inFrontOf(1));
      expect(plugged()).toEqual(["", ""]);
      expect(notify).not.toHaveBeenCalled();
    });
  });

  it("does not draw a branch on from a node that is not there any more", () => {
    store.setTool("branch");
    press({}, 500, 500);
    const made = store.selection!.id;
    shared.theirs((doc) => void (doc.nodes = doc.nodes.filter((n) => n.id !== made)));
    expect(notify.mock.calls).toEqual([[MOVED]]);
    const branches = store.doc.segments.length;
    svg.fire("pointerup", pointer(500, 500));
    press({}, 700, 500);
    expect(store.doc.segments).toHaveLength(branches);
  });

  it("does not draw a branch on from a node that was refused", () => {
    const click = (x: number): void => {
      press({}, x, 500);
      svg.fire("pointerup", pointer(x, 500));
    };
    const branches = store.doc.segments.length;
    const nodes = store.doc.nodes.length;
    store.setTool("branch");
    shared.refusing = true;
    click(500);
    expect(store.selection).toBeNull();
    shared.refusing = false;
    click(700);
    expect(store.doc.segments).toHaveLength(branches);
    expect(store.doc.nodes).toHaveLength(nodes + 1);
    shared.refusing = true;
    click(900);
    shared.refusing = false;
    // the one that was made is joined to nothing, and goes when the tool is put away
    store.setTool("select");
    expect(store.doc.nodes).toHaveLength(nodes);
  });
});

describe("a wire dragged from pin to pin by somebody alone", () => {
  let y = 0;
  const pins = ["1", "2", "3"];
  let rows: LiveElement[];
  beforeEach(() => {
    ({ store, app, show, error } = openApp(
      star({ A: [{ cav: "1", net: "P" }, { cav: "2" }, { cav: "3" }] }),
    ));
    const host = new LiveElement("g");
    rows = pins.map((pin) => {
      const row = new LiveElement("g");
      row.dataset["pin"] = pin;
      host.append(row);
      return row;
    });
    page.body.append(host);
    Object.assign(page.document, { elementFromPoint: () => rows[y] });
    attachPinDrag(app, host as unknown as HTMLElement, {
      spotOf: (el) => ({ table: "tA", pin: (el as unknown as LiveElement).dataset["pin"]!, shownBy: [el] }),
    });
    rows[0]!.fire("pointerdown", pointer(0, 0));
    y = 1;
    page.window.fire("pointermove", pointer(0, 10));
  });

  it("goes to the pin it is let go of over", () => {
    store.edit((doc) => void (doc.meta.title = "mine"));
    y = 2;
    page.window.fire("pointerup", pointer(0, 20));
    expect(at(store.doc, "A", 2, "Net")).toBe("P");
  });

  it("is let go of without a word when an edit takes away what was picked up", () => {
    store.edit((doc) => void (doc.tables[0]!.rows[0]![1] = "Q"));
    expect(all(".pindrag__marker")).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  it("goes on when an edit takes away the pin it is over", () => {
    store.edit((doc) => void doc.tables[0]!.rows.splice(1, 1));
    expect(all(".pindrag__marker")).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  });
});
