import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { tableColumns } from "@/core/cavity";
import { dropEmptyTypeColumns, dropTerminations } from "@/core/typecolumn";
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

describe("the termination column", () => {
  const cavity = (value: string): Table =>
    table(
      "t",
      ["Cavity", "AWG", "Termination", "To"],
      [
        ["1", "22", value, "C2.1"],
        ["2", "", "", ""],
      ],
    );
  const catalog = (...rows: string[][]): Table => ({ ...table("k", ["Name"], rows), kind: "terminations" });
  const open = (input: object): HarnessDoc => {
    const store = new Store();
    store.load(input);
    return store.doc;
  };

  it("goes when a file is opened, with the table of names it came with", () => {
    const doc = open({ tables: [cavity(""), catalog(["Ring terminal"], ["Pin 1.0"])] });
    expect(doc.tables).toHaveLength(1);
    expect(doc.tables[0]).toMatchObject({
      head: ["Cavity", "AWG", "To"],
      rows: [
        ["1", "22", "C2.1"],
        ["2", "", ""],
      ],
    });
  });

  it("goes when all it holds is the default the program filled in", () => {
    const doc = open({
      defaults: { size: "22", termination: "0460-202-20141" },
      tables: [cavity("0460-202-20141"), catalog(["0460-202-20141"])],
    });
    expect(doc.tables.map((t) => t.head)).toEqual([["Cavity", "AWG", "To"]]);
    expect(doc.defaults).toEqual({ color: "", size: "22" });
  });

  it("stays with a contact picked by hand, and so does its table", () => {
    const doc = open({ tables: [cavity("Faston 6.3"), catalog(["Faston 6.3"])] });
    expect(doc.tables).toHaveLength(2);
    expect(doc.tables[0]!.rows[0]).toContain("Faston 6.3");
  });

  it("leaves a termination table with part numbers written in it", () => {
    const doc = open({ tables: [cavity(""), catalog(["Pin", "0460-202-20141"])] });
    expect(doc.tables.map((t) => t.kind)).toEqual(["table", "terminations"]);
    const again = structuredClone(doc);
    dropTerminations(doc);
    expect(doc).toEqual(again);
  });
});
