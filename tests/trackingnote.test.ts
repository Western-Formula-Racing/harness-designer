import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { collapseTable } from "@/core/collapse";
import { addSocket, moduleShape, newModule, plugIn } from "@/core/modules";
import { normalizeDoc } from "@/core/normalize";
import { overlaps } from "@/core/overlap";
import { Store } from "@/core/store";
import type { HarnessDoc, HNode, Rect, Table } from "@/core/types";
import { setLocale, t } from "@/i18n";
import { Renderer } from "@/render/renderer";
import { screenMarksLeftOut, withoutScreenMarks } from "@/render/screenonly";
import { cellAt, cellRect, tableSize } from "@/render/tables";
import { tagBox } from "@/render/tabletag";
import type { TagPlace } from "@/render/tabletag";
import { printDrawing } from "@/io/exporters";
import { nodeItems } from "@/ui/menus/connector";
import { collapse, expand } from "@/ui/collapse";
import { toggleFace, togglePictureOnly } from "@/ui/connectortype";
import { addConnector, addMate, insertTable } from "@/ui/insert";
import { growTable, separateOverlaps, settleSheetDrop } from "@/ui/separate";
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
      .filter((n) => n.tag === "g" && n.attrs["class"] === "screen-only")
      .map((n) => n.children.map((line) => line.textContent).join(" "));
  };
  return { store, renderer, world, notes };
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
    expect(tableSize(table, meta, t)).toEqual(before.size);
    expect(tableSize(table, meta, t, true).h).toBeGreaterThan(before.size.h);
    expect(cellAt(table, { x: table.x + 5, y: table.y + before.size.h + 5 })).toBeNull();
    expect(withoutScreenMarks(() => tableSize(table, meta, t, true))).toEqual(before.size);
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
    tagBox(table, { node, cable: { x: 1, y: 0 }, tip: 40, ...place }, true);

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

/** The room a note is drawn in, from where its group is put and how it is turned. */
const roomOfNote = (note: FakeElement): Rect => {
  const { transform } = note.attrs;
  const [, x, y] = /translate\(([-\d.]+),([-\d.]+)\)/.exec(transform!)!.map(Number);
  const { width, height } = note.children[0]!.attrs;
  const [w, h] = [Number(width), Number(height)];
  return transform!.includes("rotate") ? { x: x!, y: y! - w, w: h, h: w } : { x: x!, y: y!, w, h };
};

describe.each(["it", "en"])("folded on a module, in %s", (locale) => {
  it.each(["down", "up", "left", "right"] as const)(
    "is one line clear of the cables and of the notes beside it: %s",
    (side) => {
      setLocale(locale);
      const doc = star({ A: [{ cav: "1" }], B: [{ cav: "1" }], C: [{ cav: "1" }] });
      const module = { ...newModule("ECU"), x: 300, y: 300, sockets: [] };
      if (side !== "down") Object.assign(module, { side });
      doc.modules = [module];
      const names = ["A", "B", "C"].map((name) => ({ name, socket: addSocket(module, "", 4).id }));
      const { store, renderer, world } = sheet(doc);
      store.edit((d) => {
        for (const table of d.tables) {
          table.autoLink = false;
          collapseTable(d, table);
        }
        for (const { name, socket } of names)
          plugIn(d, d.nodes.find((n) => n.name === name)!.id, module.id, socket);
      });
      renderer.redrawNow();
      const notes = world.all().filter((n) => n.tag === "g" && n.attrs["class"] === "screen-only");
      expect(notes).toHaveLength(3);
      const rooms = notes.map(roomOfNote);
      const { sockets } = moduleShape(store.doc, store.doc.modules![0]!);
      const level = side === "up" || side === "down";
      for (const [i, room] of rooms.entries()) {
        for (const other of rooms.slice(0, i)) expect(overlaps(room, other)).toBe(false);
        for (const { spot, plug } of sockets) {
          // the cable as it leaves, as wide as it can be pressed
          const cable = level
            ? { x: spot.x - 8, y: side === "down" ? spot.y : spot.y - 400, w: 16, h: 400 }
            : { x: side === "right" ? spot.x : spot.x - 400, y: spot.y - 8, w: 400, h: 16 };
          expect(overlaps(room, cable)).toBe(false);
          expect(overlaps(room, plug)).toBe(false);
        }
      }
      expect(notes[0]!.textContent).toContain(t("props.table.autoLinkOff"));
      expect(notes[0]!.textContent).toContain(t("table.trackingHere"));
      expect(notes[0]!.attrs["data-tip"]).toContain(t("table.trackingOff", { action: t("menu.autoLinkOn") }));
      // a press on it is one on the connector, and opens nothing
      expect(notes[0]!.attrs["data-ent"]).toBe("node");
      const tagged = world.all().filter((n) => n.attrs["data-tag"]);
      expect(tagged.flatMap((n) => n.all()).some((n) => notes.includes(n))).toBe(false);
    },
  );
});

