import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { normalizeDoc } from "@/core/normalize";
import type { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { HEAD_ROW, TITLE_ROW } from "@/render/tables";
import { setCellView } from "@/ui/cellview";
import { closeInlineEditor, isInlineEditing } from "@/ui/inline-edit";
import { isMenuOpen, openMenu } from "@/ui/menu";
import { tableViewItems } from "@/ui/menus/table";
import { openModule } from "@/ui/moduleWindow";
import { editOnSheet } from "@/ui/sheet-edit";
import { goes, star } from "./nethelpers";
import { all, closeApp, type LiveApp, openApp, pick, press } from "./liveapp";
import { type LiveElement, openPage, page } from "./livedom";

/** What somebody working alone gets from the fields, menus and windows of the drawing. */

let store: Store;
let app: AppContext;
let show: LiveApp["show"];
let start: number;

function open(doc: HarnessDoc): void {
  ({ store, app, show } = openApp(doc));
  start = store.historyPosition;
}

const steps = (): number => store.historyPosition - start;
const field = (): LiveElement => page.active;

beforeEach(() => openPage());
afterEach(() => {
  closeInlineEditor();
  closeApp();
  vi.unstubAllGlobals();
});

const list = (): HarnessDoc =>
  normalizeDoc({
    tables: [
      {
        id: "T",
        x: 0,
        y: 0,
        kind: "table",
        title: "List",
        head: ["One", "Two"],
        rows: [
          ["a", "b"],
          ["c", "d"],
          ["e", "f"],
        ],
      },
    ],
  });
const rows = (): string[][] => store.doc.tables[0]!.rows;
const edit = (row: number, col: number, id = "T"): boolean =>
  editOnSheet(app, { selection: { type: "table", id }, row, col });

describe("a cell written on the sheet", () => {
  beforeEach(() => open(list()));

  it.each([
    ["Enter", {}, [1, 1], "f"],
    ["Enter", { shiftKey: true }, [1, 1], "b"],
    ["ArrowDown", {}, [1, 1], "f"],
    ["ArrowUp", {}, [1, 1], "b"],
    ["Tab", {}, [1, 0], "d"],
    ["Tab", {}, [1, 1], "e"],
    ["Tab", { shiftKey: true }, [1, 1], "c"],
    ["Tab", { shiftKey: true }, [1, 0], "b"],
  ])("is written on %s %j at %j, and the next cell opens", (key, detail, [row, col], next) => {
    edit(row!, col!);
    field().enter("new");
    field().key(key, detail);
    expect(rows()[row!]![col!]).toBe("new");
    expect(steps()).toBe(1);
    expect(isInlineEditing()).toBe(true);
    expect(field().value).toBe(next);
    expect(all(".inline-edit")).toHaveLength(1);
  });

  it.each([
    ["Enter", {}, [2, 1]],
    ["Enter", { shiftKey: true }, [0, 1]],
    ["Tab", {}, [2, 1]],
    ["Tab", { shiftKey: true }, [0, 0]],
  ])("is written on %s %j at %j, where there is no next cell", (key, detail, [row, col]) => {
    edit(row!, col!);
    field().enter("new");
    field().key(key, detail);
    expect(rows()[row!]![col!]).toBe("new");
    expect(isInlineEditing()).toBe(false);
  });

  it("is left as it was on Escape", () => {
    edit(1, 1);
    field().enter("new");
    field().key("Escape");
    expect(rows()[1]).toEqual(["c", "d"]);
    expect(steps()).toBe(0);
    expect(isInlineEditing()).toBe(false);
  });

  it("is written once when the click is elsewhere, and no other cell opens", () => {
    edit(1, 1);
    field().enter("new");
    field().blur();
    expect(rows()[1]).toEqual(["c", "new"]);
    expect(steps()).toBe(1);
    expect(isInlineEditing()).toBe(false);
  });

  it("is written when another cell is opened over it", () => {
    edit(1, 1);
    field().enter("new");
    edit(0, 0);
    expect(rows()[1]).toEqual(["c", "new"]);
    expect(field().value).toBe("a");
    expect(all(".inline-edit")).toHaveLength(1);
  });

  it("records nothing when it says what it said, and the next cell opens all the same", () => {
    edit(1, 1);
    field().key("Enter");
    expect(steps()).toBe(0);
    expect(field().value).toBe("f");
  });

  it("goes on filling the column, one undo step for each", () => {
    edit(0, 0);
    for (const value of ["1", "2", "3"]) {
      field().enter(value);
      field().key("Enter");
    }
    expect(rows().map((row) => row[0])).toEqual(["1", "2", "3"]);
    expect(steps()).toBe(3);
    store.undo();
    expect(rows().map((row) => row[0])).toEqual(["1", "2", "e"]);
  });

  it("writes nothing in a drawing that has taken the place of this one", () => {
    edit(1, 1);
    field().enter("new");
    store.load(list());
    expect(isInlineEditing()).toBe(false);
    expect(rows()[1]).toEqual(["c", "d"]);
  });

  it("writes the headings and the title of a table too", () => {
    edit(HEAD_ROW, 1);
    field().enter("Three");
    field().blur();
    expect(store.doc.tables[0]!.head).toEqual(["One", "Three"]);
    edit(TITLE_ROW, 0);
    field().enter("Other");
    field().blur();
    expect(store.doc.tables[0]!.title).toBe("Other");
  });
});

describe("a cell written in the table view", () => {
  const goTo = vi.fn();
  const notes = (): string[] => rows().map((row) => row[1]!);

  beforeEach(() => {
    goTo.mockClear();
    const table = {
      id: "T",
      kind: "table",
      title: "A",
      head: ["Cavity", "Remark", "To", "PIN"],
      rows: [["1"], ["2"], ["3"]],
    };
    open(normalizeDoc({ tables: [table] }));
    setCellView({
      shown: () => true,
      rectOf: (_id, row) => ({ x: 5, y: 20 * row, left: 5, bottom: 20 * row + 20 }) as DOMRect,
      goTo,
    });
  });

  it.each([
    ["Enter", {}, [2, 1]],
    ["Enter", { shiftKey: true }, [0, 1]],
    ["Tab", {}, [1, 2]],
    ["Tab", { shiftKey: true }, [1, 0]],
  ])("is written on %s %j, and the keyboard goes on from the next", (key, detail, next) => {
    edit(1, 1);
    expect(goTo.mock.lastCall).toEqual(["T", 1, 1]);
    expect(field().style["top"]).toBe("20px");
    field().enter("TXL");
    field().key(key, detail);
    expect(notes()).toEqual(["", "TXL", ""]);
    expect(steps()).toBe(1);
    expect(goTo.mock.lastCall).toEqual(["T", ...next]);
    expect(isInlineEditing()).toBe(false);
  });

  it("is left as it was on Escape, and written by clicking elsewhere", () => {
    edit(1, 1);
    field().enter("TXL");
    field().key("Escape");
    expect(notes()).toEqual(["", "", ""]);
    edit(1, 1);
    field().enter("GXL");
    field().blur();
    expect(notes()).toEqual(["", "GXL", ""]);
    expect(steps()).toBe(1);
  });
});

describe("what is written on the sheet beside the cells", () => {
  beforeEach(() => {
    open(
      star(
        { A: [{ cav: "1", to: "B", pin: "1" }], B: [{ cav: "1", to: "A", pin: "1" }] },
        { inlines: [{ id: "i1", seg: "sA", t: 0.5, text: "old" }] },
      ),
    );
  });
  const label = (): string => store.doc.inlines[0]!.text;
  const length = (): string => store.doc.segments[0]!.len;

  it("is a label that follows the keys, and is one undo step", () => {
    editOnSheet(app, { selection: { type: "inline", id: "i1" } });
    field().enter("n");
    field().enter("new");
    expect(label()).toBe("new");
    field().key("Enter");
    expect(steps()).toBe(1);
    store.undo();
    expect(label()).toBe("old");
  });

  it("is a label that goes back on Escape", () => {
    editOnSheet(app, { selection: { type: "inline", id: "i1" } });
    field().enter("new");
    field().key("Escape");
    expect(label()).toBe("old");
    expect(steps()).toBe(0);
  });

  it("is the length of a branch", () => {
    editOnSheet(app, { selection: { type: "segment", id: "sA" } });
    expect(field().value).toBe("100 mm");
    field().enter(" 250 mm ");
    field().blur();
    expect(length()).toBe("250 mm");
    editOnSheet(app, { selection: { type: "segment", id: "sA" } });
    field().enter("1 mm");
    field().key("Escape");
    expect(length()).toBe("250 mm");
    expect(steps()).toBe(1);
  });

  it("is the name of a connector, wherever it is written", () => {
    editOnSheet(app, { selection: { type: "node", id: "nA" } });
    field().enter("ECU");
    field().key("Enter");
    expect(store.doc.nodes.find((n) => n.id === "nA")!.name).toBe("ECU");
    expect(store.doc.tables[0]!.title).toBe("ECU");
    expect(goes(store.doc, "B")).toEqual(["ECU.1"]);
    expect(steps()).toBe(1);
  });
});

describe("where a wire goes, picked from the lists", () => {
  beforeEach(() =>
    open(star({ A: [{ cav: "1" }, { cav: "2" }], B: [{ cav: "1" }, { cav: "2" }], C: [{ cav: "1" }] })),
  );
  const openTo = (heading = "To"): boolean => edit(1, store.doc.tables[0]!.head!.indexOf(heading), "tA");

  it("is the connector, then the pin, and both ends are written in one step", async () => {
    openTo();
    pick("○ B");
    expect(steps()).toBe(0);
    pick("○ 2");
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["", "B.2"]));
    expect(goes(store.doc, "B")).toEqual(["", "A.2"]);
    expect(steps()).toBe(1);
    expect(show).toHaveBeenCalledWith(t("toast.rewire.made", { from: "A.2", to: "B.2" }));
    expect(isMenuOpen()).toBe(false);
  });

  it("is found by typing its name, and taken with Enter", async () => {
    openTo();
    const search = all(".menu__search")[0]!.children[0] as LiveElement;
    search.focus();
    search.enter("C");
    search.key("Enter");
    pick("○ 1");
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["", "C.1"]));
  });

  it("is nothing when the second list is left", () => {
    openTo();
    pick("○ B");
    page.active.key("Escape");
    expect(isMenuOpen()).toBe(false);
    expect(goes(store.doc, "A")).toEqual(["", ""]);
    expect(steps()).toBe(0);
  });

  it("is another pin of the same connector, from the PIN cell", async () => {
    openTo();
    pick("○ B");
    pick("○ 2");
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["", "B.2"]));
    openTo("PIN");
    pick("○ 1");
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["", "B.1"]));
    expect(goes(store.doc, "B")).toEqual(["A.2", ""]);
    expect(steps()).toBe(2);
  });

  it("is typed in the cell instead", () => {
    openTo();
    pick(t("wireTo.type"));
    field().enter("B.2");
    field().blur();
    expect(goes(store.doc, "A")).toEqual(["", "B.2"]);
  });

  it("is taken away from both ends", async () => {
    openTo();
    pick("○ B");
    pick("○ 2");
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["", "B.2"]));
    openTo();
    pick(t("wireTo.clear"));
    expect(goes(store.doc, "A")).toEqual(["", ""]);
    expect(goes(store.doc, "B")).toEqual(["", ""]);
    expect(steps()).toBe(2);
  });
});

