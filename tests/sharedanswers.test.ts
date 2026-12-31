import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { connectorTypes } from "@/core/connectortypes";
import { catalogTable, notesTable } from "@/core/factories";
import { buildSchematic, portOffset } from "@/core/schematic";
import type { Store } from "@/core/store";
import type { HarnessDoc, Table } from "@/core/types";
import { t } from "@/i18n";
import type { SchematicRenderer } from "@/render/schematic";
import { assignCable, openCables } from "@/ui/cables";
import { assignHousing, deleteCatalogFlow } from "@/ui/catalog";
import { collapse } from "@/ui/collapse";
import { createCommandRegistry, registerBuiltinCommands } from "@/ui/commands";
import { assignConnectorType } from "@/ui/connectortype";
import { openFind } from "@/ui/find";
import { addConnector, insertTable } from "@/ui/insert";
import { addLengthColumns } from "@/ui/lengths";
import { openMenu } from "@/ui/menu";
import { segmentItems } from "@/ui/menus/branch";
import { deleteConnectorFlow, nodeItems } from "@/ui/menus/connector";
import { removeEntity } from "@/ui/menus/edit";
import { tableItems } from "@/ui/menus/table";
import { addNetColumns, assignNetTo, connectNetFlow, openNets } from "@/ui/nets";
import { closePanel, initPanels } from "@/ui/panel";
import { renameFromInput } from "@/ui/rename";
import { attachSchematicInteraction } from "@/ui/schematic";
import { editOnSheet } from "@/ui/sheet-edit";
import { askWireDetails, openWireToMenu, unwireRow, wireRow } from "@/ui/wireto";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, openApp, pick, press } from "./liveapp";
import { LiveElement, openPage, page } from "./livedom";
import { at, goes, star } from "./nethelpers";

/** Somebody else changes the drawing while a list, a question or a search is open on it, or an answer is refused. */

const MOVED = t("toast.drawingMoved");
const CHANGED = t("toast.drawingChanged");

let store: Store;
let app: AppContext;
let shared: FakeShared;
let said: () => string[];
let wrong: () => string[];

function open(doc: HarnessDoc): void {
  const opened = openApp(doc, true);
  ({ store, app, shared } = opened);
  said = () => opened.show.mock.calls.map(([message]) => message);
  wrong = () => opened.error.mock.calls.map(([message]) => message);
  Object.assign(app, {
    focusedNet: null,
    focusNet: vi.fn(),
    schematic: { fitView: vi.fn(), requestRedraw: vi.fn(), focusedWire: null },
  });
}
beforeEach(() => {
  openPage();
  vi.stubGlobal(
    "Option",
    class extends LiveElement {
      constructor(text = "", value = "") {
        super("option");
        this.textContent = text;
        this.value = value;
      }
    },
  );
  initPanels(page.body as unknown as HTMLElement);
});
afterEach(() => {
  closePanel("find");
  closePanel("nets");
  closePanel("cables");
  closeApp();
  vi.unstubAllGlobals();
});

const tableOf = (doc: HarnessDoc, name: string): Table => doc.tables.find((it) => it.title === name)!;
const col = (name: string, heading: string): number => tableOf(store.doc, name).head!.indexOf(heading);
const write = (doc: HarnessDoc, name: string, row: number, heading: string, text: string): void =>
  void (tableOf(doc, name).rows[row]![tableOf(doc, name).head!.indexOf(heading)] = text);
/** A pin with nothing on it is added above the others, so that each of them is a row further down. */
const above =
  (name: string) =>
  (doc: HarnessDoc): void => {
    const { head, rows } = tableOf(doc, name);
    rows.unshift(head!.map((_, i) => (i ? "" : "9")));
  };
const elsewhere = (doc: HarnessDoc): void => void (doc.meta.title += "theirs");
const now = (): string => JSON.stringify(store.doc);

/** Runs a flow that asks something, and answers once the question is open and the others are done. */
async function answering(flow: () => unknown, meanwhile: () => void, ...answers: string[]): Promise<void> {
  const done = Promise.resolve(flow());
  for (const [i, answer] of answers.entries()) {
    await vi.waitFor(() => expect(all(".btn").length + all(".picker__item").length).toBeGreaterThan(0), 200);
    if (!i) meanwhile();
    const item = all(".picker__item").find((el) => el.children[0]!.textContent === answer);
    if (item) item.click();
    else press(answer);
    await new Promise((next) => setTimeout(next, 0));
  }
  await done;
}

