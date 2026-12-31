import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { writeCell, writeHeading } from "@/core/celledit";
import { setConnectorType } from "@/core/connectorpins";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import { DEFAULT_FIND_OPTIONS, replaceAll } from "@/core/find";
import { movePin } from "@/core/movepin";
import { normalizeDoc } from "@/core/normalize";
import { clearRow } from "@/core/rewire";
import { Store } from "@/core/store";
import {
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  moveTableRow,
} from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { typeLabel } from "@/render/connectorface";
import type { MenuItem } from "@/ui/menu";
import { pinAt } from "@/ui/connectortype";
import { contextMenuItems } from "@/ui/menus/dispatch";
import { tableItems, tableViewItems } from "@/ui/menus/table";
import { clearCell } from "@/ui/sheet-edit";
import { goes, star, type PinRow } from "./nethelpers";

const TWELVE = Array.from({ length: 12 }, (_, i) => String(i + 1));

/** C1 of the given type, with pin 1 wired to C2 and to C3 when `double`. */
function drawing(type: string, double = false): HarnessDoc {
  const pins: PinRow[] = TWELVE.map((cav) =>
    cav === "1" ? { cav, net: "24V", color: "red", to: "C2", pin: "1" } : { cav },
  );
  if (double) pins.splice(1, 0, { cav: "1", net: "24V", color: "red", to: "C3", pin: "1" });
  const doc = star({
    C1: pins,
    C2: [{ cav: "1", net: "24V", color: "red", to: "C1", pin: "1" }],
    C3: [{ cav: "1", ...(double ? { net: "24V", color: "red", to: "C1", pin: "1" } : {}) }],
  });
  doc.tables[0]!.connector = { type };
  return doc;
}

const FIXED = "dtm-12s-a";
/** Whole texts only: 12 is also in the name of the type and may be in the date. */
const WHOLE = { ...DEFAULT_FIND_OPTIONS, whole: true };
const cavities = (doc: HarnessDoc): string[] => doc.tables[0]!.rows.map((row) => row[0]!);

function open(doc: HarnessDoc, csv = ""): { app: AppContext; store: Store } {
  const store = new Store();
  store.doc = doc;
  // what an edit works out by itself is settled first, so that undo is compared with it
  store.edit(() => undefined);
  const app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    refreshProps: vi.fn(),
    pickCsv: () => Promise.resolve(csv),
    toast: { show: vi.fn(), error: vi.fn() },
  } as unknown as AppContext;
  return { app, store };
}

const labels = (items: MenuItem[]): string[] => items.flatMap((i) => ("label" in i ? [i.label] : []));

/** The entries that take a wire out of a pin, whichever wires they name. */
const wireLabels = (items: MenuItem[]): string[] => {
  const about = ["menu.clearPin", "menu.clearPinWire", "menu.removeSecondWire"].map((key) => t(key));
  const named = ["menu.clearWireTo", "menu.removeWireTo"].map((key) => t(key, { to: "" }));
  return labels(items).filter((l) => about.includes(l) || named.some((n) => l.startsWith(n)));
};

function run(app: AppContext, label: string, row: number): void {
  const item = tableItems(app, "tC1", row, 0).find((i) => "label" in i && i.label === label);
  if (!item || !("run" in item)) throw new Error(`no menu item "${label}"`);
  item.run();
}

const FORBIDDEN = [
  t("props.table.insertAbove"),
  t("props.table.insertBelow"),
  t("props.table.deleteRow"),
  t("props.table.deleteColumn", { n: 1 }),
  t("menu.addRow"),
  t("menu.editCell"),
];

