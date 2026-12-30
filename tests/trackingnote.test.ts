import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { collapseTable } from "@/core/collapse";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import type { HarnessDoc, HNode, Table } from "@/core/types";
import { setLocale, t } from "@/i18n";
import { Renderer } from "@/render/renderer";
import { withoutScreenMarks } from "@/render/screenonly";
import { cellAt, cellRect, tableSize } from "@/render/tables";
import { tagBox } from "@/render/tabletag";
import type { TagPlace } from "@/render/tabletag";
import { nodeItems } from "@/ui/menus/connector";
import { overlaps } from "@/core/overlap";
import { FakeElement, fakeDocument } from "./fakedom";
import { star } from "./nethelpers";

beforeEach(() => {
  vi.stubGlobal("document", { ...fakeDocument, documentElement: {} });
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  setLocale("it");
  vi.unstubAllGlobals();
});

const drawing = (): HarnessDoc =>
  star({ A: [{ cav: "1", to: "B", pin: "1" }], B: [{ cav: "1", to: "A", pin: "1" }] });

const markup = (node: FakeElement): string => node.textContent + node.children.map(markup).join("");

const sheet = (doc: HarnessDoc) => {
  const store = new Store();
  store.load(doc);
  const world = new FakeElement("g");
  Object.defineProperty(world, "innerHTML", { get: () => markup(world) });
  const svg = Object.assign(new FakeElement("svg"), {
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600 }),
  });
  const renderer = new Renderer({
    store,
    t,
    svg: svg as unknown as SVGSVGElement,
    world: world as unknown as SVGGElement,
  });
  const notes = (): string[] => {
    renderer.redrawNow();
    return world
      .all()
      .filter((n) => n.attrs["class"] === "screen-only")
      .map((n) => n.children.map((line) => line.textContent).join(" "));
  };
  return { store, renderer, notes };
};

const setTracking = (store: Store, on: boolean): void =>
  void store.edit((doc) => {
    if (on) delete doc.tables[0]!.autoLink;
    else doc.tables[0]!.autoLink = false;
  });

describe("a table with tracking off, on the sheet", () => {
  it.each(["it", "en"])("says so in words, with the entry that turns it back on: %s", (locale) => {
    setLocale(locale);
    const { store, notes } = sheet(drawing());
    expect(notes()).toEqual([]);
    setTracking(store, false);
    expect(notes()).toHaveLength(1);
    expect(notes()[0]).toContain(t("props.table.autoLinkOff"));
    expect(notes()[0]).toContain(t("table.trackingOff", { action: t("menu.autoLinkOn") }));
  });

  it("follows undo, redo, and the drawing being saved and opened again", () => {
    const { store, notes } = sheet(drawing());
    setTracking(store, false);
    store.undo();
    expect(notes()).toEqual([]);
    store.redo();
    expect(notes()).toHaveLength(1);
    const saved = JSON.stringify(store.doc);
    expect(sheet(normalizeDoc(JSON.parse(saved))).notes()).toHaveLength(1);
    setTracking(store, true);
    expect(notes()).toEqual([]);
  });

  it("goes on saying so while it is folded, and shown as its connector alone", () => {
    const { store, notes } = sheet(drawing());
    setTracking(store, false);
    store.edit((doc) => void (doc.tables[0]!.connector = { type: "dtm-4s", only: true }));
    expect(notes()).toHaveLength(1);
    store.edit((doc) => collapseTable(doc, doc.tables[0]!));
    expect(notes()).toHaveLength(1);
  });

  it.each([false, true])("is in no export, which has no room left for it either: folded %s", (folded) => {
    const { store, renderer, notes } = sheet(drawing());
    if (folded) store.edit((doc) => collapseTable(doc, doc.tables[0]!));
    const tracked = renderer.renderToString();
    setTracking(store, false);
    expect(notes()).toHaveLength(1);
    expect(renderer.renderToString()).toBe(tracked);
    expect(notes()).toHaveLength(1);
  });

  it("leaves every cell where it was, and answers to none itself", () => {
    const table = drawing().tables[0]!;
    const { meta } = normalizeDoc({});
    const boxes = (): unknown[] => table.rows[0]!.map((_, col) => cellRect(table, 0, col));
    const before = { boxes: boxes(), size: tableSize(table, meta, t) };
    table.autoLink = false;
    expect(boxes()).toEqual(before.boxes);
    expect(tableSize(table, meta, t).h).toBeGreaterThan(before.size.h);
    expect(cellAt(table, { x: table.x + 5, y: table.y + before.size.h + 5 })).toBeNull();
    expect(withoutScreenMarks(() => tableSize(table, meta, t))).toEqual(before.size);
  });

  it("can be turned back on from the connector it is folded into", () => {
    const { store } = sheet(drawing());
    setTracking(store, false);
    store.edit((doc) => collapseTable(doc, doc.tables[0]!));
    const app = {
      t,
      store,
      get doc() {
        return store.doc;
      },
    } as unknown as AppContext;
    const node = store.doc.nodes.find((n) => n.name === "A")!;
    const entry = nodeItems(app, node.id).find((i) => "label" in i && i.label === t("menu.autoLinkOn"));
    if (!entry || !("run" in entry)) throw new Error("no entry");
    entry.run();
    expect(store.doc.tables[0]!.autoLink).toBeUndefined();
  });
});

describe("the note on a folded table", () => {
  const node: HNode = { id: "n", x: 100, y: 100, kind: "connector", name: "C1", style: "plug", refs: "" };
  const table: Table = { ...drawing().tables[0]!, autoLink: false };
  const boxAt = (place: Partial<TagPlace>) =>
    tagBox(table, { node, cable: { x: 1, y: 0 }, tip: 40, ...place });

  it("keeps off the connector and its cable", () => {
    expect(boxAt({}).y).toBeGreaterThan(110);
    expect(boxAt({ cable: { x: 0, y: -1 } }).y).toBeGreaterThan(140);
    const above = boxAt({ cable: { x: 0, y: 1 } });
    expect(above.y + above.h).toBeLessThan(60);
  });

  it("does not run into that of the connector it is mated with", () => {
    const pair = (cable: { x: number; y: number }) => {
      const other = { ...node, x: node.x - cable.x * 94, y: node.y - cable.y * 94 };
      return [
        boxAt({ cable, mated: true }),
        boxAt({ node: other, cable: { x: -cable.x, y: -cable.y }, mated: true }),
      ] as const;
    };
    expect(overlaps(...pair({ x: 1, y: 0 }))).toBe(false);
    expect(overlaps(...pair({ x: 0, y: 1 }))).toBe(false);
  });
});
