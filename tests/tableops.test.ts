import { describe, expect, it } from "vitest";
import {
  addTableRow,
  deleteTableColumn,
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  moveTableRow,
} from "@/core/tableops";
import { mateConnectors } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import { checkMateOf } from "@/core/mates";
import { syncDerived } from "@/core/settle";
import type { HarnessDoc, Table } from "@/core/types";
import { goes, star } from "./nethelpers";

/** A drawing with one table, `t`, of the given headers and rows, set as they are. */
function grid(head: string[] | undefined, rows: string[][]): { doc: HarnessDoc; table: Table } {
  const doc = normalizeDoc({ tables: [{ id: "t", x: 0, y: 0, kind: "table", head: ["A"], rows: [[""]] }] });
  const table = doc.tables[0]!;
  if (head) table.head = head;
  else delete table.head;
  table.rows = rows;
  return { doc, table };
}

describe("rows of a table", () => {
  it("inserts an empty row, with no cavity number, where it is asked", () => {
    const { doc, table } = grid(["Cavity", "To"], [["1", ""]]);
    insertTableRow(doc, "t", 0);
    insertTableRow(doc, "t", 99);
    expect(table.rows).toEqual([
      ["", ""],
      ["1", ""],
      ["", ""],
    ]);
  });

  it("goes on with the numbering of a pin-out when adding a row", () => {
    const { doc, table } = grid(
      ["Cavity", "To"],
      [
        ["1", ""],
        ["4", ""],
      ],
    );
    addTableRow(doc, "t");
    expect(table.rows.at(-1)).toEqual(["5", ""]);
  });

  it("adds an empty row where the cavities are not all numbers, or it is no pin-out", () => {
    const lettered = grid(["Cavity", "To"], [["A", ""]]);
    addTableRow(lettered.doc, "t");
    expect(lettered.table.rows.at(-1)).toEqual(["", ""]);
    const notes = grid(undefined, [["1", "x"]]);
    addTableRow(notes.doc, "t");
    expect(notes.table.rows.at(-1)).toEqual(["", ""]);
    const bare = grid(undefined, []);
    addTableRow(bare.doc, "t");
    expect(bare.table.rows).toEqual([[""]]);
  });

  it("moves a row, but not past either end", () => {
    const { doc, table } = grid(["A"], [["1"], ["2"], ["3"]]);
    moveTableRow(doc, "t", 0, 1);
    expect(table.rows).toEqual([["2"], ["1"], ["3"]]);
    moveTableRow(doc, "t", 0, -1);
    moveTableRow(doc, "t", 2, 1);
    expect(table.rows).toEqual([["2"], ["1"], ["3"]]);
  });
});

