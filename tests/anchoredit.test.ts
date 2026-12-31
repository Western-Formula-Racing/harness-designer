import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { normalizeDoc } from "@/core/normalize";
import type { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { HEAD_ROW, ROW_H, TITLE_ROW } from "@/render/tables";
import { setCellView } from "@/ui/cellview";
import { closeInlineEditor, isInlineEditing, openInlineEditor } from "@/ui/inline-edit";
import { openMenu } from "@/ui/menu";
import { tableViewItems } from "@/ui/menus/table";
import { editOnSheet } from "@/ui/sheet-edit";
import type { FakeShared } from "./fakeshared";
import { all, closeApp, type LiveApp, openApp, pick } from "./liveapp";
import { type LiveElement, openPage } from "./livedom";
import { goes, star } from "./nethelpers";

/** Somebody else changes the drawing while a field, a list or the palette is open on it. */

let store: Store;
let app: AppContext;
let shared: FakeShared;
let show: LiveApp["show"];
let error: LiveApp["error"];
let began: number;

function open(doc: HarnessDoc): void {
  ({ store, app, shared, show, error } = openApp(doc, true));
  began = shared.seq;
}
beforeEach(() => openPage());
afterEach(() => {
  closeApp();
  vi.unstubAllGlobals();
});

const field = (): LiveElement => all(".inline-edit")[0]!;
const edit = (row: number, col: number, id = "T"): boolean =>
  editOnSheet(app, { selection: { type: "table", id }, row, col });
const rows = (): string[][] => store.doc.tables[0]!.rows;
const column = (col: number): string[] => rows().map((row) => row[col] ?? "");
/** What was said to be wrong, all of it, and forgotten. */
const errors = (): string => {
  const said = error.mock.calls.map(([message]) => message).join("|");
  error.mockClear();
  return said;
};
const top = (): number => Number.parseFloat(field().style["top"] as string);

/** Stands, with what was typed still in it, and nothing went to the drawing. */
const stays = (text: string): void => {
  expect(isInlineEditing()).toBe(true);
  expect(field().value).toBe(text);
  expect(shared.taken).toEqual([]);
};

const pinOut = (): HarnessDoc =>
  normalizeDoc({
    tables: [
      {
        id: "T",
        x: 0,
        y: 0,
        kind: "table",
        title: "A",
        head: ["Cavity", "Remark", "Colour", "Section", "To", "PIN"],
        rows: [
          ["1", "one", "", "", "", ""],
          ["2", "two", "", "", "", ""],
          ["3", "three", "", "", "", ""],
        ],
      },
    ],
  });
const REMARK = 1;
const COLOUR = 2;
const SECTION = 3;

/** What somebody else does to the row that is being written in. */
const above = (): void => shared.theirs((doc) => void doc.tables[0]!.rows.unshift(["0", "zero"]));
const takeRow = (): void => shared.theirs((doc) => void doc.tables[0]!.rows.splice(1, 1));
const renamePin = (): void => shared.theirs((doc) => void (doc.tables[0]!.rows[1]![0] = "7"));
const addColumn = (): void =>
  shared.theirs((doc) => {
    doc.tables[0]!.head!.splice(1, 0, "New");
    for (const row of doc.tables[0]!.rows) row.splice(1, 0, "");
  });
const LOST: [string, () => void, string][] = [
  ["its table has been taken away", () => shared.theirs((doc) => void doc.tables.shift()), "gone"],
  ["its row has been taken away", takeRow, "gone"],
  ["its row is another pin", renamePin, "pin"],
  ["the columns have changed", addColumn, "columns"],
];

describe("a cell that is being written in", () => {
  beforeEach(() => open(pinOut()));

  it("is written in its own row when others have added one above it", () => {
    edit(1, REMARK);
    field().enter("mine");
    const was = top();
    above();
    expect(top()).toBe(was + ROW_H);
    field().blur();
    expect(column(REMARK)).toEqual(["zero", "one", "mine", "three"]);
    expect(shared.taken).toHaveLength(1);
    expect(shared.taken[0]).toMatchObject({ reason: "cell", since: began, anchored: true });
    expect(isInlineEditing()).toBe(false);
  });

  it("is written first when another one is opened from the keyboard", () => {
    edit(1, REMARK);
    field().enter("mine");
    // nothing has taken the keyboard from the field, as a click does
    expect(edit(2, REMARK)).toBe(true);
    expect(column(REMARK)).toEqual(["one", "mine", "three"]);
    expect(field().value).toBe("three");
    expect(errors()).toBe("");
  });

  it("goes on to the cell next to where its row is by then, which is about the drawing as it is by then", () => {
    edit(1, REMARK);
    field().enter("mine");
    above();
    field().key("Enter");
    expect(field().value).toBe("three");
    field().enter("next");
    field().key("Enter");
    expect(column(REMARK)).toEqual(["zero", "one", "mine", "next"]);
    expect(shared.taken.map((edit) => edit.since)).toEqual([began, began + 2]);
  });

  it.each(LOST)("is not written when %s, and what was typed stays to be read", (_name, change, why) => {
    edit(1, REMARK);
    field().enter("mine");
    change();
    const before = JSON.stringify(store.doc);
    for (const key of ["Enter", "Tab", "Enter"]) {
      field().key(key);
      expect(errors()).toBe(`${t(`edit.lost.${why}`)} ${t("edit.kept")}`);
      stays("mine");
    }
    field().blur();
    expect(errors()).toBe("");
    stays("mine");
    field().key("Escape");
    expect(isInlineEditing()).toBe(false);
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("says nothing of what others wrote there when nothing was typed", () => {
    edit(1, REMARK);
    shared.theirs((doc) => void (doc.tables[0]!.rows[1]![REMARK] = "theirs"));
    field().blur();
    expect(column(REMARK)[1]).toBe("theirs");
    expect(isInlineEditing()).toBe(false);
    expect(shared.taken).toEqual([]);
    expect(errors()).toBe("");
  });

  it.each([
    ["theirs", t("edit.changed", { text: "theirs" })],
    ["", t("edit.emptied")],
  ])("is written over what others wrote there (%j) only once that has been said", (text, said) => {
    edit(1, REMARK);
    field().enter("mine");
    shared.theirs((doc) => void (doc.tables[0]!.rows[1]![REMARK] = text));
    const told = shared.seq;
    field().key("Enter");
    expect(errors()).toBe(`${said} ${t("edit.again")}`);
    stays("mine");
    // leaving it is not asking for it again
    field().blur();
    stays("mine");
    field().focus();
    field().key("Enter");
    expect(column(REMARK)[1]).toBe("mine");
    expect(shared.taken[0]!.since).toBe(told);
    expect(errors()).toBe("");
  });

  it("does not make what is done elsewhere about an older drawing, once it is left with a refused text", async () => {
    edit(1, REMARK);
    field().enter("mine");
    shared.theirs((doc) => void (doc.tables[0]!.rows[1]![REMARK] = "theirs"));
    field().key("Enter");
    stays("mine");
    field().blur();
    await new Promise((next) => setTimeout(next, 0));
    shared.theirs((doc) => void (doc.meta.title = "later"));
    store.edit((doc) => void (doc.meta.company = "elsewhere"));
    expect(shared.taken.at(-1)!.since).toBeNull();
    // back in it, it is about what is on the screen from then on
    field().focus();
    const back = shared.seq;
    shared.theirs((doc) => void (doc.meta.title = "later still"));
    field().key("Enter");
    expect(shared.taken.at(-1)!.since).toBe(back);
    expect(column(REMARK)[1]).toBe("mine");
  });

  it("closes when others wrote the very same", () => {
    edit(1, REMARK);
    field().enter("same");
    shared.theirs((doc) => void (doc.tables[0]!.rows[1]![REMARK] = "same"));
    field().blur();
    expect(isInlineEditing()).toBe(false);
    expect(errors()).toBe("");
  });

  it.each(["refusing", "paused"] as const)("stays while the project is %s", (state) => {
    edit(1, REMARK);
    field().enter("mine");
    shared[state] = true;
    field().key("Tab");
    stays("mine");
    expect(field().attrs["aria-invalid"]).toBe("true");
    expect(show).toHaveBeenCalledWith(t("edit.again"));
    expect(column(REMARK)[1]).toBe("two");
    shared[state] = false;
    // a key that is held down is not a second try, and leaving the field is not one either
    field().key("Tab", { repeat: true });
    field().blur();
    closeInlineEditor();
    stays("mine");
    // another text is another one, and is written when the field is left
    field().focus();
    field().enter("mine too");
    field().blur();
    expect(column(REMARK)[1]).toBe("mine too");
    expect(isInlineEditing()).toBe(false);
  });

  it("is not left behind for another cell with a text that was refused", () => {
    edit(1, REMARK);
    field().enter("mine");
    shared.refusing = true;
    expect(edit(0, REMARK)).toBe(false);
    expect(error).toHaveBeenLastCalledWith(t("edit.first"));
    stays("mine");
    expect(all(".inline-edit")).toHaveLength(1);
    shared.refusing = false;
    field().key("Escape");
    expect(edit(0, REMARK)).toBe(true);
    expect(field().value).toBe("one");
  });

  it("is given up when the project is left", () => {
    edit(1, REMARK);
    field().enter("mine");
    above();
    store.unshare();
    field().blur();
    expect(isInlineEditing()).toBe(false);
    expect(column(REMARK)).toEqual(["zero", "one", "two", "three"]);
  });

  it("may be a heading or the title, which rows have nothing to do with", () => {
    edit(HEAD_ROW, REMARK);
    field().enter("Note");
    above();
    field().blur();
    expect(store.doc.tables[0]!.head![REMARK]).toBe("Note");
    expect(shared.taken[0]!.anchored).toBe(true);
    edit(TITLE_ROW, 0);
    field().enter("B");
    above();
    addColumn();
    field().blur();
    expect(store.doc.tables[0]!.title).toBe("B");
    expect(shared.taken[1]!.anchored).toBe(true);
  });

  it.each([HEAD_ROW, TITLE_ROW])("stays as well when it is a heading or the title (%i)", (row) => {
    edit(row, 0);
    field().enter("mine");
    shared.refusing = true;
    field().key("Enter");
    stays("mine");
  });

  it("may be opened from the menu of its row", () => {
    const menu = (): void => openMenu(0, 0, tableViewItems(app, "T", { row: 1, col: REMARK }));
    menu();
    above();
    pick(t("menu.editCell"));
    expect(field().value).toBe("two");
    field().key("Escape");
    menu();
    takeRow();
    pick(t("menu.editCell"));
    expect(isInlineEditing()).toBe(false);
    expect(errors()).toBe(`${t("edit.lost.gone")} ${t("edit.nothing")}`);
  });
});

describe("a list or a palette that is open on a cell", () => {
  beforeEach(() => open(pinOut()));
  const lose = (why: string): void => {
    expect(errors()).toBe(`${t(`edit.lost.${why}`)} ${t("edit.nothing")}`);
    expect(shared.taken).toEqual([]);
    expect(isInlineEditing()).toBe(false);
  };
  const first = (): string => all(".menu__item")[0]!.children[0]!.textContent;

  it("gives what is picked to its own row", () => {
    edit(1, SECTION);
    above();
    pick(first());
    expect(column(SECTION).map(Boolean)).toEqual([false, false, true, false]);
    expect(shared.taken[0]).toMatchObject({ since: began, anchored: true });
  });

  it("opens its own row to be typed in", () => {
    edit(1, SECTION);
    const before = 0;
    above();
    pick(t("menu.sizeOther"));
    expect(top()).toBeGreaterThan(before);
    const from = top();
    field().enter("0.34");
    above();
    expect(top()).toBe(from + ROW_H);
    field().key("Enter");
    expect(column(SECTION)).toEqual(["", "", "", "0.34", ""]);
  });

  it.each(LOST)("writes nothing and opens nothing when %s", (_name, change, why) => {
    edit(1, SECTION);
    change();
    pick(first());
    lose(why);
  });

  it("opens nothing to be typed in when its row has been taken away", () => {
    edit(1, SECTION);
    takeRow();
    pick(t("menu.sizeOther"));
    lose("gone");
  });

  it("does not write over what others wrote meanwhile", () => {
    edit(1, SECTION);
    shared.theirs((doc) => void (doc.tables[0]!.rows[1]![SECTION] = "9"));
    pick(first());
    expect(errors()).toBe(`${t("edit.changed", { text: "9" })} ${t("edit.nothing")}`);
    expect(column(SECTION)[1]).toBe("9");
  });

  it("gives every colour that is tried to its own row, and closes when that is gone", () => {
    edit(1, COLOUR);
    const cells = all(".picker__cell");
    cells[1]!.fire("click");
    above();
    cells[2]!.fire("click");
    expect(column(COLOUR).map(Boolean)).toEqual([false, false, true, false]);
    expect(shared.taken).toHaveLength(2);
    shared.theirs((doc) => void doc.tables[0]!.rows.splice(2, 1));
    cells[3]!.fire("click");
    expect(shared.taken).toHaveLength(2);
    expect(errors()).toBe(`${t("edit.lost.gone")} ${t("edit.nothing")}`);
    expect(all(".picker")).toHaveLength(0);
  });

  it("types where a wire goes in its own row", () => {
    open(star({ A: [{ cav: "1" }, { cav: "2" }], B: [{ cav: "1" }, { cav: "2" }] }));
    edit(1, store.doc.tables[0]!.head!.indexOf("To"), "tA");
    above();
    pick(t("wireTo.type"));
    field().enter("B.2");
    field().blur();
    expect(goes(store.doc, "A")).toEqual(["", "", "B.2"]);
    expect(goes(store.doc, "B")).toEqual(["", "A.2"]);
  });
});

describe("a cell that is being written in among the tables", () => {
  const goTo = vi.fn();
  beforeEach(() => {
    goTo.mockClear();
    open(pinOut());
    setCellView({
      shown: () => true,
      rectOf: (_id, row) => ({ x: 5, y: 100 * row, left: 5, bottom: 0 }) as DOMRect,
      goTo,
    });
  });

  it("is followed to where its row is, and the keyboard goes on from there", () => {
    edit(1, REMARK);
    expect(top()).toBe(100);
    field().enter("mine");
    above();
    expect(top()).toBe(200);
    field().key("Enter");
    expect(column(REMARK)).toEqual(["zero", "one", "mine", "three"]);
    expect(goTo).toHaveBeenLastCalledWith("T", 3, REMARK);
  });

  it("stays where it was when its row is gone", () => {
    edit(1, REMARK);
    field().enter("mine");
    takeRow();
    expect(top()).toBe(100);
    field().key("Enter");
    stays("mine");
    expect(goTo).toHaveBeenCalledTimes(1);
  });
});

describe("a name, a label or a length that is being written", () => {
  beforeEach(() =>
    open(
      star(
        { A: [{ cav: "1", to: "B", pin: "1" }], B: [{ cav: "1", to: "A", pin: "1" }] },
        { inlines: [{ id: "i1", seg: "sA", t: 0.5, text: "old" }] },
      ),
    ),
  );
  const others: Record<
    string,
    { now: () => string | undefined; put: (text: string) => void; take: () => void }
  > = {
    node: {
      now: () => store.doc.nodes.find((n) => n.id === "nA")?.name,
      put: (text) => shared.theirs((doc) => void (doc.nodes.find((n) => n.id === "nA")!.name = text)),
      take: () =>
        shared.theirs(
          (doc) => {
            doc.nodes = doc.nodes.filter((n) => n.id !== "nA");
            doc.segments = doc.segments.filter((s) => s.id !== "sA");
            doc.inlines = [];
          },
          [{ type: "node", id: "nA" }],
        ),
    },
    segment: {
      now: () => store.doc.segments.find((s) => s.id === "sA")?.len,
      put: (text) => shared.theirs((doc) => void (doc.segments.find((s) => s.id === "sA")!.len = text)),
      take: () => shared.theirs((doc) => void (doc.segments = doc.segments.filter((s) => s.id !== "sA"))),
    },
    inline: {
      now: () => store.doc.inlines[0]?.text,
      put: (text) => shared.theirs((doc) => void (doc.inlines[0]!.text = text)),
      take: () => shared.theirs((doc) => void doc.inlines.shift()),
    },
  };
  const IDS = { node: "nA", segment: "sA", inline: "i1" } as const;
  const kinds = ["node", "segment", "inline"] as const;
  const write = (type: (typeof kinds)[number]): void => {
    editOnSheet(app, { selection: { type, id: IDS[type] } });
    field().enter("mine");
  };

  it.each(kinds)("is one edit at the end, from when it was opened (%s)", (type) => {
    const was = others[type]!.now();
    write(type);
    expect(others[type]!.now()).toBe(was);
    expect(store.isLive).toBe(false);
    field().key("Enter");
    expect(others[type]!.now()).toBe("mine");
    expect(shared.taken).toHaveLength(1);
    expect(shared.taken[0]!.since).toBe(began);
    expect(isInlineEditing()).toBe(false);
  });

  it.each(kinds)("goes along with what it is of (%s)", (type) => {
    write(type);
    const was = top();
    shared.theirs((doc) => doc.nodes.forEach((node) => (node.y += 40)));
    expect(top()).toBe(was + 40);
  });

  it.each(kinds)("is kept when that is gone (%s)", (type) => {
    write(type);
    const was = top();
    others[type]!.take();
    expect(top()).toBe(was);
    field().key("Enter");
    expect(errors()).toBe(`${t("edit.lost.gone")} ${t("edit.kept")}`);
    stays("mine");
  });

  it.each(kinds)("is kept when others wrote it too, and when it is refused (%s)", (type) => {
    write(type);
    others[type]!.put("theirs");
    field().key("Enter");
    expect(errors()).toBe(`${t("edit.changed", { text: "theirs" })} ${t("edit.again")}`);
    stays("mine");
    shared.refusing = true;
    field().key("Enter");
    stays("mine");
    expect(others[type]!.now()).toBe("theirs");
    shared.refusing = false;
    field().key("Enter");
    expect(others[type]!.now()).toBe("mine");
  });

  it("may be the title block", () => {
    const block = { id: "tb", x: 0, y: 500, kind: "title" };
    open(normalizeDoc({ tables: [block] }));
    editOnSheet(app, { selection: { type: "table", id: "tb" }, world: { x: 5, y: 505 } });
    field().enter("mine");
    const was = top();
    shared.theirs((doc) => void (doc.tables[0]!.y += 40));
    expect(top()).toBe(was + 40);
    shared.refusing = true;
    field().key("Tab");
    stays("mine");
    shared.refusing = false;
    field().key("Tab");
    expect(store.doc.meta.title).toBe("mine");
    expect(isInlineEditing()).toBe(true);
    expect(field().value).toBe("");
  });

  it("may be the name of a connector among the tables", () => {
    const goTo = vi.fn();
    setCellView({ shown: () => true, rectOf: () => null, goTo });
    editOnSheet(app, { selection: { type: "table", id: "tA" }, row: TITLE_ROW, col: 0 });
    goTo.mockClear();
    field().enter("ECU");
    others["node"]!.put("theirs");
    field().key("Enter");
    stays("ECU");
    expect(goTo).not.toHaveBeenCalled();
    field().key("Enter");
    expect(others["node"]!.now()).toBe("ECU");
    expect(goTo).toHaveBeenCalledWith("tA", 0, 0);
  });
});

describe("the field itself, in a shared project", () => {
  const rect = { x: 0, y: 0, w: 1, h: 1 };
  beforeEach(() => open(pinOut()));

  it("asks once, whatever the writing of it leads to", () => {
    const onCommit = vi.fn(() => {
      closeInlineEditor();
      field().blur();
    });
    openInlineEditor({ rect, value: "", onCommit });
    field().key("Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(isInlineEditing()).toBe(false);
  });

  it("does not make room for another while its text is refused", () => {
    openInlineEditor({ rect, value: "first", onCommit: () => false });
    openInlineEditor({ rect, value: "second", onCommit: () => undefined });
    expect(all(".inline-edit").map((el) => el.value)).toEqual(["first"]);
  });
});
