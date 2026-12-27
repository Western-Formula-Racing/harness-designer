import { describe, expect, it } from "vitest";
import { normalizeDoc, tableColumns } from "@/core/doc";
import { dropEmptyTypeColumns } from "@/core/typecolumn";
import { Store } from "@/core/store";
import type { HarnessDoc, Table } from "@/core/types";

const table = (id: string, head: string[], rows: string[][]): Table => ({
  id,
  x: 0,
  y: 0,
  kind: "table",
  head,
  rows,
});

const docWith = (...tables: Table[]): HarnessDoc => normalizeDoc({ tables });

describe("tableColumns", () => {
  it("recognizes a Wire type column in English and Italian", () => {
    expect(tableColumns(table("t", ["Cavity", "Wire type", "To"], [])).type).toBe(1);
    expect(tableColumns(table("t", ["Cavità", "Tipo filo", "Verso"], [])).type).toBe(1);
    expect(tableColumns(table("t", ["Cavity", "Wire-type", "To"], [])).type).toBe(1);
  });

  it("does not take a plain Type column for the wire type", () => {
    // older sheets use it for the terminal, and a wire type picked into it would overwrite that
    expect(tableColumns(table("t", ["Cavity", "Type", "To"], [])).type).toBeUndefined();
    expect(tableColumns(table("t", ["Cavità", "Tipo", "Verso"], [])).type).toBeUndefined();
    expect(tableColumns(table("t", ["Cavity", "Terminal type", "To"], [])).type).toBeUndefined();
  });

  it("does not take a Wire type column for the cavity or the destination", () => {
    const cols = tableColumns(table("t", ["Cavity", "To", "Wire type"], []));
    expect(cols).toMatchObject({ cavity: 0, dest: 1, type: 2 });
  });

  it("finds none where there is no such heading", () => {
    expect(tableColumns(table("t", ["Cavity", "To", "Function"], [])).type).toBeUndefined();
  });
});

describe("dropEmptyTypeColumns", () => {
  it("takes the column out where nothing is written in it, and keeps every row in step", () => {
    const doc = docWith(
      table(
        "a",
        ["Cavity", "Section", "Wire type", "To"],
        [
          ["1", "18", "", "B.1"],
          ["2", "20", "-", "B.2"],
        ],
      ),
    );
    expect(dropEmptyTypeColumns(doc)).toEqual(["a"]);
    expect(doc.tables[0]).toMatchObject({
      head: ["Cavity", "Section", "To"],
      rows: [
        ["1", "18", "B.1"],
        ["2", "20", "B.2"],
      ],
    });
    expect(dropEmptyTypeColumns(doc)).toEqual([]);
  });

  it("leaves one with something in it, a plain Type column, and other tables", () => {
    const doc = docWith(
      table("a", ["Cavity", "Wire type", "To"], [["1", "TXL", "B.1"], ["2"]]),
      table("b", ["Cavity", "Type", "To"], [["1", "", "A.1"]]),
      table("n", ["#", "Note"], [["1", "text"]]),
    );
    const before = structuredClone(doc.tables);
    expect(dropEmptyTypeColumns(doc)).toEqual([]);
    expect(doc.tables).toEqual(before);
  });

  it("happens when a drawing is opened", () => {
    const store = new Store();
    store.load(docWith(table("a", ["Cavity", "Wire type", "To"], [["1", "", "B.1"]])));
    expect(store.doc.tables[0]!.head).toEqual(["Cavity", "To"]);
  });
});