describe("a list that goes by the number of a row", () => {
  const TWO = {
    nets: [
      { name: "P", color: "red", join: "splice" },
      { name: "Q", join: "splice" },
    ],
  };
  beforeEach(() =>
    open(
      star(
        {
          A: [{ cav: "1", net: "P", to: "B", pin: "1", color: "blue" }, { cav: "2", net: "Q" }, { cav: "3" }],
          B: [{ cav: "1", net: "P", to: "A", pin: "1", color: "blue" }, { cav: "2" }, { cav: "3" }],
        },
        TWO,
      ),
    ),
  );
  const wireTo = (): void => {
    const type = vi.fn();
    openWireToMenu(app, { tableId: "tA", row: 2, at: { x: 0, y: 0 }, type });
  };
  const menuOf = (row: number): void => openMenu(0, 0, tableItems(app, "tA", row, 0));
  const PICKS: [string, () => void, string][] = [
    ["the connector a wire goes to", wireTo, "○ B"],
    ["the pin a wire goes to", () => (wireTo(), pick("○ B")), "○ 2"],
    ["what a pin has", () => menuOf(0), t("menu.clearPin")],
    ["the colour of a net", () => menuOf(0), t("menu.netColor", { color: "red" })],
    [
      "the net of a pin",
      () => void editOnSheet(app, { selection: { type: "table", id: "tA" }, row: 1, col: col("A", "Net") }),
      "○ P",
    ],
    [
      "a new net for a pin",
      () => void editOnSheet(app, { selection: { type: "table", id: "tA" }, row: 1, col: col("A", "Net") }),
      t("menu.netNew"),
    ],
  ];

  const CHANGES: [string, (doc: HarnessDoc) => void][] = [
    ["has added a row above it", above("A")],
    ["has taken a row away", (doc) => void tableOf(doc, "A").rows.pop()],
    ["has put another row in the place of one", (doc) => void tableOf(doc, "A").rows.splice(1, 1, ["2"])],
    ["has given a pin another number", (doc) => write(doc, "A", 1, "Cavity", "8")],
    ["has put a column in", (doc) => void tableOf(doc, "A").head!.push("New")],
    ["has taken the table away", (doc) => void (doc.tables = doc.tables.filter((it) => it.id !== "tA"))],
  ];
  it.each(PICKS.flatMap((it) => CHANGES.map((change) => [...it, ...change] as const)))(
    "does not write %s once somebody",
    (_what, list, entry, _name, change) => {
      list();
      shared.theirs(change);
      const before = now();
      pick(entry);
      expect(wrong()).toEqual([MOVED]);
      expect(now()).toBe(before);
      expect(all(".menu")).toEqual([]);
    },
  );

  it("writes when it is something else that somebody changed, and below in another table", () => {
    wireTo();
    shared.theirs(elsewhere);
    pick("○ B");
    shared.theirs(above("B"));
    pick("○ 2");
    expect(goes(store.doc, "A")).toEqual(["B.1", "", "B.2"]);
    menuOf(0);
    shared.theirs(elsewhere);
    pick(t("menu.netColor", { color: "red" }));
    expect(at(store.doc, "A", 0, "Colour")).toBe("red");
    expect(wrong()).toEqual([]);
  });
});

describe("a bend", () => {
  it("that is taken away is the one that was pressed, or none", () => {
    const bends = [
      { x: 200, y: 50 },
      { x: 100, y: 50 },
      { x: 60, y: 90 },
    ];
    const doc = star({ A: [{ cav: "1" }], B: [{ cav: "1" }] });
    doc.segments[0]!.points = structuredClone(bends);
    open(doc);
    const remove = (meanwhile: (points: { x: number; y: number }[]) => void): void => {
      openMenu(0, 0, segmentItems(app, "sA", { x: 100, y: 50 }));
      shared.theirs((theirs) => meanwhile(theirs.segments[0]!.points!));
      pick(t("menu.removeBend"));
    };
    remove((points) => void points.shift());
    expect(store.doc.segments[0]!.points).toEqual([bends[2]]);
    store.edit((mine) => void (mine.segments[0]!.points = structuredClone(bends)));
    remove((points) => void points.splice(1, 1));
    expect(store.doc.segments[0]!.points).toEqual([bends[0], bends[2]]);
  });
});

