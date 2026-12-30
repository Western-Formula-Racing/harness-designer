import { describe, expect, it } from "vitest";
import {
  addTableRow,
  deleteTableColumn,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  moveTableRow,
} from "@/core/tableops";
import { normalizeDoc } from "@/core/doc";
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
    importTableRows(doc, "x", [["A"], ["2"]]);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