describe("a connector whose type fixes its pins", () => {
  it("has a type with at least one pin, and each pin once", () => {
    for (const type of connectorTypes()) {
      expect(type.labels.length).toBeGreaterThan(0);
      expect(new Set(type.labels).size).toBe(type.labels.length);
    }
  });

  it.each<[string, (doc: HarnessDoc) => void]>([
    ["adding a row", (doc) => addTableRow(doc, "tC1")],
    ["inserting a row", (doc) => insertTableRow(doc, "tC1", 3)],
    ["deleting a wired row", (doc) => deleteTableRow(doc, "tC1", 0)],
    ["deleting an empty row", (doc) => deleteTableRow(doc, "tC1", 11)],
    ["deleting the cavity column", (doc) => deleteTableColumn(doc, "tC1", 0)],
    ["deleting the destination column", (doc) => deleteTableColumn(doc, "tC1", 5)],
    ["renaming a cavity", (doc) => void writeCell(doc, "tC1", 1, 0, "13")],
    ["emptying a cavity", (doc) => void writeCell(doc, "tC1", 1, 0, "")],
    ["giving two rows one cavity", (doc) => void writeCell(doc, "tC1", 1, 0, "1")],
    ["renaming the cavity heading", (doc) => void writeHeading(doc, "tC1", 0, "Notes")],
    ["replacing a cavity", (doc) => void replaceAll(doc, "12", "13", WHOLE)],
    ["replacing the cavity heading", (doc) => void replaceAll(doc, "Cavity", "Notes", WHOLE)],
  ])("refuses %s, with no undo step", (_name, edit) => {
    const doc = drawing(FIXED);
    // only C1 is asked about, so the others have no such heading or cavity to replace
    for (const table of doc.tables.slice(1)) table.head![0] = "Via";
    const { store } = open(doc);
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;
    expect(store.edit(edit)).toBe(false);
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.historyPosition).toBe(position);
  });

  it("says why, for a cavity, a heading and a replacement", () => {
    const doc = drawing(FIXED);
    expect(writeCell(doc, "tC1", 0, 0, "x")).toEqual({ refused: "pins" });
    expect(writeHeading(doc, "tC1", 0, "x")).toEqual({ refused: "columns" });
    expect(replaceAll(doc, "12", "13", WHOLE)).toEqual({ changed: 0, held: 1 });
  });

  it("says why when Delete is pressed on a cavity", () => {
    const { app, store } = open(drawing(FIXED));
    clearCell(app, "tC1", 0, 0);
    expect(app.toast.error).toHaveBeenCalledTimes(1);
    expect(cavities(store.doc)).toEqual(TWELVE);
  });

  it("goes on writing other cells, moving wires and rows, and adding columns", () => {
    const doc = drawing(FIXED);
    writeCell(doc, "tC1", 1, 1, "5V");
    writeHeading(doc, "tC1", 0, "Pin cavity");
    expect(doc.tables[0]!.rows[1]![1]).toBe("5V");
    expect(doc.tables[0]!.head![0]).toBe("Pin cavity");
    movePin(doc, "tC1", "1", "5");
    expect(cavities(doc)).toEqual(TWELVE);
    expect([goes(doc, "C1")[4], goes(doc, "C2")[0]]).toEqual(["C2.1", "C1.5"]);
    insertTableColumn(doc, "tC1", 0, "Notes");
    deleteTableColumn(doc, "tC1", 0);
    moveTableRow(doc, "tC1", 0, 1);
    expect(cavities(doc).slice(0, 3)).toEqual(["2", "1", "3"]);
  });

  it("is given no row for a cavity it does not have by a wire written at the other end", () => {
    const doc = drawing(FIXED);
    writeCell(doc, "tC3", 0, 5, "C1");
    expect(writeCell(doc, "tC3", 0, 6, "13").link?.status).toBe("no-target-pin");
    expect(cavities(doc)).toEqual(TWELVE);
    expect(writeCell(doc, "tC3", 0, 6, "12").link?.status).toBe("linked");
    expect(goes(doc, "C1")[11]).toBe("C3.1");
  });

  it("hides what cannot be done, on the sheet and in the table view", () => {
    const { app } = open(drawing(FIXED));
    for (const items of [
      tableItems(app, "tC1", 0, 0),
      tableViewItems(app, "tC1", { row: 0, col: 0 }),
      tableItems(app, "tC1"),
    ])
      expect(labels(items).filter((label) => FORBIDDEN.includes(label))).toEqual([]);
    expect(labels(tableItems(app, "tC1", 0, 1))).toContain(t("menu.editCell"));
  });
});

describe.each(["", "a type from a newer version"])("a custom connector, with type %j", (type) => {
  it("keeps every row and column action", () => {
    const { app, store } = open(drawing(type));
    expect(labels(tableItems(app, "tC1", 0, 0))).toEqual(expect.arrayContaining(FORBIDDEN));
    store.edit((doc) => {
      addTableRow(doc, "tC1");
      expect(writeCell(doc, "tC1", 1, 0, "2A")).not.toHaveProperty("refused");
      deleteTableRow(doc, "tC1", 0);
    });
    expect(cavities(store.doc)).toEqual(["2A", ...TWELVE.slice(2), "13"]);
    expect(goes(store.doc, "C2")).toEqual([""]);
  });
});