describe("deleting a row", () => {
  it("lets go at the other end, which keeps its own net and colour", () => {
    const doc = star({
      C1: [{ cav: "1", net: "24V", color: "red", to: "C2", pin: "1" }, { cav: "2" }],
      C2: [{ cav: "1", net: "24V", color: "red", to: "C1", pin: "1" }],
    });
    deleteTableRow(doc, "tC1", 0);
    expect(doc.tables[0]!.rows.map((r) => r[0])).toEqual(["2"]);
    expect(doc.tables[1]!.rows).toEqual([["1", "24V", "red", "", "", "", ""]]);
  });

  it("lets go of a wire that only the other end has written, and of a shield grounded there", () => {
    const doc = star({ C1: [{ cav: "1" }, { cav: "2" }], C2: [{ cav: "4", to: "C1", pin: "1" }] });
    doc.cables = [{ name: "W1", grounds: [{ end: "C2", to: "C1.1" }] }] as unknown as NonNullable<
      HarnessDoc["cables"]
    >;
    deleteTableRow(doc, "tC1", 0);
    expect(goes(doc, "C2")).toEqual([""]);
    expect(doc.cables[0]!.grounds![0]!.to).toBe("");
  });

  it.each([
    [0, "C3.1", "", "C1.1"],
    [1, "C2.1", "C1.1", ""],
  ])("takes only the wire of row %i of a cavity with two", (at, left, c2, c3) => {
    const doc = star({
      C1: [
        { cav: "1", to: "C2", pin: "1" },
        { cav: "1", to: "C3", pin: "1" },
      ],
      C2: [{ cav: "1", to: "C1", pin: "1" }],
      C3: [{ cav: "1", to: "C1", pin: "1" }],
    });
    deleteTableRow(doc, "tC1", at);
    expect([goes(doc, "C1"), goes(doc, "C2"), goes(doc, "C3")]).toEqual([[left], [c2], [c3]]);
  });

  it("releases the right one of two wires crimped at the other end", () => {
    const doc = star({
      C1: [{ cav: "1", to: "C2", pin: "1" }, { cav: "2" }],
      C2: [
        { cav: "1", to: "C3", pin: "1" },
        { cav: "1", to: "C1", pin: "1" },
      ],
      C3: [{ cav: "1", to: "C2", pin: "1" }],
    });
    deleteTableRow(doc, "tC1", 0);
    expect([goes(doc, "C2"), goes(doc, "C3")]).toEqual([["C3.1", ""], ["C2.1"]]);
  });

  it.each([0, 1])("keeps the wire when row %i is the same one written twice", (at) => {
    const doc = star({
      C1: [
        { cav: "1", to: "C2", pin: "1" },
        { cav: "1", to: "C2", pin: "1" },
      ],
      C2: [{ cav: "1", to: "C1", pin: "1" }],
    });
    deleteTableRow(doc, "tC1", at);
    expect([goes(doc, "C1"), goes(doc, "C2")]).toEqual([["C2.1"], ["C1.1"]]);
  });

  it("keeps the wire of a cavity whose empty second row goes", () => {
    const doc = star({
      C1: [{ cav: "1", to: "C2", pin: "1" }, { cav: "1" }],
      C2: [{ cav: "1", to: "C1", pin: "1" }],
    });
    deleteTableRow(doc, "tC1", 1);
    expect([goes(doc, "C1"), goes(doc, "C2")]).toEqual([["C2.1"], ["C1.1"]]);
  });

  it("takes one wire off a splice and not the others", () => {
    const doc = star({ C1: [{ cav: "1", to: "S1" }, { cav: "2" }], C2: [{ cav: "1", to: "S1" }] });
    deleteTableRow(doc, "tC1", 0);
    expect([goes(doc, "C1"), goes(doc, "C2")]).toEqual([[""], ["S1"]]);
  });

  it("leaves the pin of the other half of a mated pair, for the check to report", () => {
    const doc = star({
      C1: [{ cav: "1", net: "24V" }, { cav: "2" }],
      C2: [{ cav: "1", net: "24V", to: "C3", pin: "1" }, { cav: "2" }],
      C3: [{ cav: "1", net: "24V", to: "C2", pin: "1" }],
    });
    expect(mateConnectors(doc, "nC1", "nC2")).toBe(true);
    deleteTableRow(doc, "tC1", 0);
    syncDerived(doc);
    expect([goes(doc, "C2"), goes(doc, "C3")]).toEqual([["C3.1", ""], ["C2.1"]]);
    expect(checkMateOf(doc, "nC1")!.wrong.map((w) => w.pin)).toEqual(["1"]);
  });

  it.each(["tC1", "tC2"])("lets go at the other end with tracking off in %s, as clearing does", (id) => {
    const doc = star({
      C1: [{ cav: "1", to: "C2", pin: "1" }, { cav: "2" }],
      C2: [{ cav: "1", to: "C1", pin: "1" }],
    });
    doc.tables.find((x) => x.id === id)!.autoLink = false;
    deleteTableRow(doc, "tC1", 0);
    expect(goes(doc, "C2")).toEqual([""]);
  });

  it("works on a table that is no pin-out, and keeps the last row", () => {
    const { doc, table } = grid(["A"], [["1"], ["2"]]);
    deleteTableRow(doc, "t", 5);
    expect(table.rows).toHaveLength(2);
    deleteTableRow(doc, "t", 0);
    deleteTableRow(doc, "t", 0);
    expect(table.rows).toEqual([["2"]]);
  });
});