describe("the question which details a wire takes", () => {
  beforeEach(() =>
    open(
      star({
        A: [
          { cav: "1", to: "B", pin: "1", color: "Red" },
          { cav: "2", color: "Green" },
        ],
        B: [{ cav: "1", to: "A", pin: "1", color: "Red" }],
        C: [{ cav: "1", color: "Blue" }, { cav: "2" }],
      }),
    ),
  );
  const START = t("dialog.wireDetails.start", { name: "A.1" });

  it.each([
    ["the title of the drawing", elsewhere],
    ["another pin", (doc: HarnessDoc) => write(doc, "C", 1, "Colour", "White")],
    ["where a table is", (doc: HarnessDoc) => void (tableOf(doc, "A").x += 100)],
  ])("is answered for good when somebody changes %s", async (_name, change) => {
    await answering(
      () => wireRow(app, { tableId: "tA", row: 0 }, "C.1"),
      () => shared.theirs(change),
      START,
    );
    expect(goes(store.doc, "A")).toEqual(["C.1", ""]);
    expect(at(store.doc, "C", 0, "Colour")).toBe("Red");
    expect(wrong()).toEqual([]);
  });

  it.each([
    ["one of the details", (doc: HarnessDoc) => write(doc, "C", 0, "Colour", "White")],
    [
      "where the wire goes",
      (doc: HarnessDoc) => (write(doc, "A", 0, "To", "C"), write(doc, "A", 0, "PIN", "2")),
    ],
    ["which row it is in", above("A")],
    ["whether there is such a table", (doc: HarnessDoc) => void doc.tables.shift()],
  ])("is answered for nothing, which is said, when somebody changes %s", async (_name, change) => {
    let before = "";
    await answering(
      () => wireRow(app, { tableId: "tA", row: 0 }, "C.1"),
      () => {
        shared.theirs(change);
        before = now();
      },
      START,
    );
    expect(wrong()).toEqual([CHANGED]);
    expect(now()).toBe(before);
  });

  it("is about the new wire in a row that has none, too", async () => {
    const from = t("dialog.wireDetails.start", { name: "A.2" });
    const flow = (): Promise<void> => wireRow(app, { tableId: "tA", row: 1 }, "C.1");
    await answering(flow, () => shared.theirs((doc) => write(doc, "A", 1, "Colour", "White")), from);
    expect(wrong()).toEqual([CHANGED]);
    await answering(flow, () => shared.theirs(elsewhere), from);
    expect(goes(store.doc, "A")).toEqual(["B.1", "C.1"]);
    expect(wrong()).toEqual([CHANGED]);
  });

  describe("asked for a wire dropped in the schematic", () => {
    let notify: ReturnType<typeof vi.fn<(message: string, kind?: string) => void>>;
    let off: () => void;
    const drop = (): void => {
      const model = buildSchematic(store.doc);
      notify = vi.fn();
      const svg = new LiveElement("svg");
      const end = new LiveElement("g");
      const wire = model.wires[0]!;
      const moving = wire.fromLabel === "B.1" ? "0" : "1";
      end.attrs = { "data-sch": "end", "data-wire": wire.id, "data-end": moving };
      svg.append(end);
      page.body.append(svg);
      off = attachSchematicInteraction({
        store,
        schematic: {
          model: () => buildSchematic(store.doc),
          screenToWorld: (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX, y: ev.clientY }),
          requestRedraw: () => undefined,
        } as unknown as SchematicRenderer,
        svg: svg as unknown as SVGSVGElement,
        onFocusChange: () => undefined,
        notify,
        askDetails: (conflict, splice) => askWireDetails(app, conflict, splice),
      });
      const box = model.byName.get("C")!;
      const to = { clientX: box.x + box.w / 2, clientY: box.y + portOffset(box, 0), pointerId: 1, button: 0 };
      end.fire("pointerdown", { ...to, clientX: -500 });
      svg.fire("pointermove", to);
      svg.fire("pointerup", to);
    };
    afterEach(() => off());
    /** changes where a splice would go, and nothing else */
    const longer = (doc: HarnessDoc): void => {
      doc.nodes.push({ id: "K", x: 0, y: 500, kind: "connector", name: "S1", style: "splice", refs: "" });
    };
    const SPLICE = t("dialog.wireDetails.splice");

    it.each<[string, string, (doc: HarnessDoc) => void, boolean]>([
      ["one end, and something else changes", START, elsewhere, true],
      ["one end, and the place of the splice changes", START, longer, true],
      ["one end, and a detail changes", START, (doc) => write(doc, "C", 0, "Colour", "White"), false],
      ["the splice, and something else changes", SPLICE, elsewhere, true],
      ["the splice, and its place changes", SPLICE, longer, false],
    ])("is answered with %s", async (_name, answer, change, done) => {
      await answering(drop, () => shared.theirs(change), answer);
      expect(goes(store.doc, "A")[0]).toBe(done ? (answer === SPLICE ? "S1" : "C.1") : "B.1");
      expect(notify.mock.calls.some(([message]) => message === CHANGED)).toBe(!done);
    });
  });
});