describe("clearing a pin and removing its second wire", () => {
  it("clears the only wire of a pin at both ends and keeps the twelve cavities", () => {
    const { app, store } = open(drawing(FIXED));
    const before = JSON.stringify(store.doc);
    expect(wireLabels(tableItems(app, "tC1", 0, 0))).toEqual([t("menu.clearPin")]);
    run(app, t("menu.clearPin"), 0);
    expect(cavities(store.doc)).toEqual(TWELVE);
    expect([goes(store.doc, "C1")[0], goes(store.doc, "C2")[0]]).toEqual(["", ""]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(goes(store.doc, "C2")).toEqual([""]);
  });

  it("names the wire of the row when the pin has two, and clears no other", () => {
    const { app, store } = open(drawing(FIXED, true));
    const named = [t("menu.clearWireTo", { to: "C3.1" }), t("menu.removeWireTo", { to: "C3.1" })];
    expect(wireLabels(tableItems(app, "tC1", 1, 0))).toEqual(named);
    expect(wireLabels(tableViewItems(app, "tC1", { row: 1, col: 0 }))).toEqual(named);
    const other = [...store.doc.tables[0]!.rows[0]!];
    run(app, t("menu.clearWireTo", { to: "C3.1" }), 1);
    expect(store.doc.tables[0]!.rows[0]).toEqual(other);
    expect(goes(store.doc, "C1").slice(0, 2)).toEqual(["C2.1", ""]);
    expect([goes(store.doc, "C2"), goes(store.doc, "C3")]).toEqual([["C1.1"], [""]]);
  });

  it.each([
    [FIXED, 0, "C3.1", "", "C1.1"],
    [FIXED, 1, "C2.1", "C1.1", ""],
    ["", 0, "C3.1", "", "C1.1"],
    ["", 1, "C2.1", "C1.1", ""],
  ])("removes the wire clicked (type %j, row %i) and no other", (type, row, left, c2, c3) => {
    const { app, store } = open(drawing(type, true));
    const before = JSON.stringify(store.doc);
    const kept = [...store.doc.tables[0]!.rows[1 - row]!];
    run(app, t("menu.removeWireTo", { to: row ? "C3.1" : "C2.1" }), row);
    expect(cavities(store.doc)).toEqual(TWELVE);
    expect(store.doc.tables[0]!.rows[0]).toEqual(kept);
    expect([goes(store.doc, "C1")[0], goes(store.doc, "C2")[0], goes(store.doc, "C3")[0]]).toEqual([
      left,
      c2,
      c3,
    ]);
    expect(wireLabels(tableItems(app, "tC1", 0, 0))).toEqual([t("menu.clearPin")]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(cavities(store.doc)).toEqual(TWELVE);
  });

  describe("from the pin in the picture", () => {
    /** The menu on the sheet and in the table view, opened as a right click on pin 1 opens them. */
    const menus = (app: AppContext): MenuItem[][] => {
      const { row } = pinAt(app.doc.tables[0], { pin: "1" })!;
      const target = { type: "table", id: "tC1" } as const;
      return [contextMenuItems(app, target, { x: 0, y: 0 }, { row }), tableViewItems(app, "tC1", { row })];
    };

    it.each([
      ["menu.removeWireTo", "C2.1", ["C3.1"], ["", "C1.1"]],
      ["menu.removeWireTo", "C3.1", ["C2.1"], ["C1.1", ""]],
      ["menu.clearWireTo", "C2.1", ["", "C3.1"], ["", "C1.1"]],
      ["menu.clearWireTo", "C3.1", ["C2.1", ""], ["C1.1", ""]],
    ] as const)("%s %s acts on the wire it names", (key, to, left, [c2, c3]) => {
      for (const which of [0, 1]) {
        const doc = drawing(FIXED, true);
        doc.tables[0]!.connector!.only = true;
        const { app, store } = open(doc);
        const before = JSON.stringify(store.doc);
        const items = menus(app)[which]!;
        expect(wireLabels(items)).toEqual([
          t("menu.clearWireTo", { to: "C2.1" }),
          t("menu.clearWireTo", { to: "C3.1" }),
          t("menu.removeWireTo", { to: "C2.1" }),
          t("menu.removeWireTo", { to: "C3.1" }),
        ]);
        const item = items.find((i) => "label" in i && i.label === t(key, { to }));
        if (item && "run" in item) item.run();
        expect(goes(store.doc, "C1").slice(0, left.length)).toEqual(left);
        expect(cavities(store.doc)).toHaveLength(11 + left.length);
        expect([goes(store.doc, "C2")[0], goes(store.doc, "C3")[0]]).toEqual([c2, c3]);
        store.undo();
        expect(JSON.stringify(store.doc)).toBe(before);
      }
    });

    it("offers the one wire of a pin whose first row is empty", () => {
      const doc = drawing(FIXED, true);
      clearRow(doc, "tC1", 0);
      for (const items of menus(open(doc).app)) {
        expect(wireLabels(items)).toEqual([
          t("menu.clearWireTo", { to: "C3.1" }),
          t("menu.removeWireTo", { to: "C3.1" }),
        ]);
      }
    });
  });

  it.each([0, 1])("keeps the wire when row %i, the same one written twice, is cleared", (row) => {
    const doc = drawing(FIXED, true);
    doc.tables[0]!.rows[1] = [...doc.tables[0]!.rows[0]!];
    clearRow(doc, "tC1", row);
    expect(goes(doc, "C1").slice(0, 2)).toEqual(row ? ["C2.1", ""] : ["", "C2.1"]);
    expect(goes(doc, "C2")).toEqual(["C1.1"]);
  });
});

describe("importing a CSV into a connector with fixed pins", () => {
  const head = ["Cavity", "To"];

  it("keeps the pins the CSV leaves out, and two rows for one pin", () => {
    const doc = drawing(FIXED);
    const rows = [head, ["3", "C2.1"], ["1", "S1"], ["1", "S2"]];
    expect(importTableRows(doc, "tC1", rows)).toEqual({});
    expect(cavities(doc)).toEqual(["1", ...TWELVE]);
    expect(doc.tables[0]!.rows.slice(0, 4)).toEqual([
      ["1", "S1"],
      ["1", "S2"],
      ["2", ""],
      ["3", "C2.1"],
    ]);
  });

  it.each([
    ["Cavity,To\n1,C2.1\n13,\n,C3.1\n", "toast.csvPins", { pins: "13, ?" }],
    ["Net,To\n24V,C2.1\n", "toast.pinColumnsFixed", {}],
    ["Cavity,Net\n1,24V\n", "toast.pinColumnsFixed", {}],
  ])("refuses %j and says why", async (csv, key, params) => {
    const { app, store } = open(drawing(FIXED), csv);
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;
    run(app, t("props.table.importCsv"), 0);
    await vi.waitFor(() => expect(app.toast.error).toHaveBeenCalledTimes(1));
    const type = typeLabel(connectorType(FIXED)!, t);
    expect(app.toast.error).toHaveBeenCalledWith(t(key, { ...params, type }));
    expect(app.toast.show).not.toHaveBeenCalled();
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.historyPosition).toBe(position);
  });
});

describe("an older drawing whose connector is not as its type", () => {
  /** Pin 2 was renamed 2A and pin 12 deleted. */
  const old = (): HarnessDoc => {
    const doc = drawing(FIXED);
    doc.tables[0]!.rows[1]![0] = "2A";
    doc.tables[0]!.rows.pop();
    return doc;
  };
  const had = ["1", "2A", ...TWELVE.slice(2, 11)];

  it("opens unchanged and is not put right by an edit elsewhere", () => {
    const doc = normalizeDoc(JSON.parse(JSON.stringify(old())));
    expect(cavities(doc)).toEqual(had);
    writeCell(doc, "tC1", 2, 1, "5V");
    expect(cavities(doc)).toEqual(had);
  });

  it("lets a row that is no pin take the name of a missing one, or go", () => {
    const doc = old();
    expect(writeCell(doc, "tC1", 1, 0, "3").refused).toBe("pins");
    expect(writeCell(doc, "tC1", 1, 0, "2").refused).toBeUndefined();
    expect(cavities(doc)).toEqual(TWELVE.slice(0, 11));

    const { app, store } = open(old());
    expect(labels(tableItems(app, "tC1", 1, 0))).toContain(t("menu.editCell"));
    run(app, t("props.table.deleteRow"), 1);
    expect(cavities(store.doc)).toEqual(had.filter((pin) => pin !== "2A"));
  });

  it("gets its missing pins back when its type is picked again", () => {
    const doc = old();
    setConnectorType(doc, "tC1", FIXED);
    expect(cavities(doc)).toEqual(TWELVE);
    expect(goes(doc, "C1")[0]).toBe("C2.1");
  });
});