describe("columns of a table", () => {
  it("inserts a column, bringing short rows to the width of the table", () => {
    const { doc, table } = grid(["A"], [["1", "2", "3"], ["4"]]);
    insertTableColumn(doc, "t", 1, "New");
    expect(table.head).toEqual(["A", "New", "", ""]);
    expect(table.rows).toEqual([
      ["1", "", "2", "3"],
      ["4", "", "", ""],
    ]);
  });

  it("gives headers to a table that had none", () => {
    const { doc, table } = grid(undefined, [["1"]]);
    insertTableColumn(doc, "t", 1, "New");
    expect(table).toMatchObject({ head: ["", "New"], rows: [["1", ""]] });
  });

  it("deletes a column, but not the last one", () => {
    const { doc, table } = grid(["A", "B"], [["1", "2"], ["3"]]);
    deleteTableColumn(doc, "t", 1);
    expect(table).toMatchObject({ head: ["A"], rows: [["1"], ["3"]] });
    deleteTableColumn(doc, "t", 0);
    expect(table).toMatchObject({ head: ["A"], rows: [["1"], ["3"]] });
  });
});

describe("importing a CSV into a table", () => {
  it("replaces headers and rows and pads the short ones", () => {
    const { doc, table } = grid(["Old"], [["x"]]);
    importTableRows(doc, "t", [["A", "B", "C"], ["1"], ["2", "3", "4", "5"]]);
    expect(table).toMatchObject({
      head: ["A", "B", "C"],
      rows: [
        ["1", "", ""],
        ["2", "3", "4", "5"],
      ],
    });
  });

  it("leaves one empty row when there are only headers, and changes nothing with none", () => {
    const { doc, table } = grid(["Old"], [["x"]]);
    importTableRows(doc, "t", []);
    expect(table).toMatchObject({ head: ["Old"], rows: [["x"]] });
    importTableRows(doc, "t", [["A", "B"]]);
    expect(table).toMatchObject({ head: ["A", "B"], rows: [["", ""]] });
  });

  it("starts using nets and cables only when the file names some", () => {
    const head = ["Cavity", "To", "Net", "Cable"];
    const named = grid(["Old"], [["x"]]);
    named.table.title = "C1";
    importTableRows(named.doc, "t", [head, ["1", "", "24V", "W1"]]);
    expect(named.doc.nets).toBeDefined();
    expect(named.doc.cables).toBeDefined();
    const blank = grid(["Old"], [["x"]]);
    blank.table.title = "C1";
    importTableRows(blank.doc, "t", [head, ["1", "", "-", ""]]);
    expect(blank.doc.nets).toBeUndefined();
    expect(blank.doc.cables).toBeUndefined();
  });

  it("does not write the wires at their other ends", () => {
    const doc = star({ C1: [{ cav: "1" }], C2: [{ cav: "1" }] });
    importTableRows(doc, "tC1", [
      ["Cavity", "To"],
      ["1", "C2.1"],
    ]);
    expect(goes(doc, "C2")).toEqual([""]);
  });
});

describe("a table that is not there", () => {
  it("changes nothing", () => {
    const { doc } = grid(["A"], [["1"]]);
    const before = JSON.stringify(doc);
    insertTableRow(doc, "x", 0);
    addTableRow(doc, "x");
    moveTableRow(doc, "x", 0, 1);
    insertTableColumn(doc, "x", 0, "New");
    deleteTableColumn(doc, "x", 0);
    deleteTableRow(doc, "x", 0);
    importTableRows(doc, "x", [["A"], ["2"]]);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