describe("the question before a net is wired", () => {
  const N = { cav: "1", net: "N" };
  const YES = t("nets.connect");
  beforeEach(() =>
    open(
      star(
        { A: [N, { cav: "2" }], B: [N, { cav: "2" }], C: [N, { cav: "2" }], D: [{ cav: "1" }] },
        {
          nets: [{ name: "N", join: "splice" }],
        },
      ),
    ),
  );

  it("is answered for good when somebody changes something else", async () => {
    await answering(
      () => connectNetFlow(app, "N"),
      () => shared.theirs(elsewhere),
      YES,
    );
    expect([goes(store.doc, "A")[0], goes(store.doc, "D")[0]]).toEqual(["S1", ""]);
    expect(wrong()).toEqual([]);
  });

  it("is asked again, which is said, when somebody puts another pin on the net", async () => {
    await answering(
      () => connectNetFlow(app, "N"),
      () => shared.theirs((doc) => write(doc, "D", 0, "Net", "N")),
      YES,
      YES,
    );
    expect(wrong()).toEqual([CHANGED]);
    expect(goes(store.doc, "D")).toEqual(["S1"]);
  });

  it("is asked again when it is about other pins, even as many", async () => {
    await answering(
      () => connectNetFlow(app, "N"),
      () =>
        shared.theirs((doc) => {
          write(doc, "C", 0, "Net", "");
          write(doc, "D", 0, "Net", "N");
        }),
      YES,
      YES,
    );
    expect(wrong()).toEqual([CHANGED]);
    expect(["A", "B", "C", "D"].map((name) => goes(store.doc, name)[0])).toEqual(["S1", "S1", "", "S1"]);
  });

  it("is asked again when other wires would go than the ones it was about, even as many", async () => {
    const wire = (doc: HarnessDoc, a: string, b: string): void => {
      write(doc, a, 0, "To", b);
      write(doc, a, 0, "PIN", "1");
      write(doc, b, 0, "To", a);
      write(doc, b, 0, "PIN", "1");
    };
    store.edit((doc) => wire(doc, "A", "B"));
    const again = t("dialog.rewireNet.confirm");
    await answering(
      () => connectNetFlow(app, "N", true),
      () =>
        shared.theirs((doc) => {
          write(doc, "A", 0, "To", "");
          write(doc, "A", 0, "PIN", "");
          wire(doc, "B", "C");
        }),
      again,
      again,
    );
    expect(wrong()).toEqual([CHANGED]);
    expect(["A", "B", "C"].map((name) => goes(store.doc, name)[0])).toEqual(["S1", "S1", "S1"]);
  });
});