describe("a note that something else is on", () => {
  it("is behind every table, whichever comes first in the drawing", () => {
    const { store, renderer, world } = sheet(drawing());
    store.edit((doc) => void (doc.tables[1]!.autoLink = false));
    renderer.redrawNow();
    const all = world.all();
    const note = all.findIndex((n) => n.tag === "g" && n.attrs["class"] === "screen-only");
    const cell = all.findIndex((n) => n.attrs["data-row"] !== undefined);
    expect(note).toBeGreaterThan(-1);
    expect(note).toBeLessThan(cell);
  });

  const titleMark = (title: string, widen: string) => {
    const doc = drawing();
    Object.assign(doc.tables[0]!, { title, autoLink: false });
    doc.tables[0]!.rows[0]!.push(widen);
    const { store, renderer, world } = sheet(doc);
    renderer.redrawNow();
    const marks = () => world.all().filter((n) => n.attrs["role"] === "img");
    return { store, renderer, marks };
  };

  it("leaves a word in the title, or the sign with a name where there is no room", () => {
    const wide = titleMark("A", "x".repeat(50)).marks();
    expect(wide.map((n) => n.textContent)).toEqual([`⊘ ${t("props.table.autoLinkOff")}`]);
    const narrow = titleMark("A", "").marks();
    expect(narrow.map((n) => n.textContent)).toEqual(["⊘"]);
    expect(narrow[0]!.attrs["aria-label"]).toContain(t("props.table.autoLinkOff"));
  });

  it.each([undefined, { type: "dtm-4s" }, { type: "dtm-4s", open: true }, { type: "dtm-4s", only: true }])(
    "leaves the sign on a table with no title, and moves none of its cells: %o",
    (connector) => {
      const doc = drawing();
      Object.assign(doc.tables[0]!, { title: "", ...(connector ? { connector } : {}) });
      const { store, renderer, world } = sheet(doc);
      const cells = () => {
        renderer.redrawNow();
        return world
          .all()
          .filter((n) => n.tag === "rect" && n.attrs["data-row"] !== undefined)
          .map((n) => n.attrs);
      };
      const before = cells();
      const exported = renderer.renderToString();
      setTracking(store, false);
      expect(cells()).toEqual(before);
      const marks = world.all().filter((n) => n.attrs["role"] === "img");
      expect(marks.map((n) => n.textContent)).toEqual(["⊘"]);
      expect(marks[0]!.attrs["aria-label"]).toContain(t("props.table.autoLinkOff"));
      expect(renderer.renderToString()).toBe(exported);
    },
  );

  it("leaves the sign on a folded tag, and none in an export", () => {
    const { store, renderer, marks } = titleMark("A", "");
    store.edit((doc) => collapseTable(doc, doc.tables[0]!));
    renderer.redrawNow();
    expect(marks().map((n) => n.textContent)).toEqual(["⊘"]);
    expect(renderer.renderToString()).not.toContain("⊘");
  });
});