describe("the menu of a row", () => {
  it("acts on the row it was opened on, once it has closed", () => {
    open(star({ A: [{ cav: "1" }, { cav: "2" }, { cav: "3" }] }));
    const pins = (): string[] => store.doc.tables[0]!.rows.map((row) => row[0]!);
    openMenu(0, 0, tableViewItems(app, "tA", { row: 1, col: 0 }));
    pick(t("props.table.deleteRow"));
    expect(isMenuOpen()).toBe(false);
    expect(pins()).toEqual(["1", "3"]);
    openMenu(0, 0, tableViewItems(app, "tA", { row: 0, col: 0 }));
    page.body.fire("pointerdown");
    expect(isMenuOpen()).toBe(false);
    expect(pins()).toEqual(["1", "3"]);
    expect(steps()).toBe(1);
  });
});

describe("the window of a module", () => {
  beforeEach(() => {
    open(normalizeDoc({ modules: [{ id: "M", x: 0, y: 0, name: "Logger", sockets: [] }] }));
    openModule(app, "M");
    expect(field().value).toBe("Logger");
    field().enter("Datalogger");
    // the sheet behind it follows
    expect(store.doc.modules![0]!.name).toBe("Datalogger");
  });

  it("puts everything back on Cancel", async () => {
    press(t("dialog.cancel"));
    await vi.waitFor(() => expect(store.doc.modules![0]!.name).toBe("Logger"));
    expect(steps()).toBe(0);
    store.edit((doc) => void (doc.meta.title = "next"));
    expect(steps()).toBe(1);
  });

  it("is one undo step on Done", async () => {
    press(t("module.done"));
    await vi.waitFor(() => expect(steps()).toBe(1));
    store.undo();
    expect(store.doc.modules![0]!.name).toBe("Logger");
  });
});