describe("a match that is to be replaced", () => {
  const REPLACE = t("find.replaceOne");
  beforeEach(() => {
    open(star({ A: [{ cav: "1", net: "old" }, { cav: "2", net: "old" }, { cav: "3" }], B: [{ cav: "1" }] }));
    openFind(app, "replace");
    const [query, replacement] = all("input");
    query!.enter("old");
    replacement!.enter("new");
  });
  const nets = (): string[] => tableOf(store.doc, "A").rows.map((row) => row[1]!);
  const next = (): void => press(t("find.next"));

  it("is the one that is shown, wherever it is by now", () => {
    next();
    shared.theirs(above("A"));
    shared.theirs((doc) => write(doc, "A", 0, "Net", "old"));
    press(REPLACE);
    expect(nets()).toEqual(["old", "old", "new", ""]);
    expect(wrong()).toEqual([]);
  });

  it.each<[string, (doc: HarnessDoc) => void]>([
    ["somebody has changed what it said", (doc) => write(doc, "A", 0, "Net", "gone")],
    ["somebody has taken its row away", (doc) => void tableOf(doc, "A").rows.shift()],
    ["its row is another pin", (doc) => write(doc, "A", 0, "Cavity", "8")],
  ])("gives way to the next one, which is shown first, when %s", (_name, change) => {
    shared.theirs(change);
    // whatever happens next, it has not been looked at yet
    shared.theirs(elsewhere);
    store.edit((doc) => void (doc.meta.company = "mine"));
    const before = now();
    press(REPLACE);
    expect(wrong()).toEqual([MOVED]);
    expect(now()).toBe(before);
    press(REPLACE);
    expect(now()).not.toBe(before);
    expect(wrong()).toEqual([MOVED]);
  });

  it("is replaced at once when the person has gone on to it", () => {
    shared.theirs((doc) => write(doc, "A", 0, "Net", "gone"));
    next();
    press(REPLACE);
    expect(nets()).toEqual(["gone", "new", ""]);
    expect(wrong()).toEqual([]);
  });

  it("is not said to be wrong when a shared project refuses it", () => {
    shared.refusing = true;
    press(REPLACE);
    press(t("find.replaceAll"));
    shared.refusing = false;
    shared.paused = true;
    press(REPLACE);
    press(t("find.replaceAll"));
    expect([...said(), ...wrong()]).toEqual([]);
    expect(nets()).toEqual(["old", "old", ""]);
  });
});