describe("what is saved, and the note", () => {
  const places = (doc: HarnessDoc) => [...doc.nodes, ...doc.tables].map(({ id, x, y }) => ({ id, x, y }));

  /** Two folded connectors that are clear of each other but for their notes. */
  const folded = () => {
    const made = sheet(drawing());
    made.store.edit((doc) => {
      doc.segments = [];
      doc.nodes = doc.nodes.filter((n) => n.kind === "connector");
      doc.nodes.forEach((n, i) => Object.assign(n, { x: 100, y: 100 + i * 70 }));
      for (const table of doc.tables) {
        table.autoLink = false;
        collapseTable(doc, table);
      }
    });
    return made;
  };

  it("does not have Separate move connectors for their notes, nor a drop", () => {
    const { store, renderer } = folded();
    const [a, b] = store.doc.nodes.map((n) => renderer.entityBBox({ type: "node", id: n.id }, true)!);
    expect(overlaps(a!, b!)).toBe(true);
    const before = places(store.doc);
    expect(settleSheetDrop({ store, renderer }, "node", store.doc.nodes[1]!.id)).toBe("clear");
    expect(separateOverlaps({ store, renderer } as unknown as AppContext)).toBe(0);
    expect(places(store.doc)).toEqual(before);
  });

  /** An open table with another just clear of its last row, on its note. */
  const stacked = () => {
    const made = sheet(drawing());
    made.store.edit((doc) => {
      doc.segments = [];
      doc.nodes.forEach((n, i) => Object.assign(n, { x: -500 - i * 200, y: -500 }));
      const [a, b] = doc.tables;
      a!.autoLink = false;
      Object.assign(a!, { x: 0, y: 0 });
      const { h } = tableSize(a!, doc.meta, t);
      Object.assign(b!, { x: 0, y: h + 20 });
    });
    return made;
  };

  it("does not move a table that is dropped on a note, or whose neighbour grows one", () => {
    const { store, renderer } = stacked();
    const before = places(store.doc);
    for (const { id } of store.doc.tables)
      expect(settleSheetDrop({ store, renderer }, "table", id)).toBe("clear");
    store.edit((doc) => {
      delete doc.tables[0]!.autoLink;
      const moved = growTable(doc, renderer, true, doc.tables[0]!.id, () => {
        doc.tables[0]!.autoLink = false;
      });
      expect(moved).toEqual([]);
    });
    expect(places(store.doc)).toEqual(before);
  });

  it("makes room for it when Separate is asked for", () => {
    const { store, renderer } = stacked();
    expect(separateOverlaps({ store, renderer } as unknown as AppContext)).toBeGreaterThan(0);
  });

  it.each([false, true])("is measured only by those who ask for it: folded %s", (fold) => {
    const measure = (off: boolean, withNotes?: boolean) => {
      const { store, renderer } = sheet(drawing());
      store.edit((doc) => {
        if (off) doc.tables[0]!.autoLink = false;
        if (fold) for (const table of doc.tables) collapseTable(doc, table);
      });
      const { nodes, tables } = store.doc;
      return [
        renderer.contentBBox(withNotes),
        ...nodes.map(({ id }) => renderer.entityBBox({ type: "node", id }, withNotes)),
        ...tables.map(({ id }) => renderer.entityBBox({ type: "table", id }, withNotes)),
      ];
    };
    expect(measure(true)).toEqual(measure(false));
    expect(measure(true, true)).not.toEqual(measure(true));
  });

  const table = "tA";
  it.each<[string, (app: AppContext) => void]>([
    ["adding connectors", (app) => (addConnector(app), addConnector(app))],
    [
      "adding a connector beside one that waits",
      (app) => {
        app.store.edit((doc) => void (doc.segments = []));
        addConnector(app);
      },
    ],
    ["adding a mate", (app) => void addMate(app, "nA")],
    ["inserting a table", (app) => insertTable(app, { ...drawing().tables[0]!, id: "new", title: "New" })],
    ["showing the picture alone", (app) => togglePictureOnly(app, table)],
    ["opening the picture", (app) => toggleFace(app, table)],
    ["folding and opening", (app) => (collapse(app, table), expand(app, table))],
  ])("puts everything where it would go without the note: %s", (_, act) => {
    const after = (off: boolean, y: number) => {
      const { store, renderer } = sheet(drawing());
      store.edit((doc) => {
        for (const [i, tb] of doc.tables.entries()) {
          Object.assign(tb, { x: 0, y: i * 110, connector: { type: "dtm-4s" } });
          if (off) tb.autoLink = false;
        }
        Object.assign(
          doc.nodes.find((n) => n.name === "A")!,
          { x: 400, y },
        );
      });
      const app = {
        t,
        store,
        renderer,
        get doc() {
          return store.doc;
        },
        refreshProps: () => {},
        toast: { show: () => {}, error: () => {} },
      } as unknown as AppContext;
      vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600 });
      act(app);
      return [...store.doc.nodes, ...store.doc.tables].map(({ x, y }) => ({ x, y }));
    };
    // a connector over its table, where the notes are the bottom of the drawing, and one under it
    for (const y of [-300, 400]) expect(after(true, y)).toEqual(after(false, y));
  });

  it("is not fitted in the view that is printed when the drawing cannot be", () => {
    const { store, renderer } = sheet(drawing());
    let without = false;
    renderer.fitView = () => {
      without = screenMarksLeftOut();
    };
    vi.stubGlobal("window", { print: () => {} });
    vi.stubGlobal("document", {
      ...fakeDocument,
      documentElement: {},
      body: {
        appendChild: () => {
          throw new Error("no frames here");
        },
      },
      createElement: (tag: string) =>
        Object.assign(new FakeElement(tag), { remove: () => {}, style: { cssText: "" } }),
    });
    printDrawing({
      t,
      store,
      doc: store.doc,
      renderer,
      locale: "it",
      toast: { show: () => {} },
    } as unknown as AppContext);
    expect(without).toBe(true);
  });
});