/** What is done, by what it says or picks once it is done. None of that is true of an edit that was refused. */
describe("an edit that a shared project refuses", () => {
  const drawing = (): HarnessDoc => {
    const doc = star(
      {
        A: [
          { cav: "1", net: "P", to: "B", pin: "1", color: "red" },
          { cav: "2", net: "Q" },
          { cav: "3", net: "CAN_H", to: "B", pin: "3" },
          { cav: "4", net: "CAN_L", to: "B", pin: "4" },
        ],
        B: [
          { cav: "1", net: "P", to: "A", pin: "1", color: "red" },
          { cav: "2" },
          { cav: "3", net: "CAN_H", to: "A", pin: "3" },
          { cav: "4", net: "CAN_L", to: "A", pin: "4" },
        ],
        C: [{ cav: "1", net: "Q" }],
        E: [
          { cav: "1", net: "Q" },
          { cav: "2", to: "S1 → W1" },
        ],
      },
      {
        nets: [
          { name: "P", join: "splice" },
          { name: "Q", join: "splice" },
        ],
        cables: [{ name: "W1", cores: 2, twisted: true, shielded: false }],
      },
    );
    const housings = catalogTable(t, "housings", 900, 900);
    housings.rows = [
      [
        "DTM",
        ...housings
          .head!.slice(1)
          .map((_, i) => (housings.head![i + 1] === t("catalog.head.cavities") ? "6" : "")),
      ],
    ];
    doc.tables.push(housings);
    // a length goes with the column that says where the wire goes, and with the splice it was measured to
    for (const [name, measured] of [
      ["A", 0],
      ["E", 1],
    ] as const) {
      const { head, rows } = tableOf(doc, name);
      head!.push("Length");
      rows.forEach((row, i) => row.push(i === measured ? "100 mm" : ""));
    }
    doc.nodes.push({ id: "nS1", x: 0, y: 700, kind: "connector", name: "S1", style: "splice", refs: "" });
    return doc;
  };
  beforeEach(() => {
    open(drawing());
    app.dialogs.prompt = () => Promise.resolve("NEW");
    app.dialogs.confirm = () => Promise.resolve(true);
    app.pickCsv = () => Promise.resolve("Cavity,Net\n1,X\n");
  });

  const run = (items: Parameters<typeof openMenu>[2], label: string): void => {
    openMenu(0, 0, items);
    pick(label);
  };
  const selectBoth = (): void => {
    store.select({ type: "node", id: "nC" });
    store.toggle({ type: "node", id: "nE" });
  };
  const command = (id: string): void => {
    Object.assign(app, { commands: createCommandRegistry() });
    registerBuiltinCommands(app);
    app.commands.run(id);
  };
  const housingsId = (): string => store.doc.tables.find((it) => it.kind === "housings")!.id;
  /** Fills in a field of a panel and leaves it with Enter. */
  const inPanel = (field: LiveElement, text: string): void => {
    field.enter(text);
    field.fire("change");
    field.key("Enter");
  };
  const field = (label: string): LiveElement => all("input").find((el) => el.attrs["aria-label"] === label)!;

  const DONE: [string, () => unknown][] = [
    ["a wire that is made", () => wireRow(app, { tableId: "tA", row: 1 }, "B.2")],
    ["a wire that is taken out", () => unwireRow(app, { tableId: "tA", row: 0 })],
    ["a splice that a wire was measured to", () => removeEntity(app, "node", "nS1")],
    ["a net column", () => ((store.doc.tables[0]!.head![1] = "Remark"), addNetColumns(app))],
    ["a net on more than one pin", () => assignNetTo(app, "tA", 0, "Q")],
    ["the wires of a net", () => connectNetFlow(app, "Q")],
    ["a cable that is deleted", () => (openCables(app), press(t("cables.delete", { name: "W1" })))],
    [
      "a table that is linked",
      () => (run(tableItems(app, "tA", 0, 0), t("menu.linkToConnector")), pick("E")),
    ],
    [
      "the rows of a file",
      async () => {
        run(tableItems(app, "tC", 0, 0), t("props.table.importCsv"));
        await new Promise((next) => setTimeout(next, 0));
      },
    ],
    ["the other half of a connector", () => run(nodeItems(app, "nC"), t("menu.addMate"))],
    [
      "two connectors that are mated",
      () => (selectBoth(), run(nodeItems(app, "nC"), t("menu.mateConnectors"))),
    ],
    [
      "nodes that are merged",
      () => (selectBoth(), run(nodeItems(app, "nC"), t("menu.mergeNodes", { n: 2 }))),
    ],
    [
      "a housing with other pins",
      () =>
        answering(
          () => assignHousing(app, "tA"),
          () => undefined,
          "DTM",
        ),
    ],
    [
      "a node on a CAN bus",
      async () => {
        run(segmentItems(app, "sA", { x: 150, y: 0 }), t("menu.canSplice"));
        press(t("dialog.canSplice.confirm"));
        await new Promise((next) => setTimeout(next, 0));
      },
    ],
    [
      "a column that is deleted",
      () => {
        const at = col("A", "To");
        run(tableItems(app, "tA", 0, at), t("props.table.deleteColumn", { n: at + 1 }));
      },
    ],
    ["a connector with another name", () => renameFromInput(app, "nB", "BB")],
    ["columns for the lengths", () => addLengthColumns(app)],
    ["the list of wires", () => command("insert.wirelist")],
    [
      "wires that are linked everywhere",
      () => (shared.theirs((d) => write(d, "B", 0, "To", "")), command("doc.autolink")),
    ],
    [
      "the arrangement of the schematic",
      () => (shared.theirs((d) => void (d.schematic = { C: { x: 1, y: 1 } })), command("schematic.reset")),
    ],
    ["what is deleted with a key", () => (store.select({ type: "node", id: "nS1" }), command("edit.delete"))],
  ];
  it.each(DONE)("does not say so of %s", async (_name, act) => {
    await act();
    expect([...said(), ...wrong()].length).toBeGreaterThan(0);
    closeApp();
    page.body.replaceChildren();
    initPanels(page.body as unknown as HTMLElement);
    open(drawing());
    app.dialogs.prompt = () => Promise.resolve("NEW");
    app.dialogs.confirm = () => Promise.resolve(true);
    app.pickCsv = () => Promise.resolve("Cavity,Net\n1,X\n");
    shared.refusing = true;
    await act();
    expect([...said(), ...wrong()]).toEqual([]);
    expect(shared.taken).toEqual([]);
  });

  it("leaves what is picked, lit and filled in as it was", async () => {
    shared.refusing = true;
    store.select({ type: "node", id: "nC" });
    removeEntity(app, "node", "nC");
    run(nodeItems(app, "nC"), t("menu.addMate"));
    await deleteConnectorFlow(app, "C", "nC", false, true);
    collapse(app, "tC");
    app.renderer.contentBBox = () => ({ x: 0, y: 0, w: 900, h: 900 });
    insertTable(app, notesTable(t, 0, 0));
    expect(addConnector(app)).toBeNull();
    expect(store.selection).toEqual({ type: "node", id: "nC" });
    const catalogue = housingsId();
    store.select({ type: "table", id: catalogue });
    expect(await deleteCatalogFlow(app, catalogue)).toBe(false);
    expect(store.selection).toEqual({ type: "table", id: catalogue });

    Object.assign(app, { focusedNet: "P" });
    openNets(app);
    inPanel(
      all("input").find((el) => el.value === "P")!,
      "R",
    );
    expect(app.focusNet).not.toHaveBeenCalled();
    openCables(app);
    inPanel(field(t("cables.newName")), "W2");
    expect(field(t("cables.newName")).value).toBe("W2");
    openNets(app);
    field(t("nets.newName")).value = "FAN";
    field(t("nets.newName")).fire("keydown", { key: "Enter" });
    expect(field(t("nets.newName")).value).toBe("FAN");
    expect([...said(), ...wrong()]).toEqual([]);
    expect(store.doc.nodes).toHaveLength(6);
  });

  it("is not said to have found nothing to do when the project takes no edits just now", () => {
    shared.paused = true;
    assignCable(app, ["A.1", "B.1"], "W1");
    addNetColumns(app);
    run(nodeItems(app, "nC"), t("menu.addMate"));
    selectBoth();
    run(nodeItems(app, "nC"), t("menu.mateConnectors"));
    expect([...said(), ...wrong()]).toEqual([]);
  });
});

describe("the type of a connector", () => {
  it("is not given without a word when its table changed while the question was open", async () => {
    open(star({ A: [{ cav: "X", net: "P" }], B: [{ cav: "1" }] }));
    app.dialogs.confirm = () => {
      shared.theirs((doc) => write(doc, "A", 0, "Net", "Q"));
      return Promise.resolve(true);
    };
    const { name } = connectorTypes()[0]!;
    await answering(
      () => assignConnectorType(app, "tA"),
      () => undefined,
      name,
    );
    expect(wrong()).toEqual([CHANGED]);
    expect(shared.taken).toEqual([]);
  });
});

describe("for somebody alone", () => {
  const pins = [
    { cav: "1", net: "old" },
    { cav: "2", net: "old" },
    { cav: "3", net: "old" },
  ];
  beforeEach(() => ({ store, app } = openApp(star({ A: pins, B: [{ cav: "1" }] }))));

  it("a list goes on being about the number of a row", () => {
    openMenu(0, 0, tableItems(app, "tA", 1, 0));
    store.edit((doc) => above("A")(doc));
    pick(t("menu.clearPin"));
    expect(tableOf(store.doc, "A").rows.map((row) => row[1])).toEqual(["", "", "old", "old"]);
  });

  it("one match is replaced after the other, whatever is written meanwhile", () => {
    openFind(app, "replace");
    const [query, replacement] = all("input");
    query!.enter("old");
    replacement!.enter("new");
    press(t("find.replaceOne"));
    store.edit((doc) => write(doc, "A", 1, "Net", "mine"));
    press(t("find.replaceOne"));
    expect(tableOf(store.doc, "A").rows.map((row) => row[1])).toEqual(["new", "mine", "new"]);
  });
});
