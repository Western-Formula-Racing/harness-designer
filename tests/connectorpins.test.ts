import { describe, expect, it } from "vitest";
import { pasteClipping, copySelection } from "@/core/clipboard";
import { pinStates, pinsLost, renamedPins, setConnectorType } from "@/core/connectorpins";
import { connectorType } from "@/core/connectortypes";
import { findTable } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { DEFAULT_FIND_OPTIONS, findAll, replaceAll } from "@/core/find";
import { validateDoc } from "@/core/validate";
import type { HarnessDoc, Table } from "@/core/types";
import { ROW_H, TITLE_ROW, HEAD_ROW, TYPE_ROW, cellAt, cellRect, tableSize } from "@/render/tables";
import { pinAt } from "@/ui/connectortype";
import { star } from "./nethelpers";
import type { PinRow } from "./nethelpers";

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? `${key} ${JSON.stringify(params)}` : key;
const tableOf = (doc: HarnessDoc, name: string): Table => findTable(doc, `t${name}`)!;
const cavities = (doc: HarnessDoc, name: string): string[] => tableOf(doc, name).rows.map((r) => r[0]!);
const lost = (doc: HarnessDoc, name: string, type: string): string[] =>
  pinsLost(doc, tableOf(doc, name), connectorType(type)!);
const blank = (...names: string[]): PinRow[] => names.map((cav) => ({ cav }));

/** C1 with pins 1 to 4: 1 on S1, 2 with two wires, 3 empty, 4 wired to C2. */
const wired = (): HarnessDoc =>
  star({
    C1: [
      { cav: "1", to: "S1", color: "red" },
      { cav: "2", to: "C2", pin: "1", color: "white" },
      { cav: "2", to: "C3", pin: "1", color: "white" },
      { cav: "3" },
      { cav: "4", to: "C2", pin: "2", color: "green/yellow" },
    ],
    C2: [
      { cav: "1", to: "C1", pin: "2", color: "white" },
      { cav: "2", to: "C1", pin: "4", color: "green/yellow" },
    ],
    C3: [{ cav: "1", to: "C1", pin: "2", color: "white" }],
  });

describe("setting the type of a cavity table", () => {
  it("gives a blank table the pins of the type, under their own names", () => {
    const doc = star({ C1: blank("1", "2") });
    setConnectorType(doc, "tC1", "hdp-18-8s");
    expect(cavities(doc, "C1")).toEqual(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect(tableOf(doc, "C1").rows.every((r) => r.length === 7)).toBe(true);
    expect(tableOf(doc, "C1").connector).toEqual({ type: "hdp-18-8s" });
  });

  it("keeps what is written on the pins both have, two wires in one pin included", () => {
    const doc = wired();
    const before = tableOf(doc, "C1").rows.map((r) => [...r]);
    expect(lost(doc, "C1", "dtm-6s")).toEqual([]);
    setConnectorType(doc, "tC1", "dtm-6s");
    expect(cavities(doc, "C1")).toEqual(["1", "2", "2", "3", "4", "5", "6"]);
    expect(tableOf(doc, "C1").rows.slice(0, 5)).toEqual(before);
  });

  it("puts the rows in the order of the connector", () => {
    const doc = star({ C1: [{ cav: "3", color: "red" }, { cav: "1", color: "blue" }, { cav: "2" }] });
    setConnectorType(doc, "tC1", "dtm-3s");
    expect(tableOf(doc, "C1").rows.map((r) => r[0] + r[2]!)).toEqual(["1blue", "2", "3red"]);
  });

  it("names the pins that would be lost, and only those in use", () => {
    expect(lost(wired(), "C1", "dtm-2s")).toEqual(["4"]);
    expect(lost(wired(), "C1", "hdp-18-8s")).toEqual(["1", "2", "4"]);
  });

  it("counts a pin as in use when only the other end says so", () => {
    const doc = wired();
    const row = tableOf(doc, "C1").rows[4]!;
    row.fill("", 1);
    expect(lost(doc, "C1", "dtm-2s")).toEqual(["4"]);
  });

  it("counts a row with something in it and no pin number", () => {
    const doc = star({ C1: [{ cav: "1" }, { cav: "", color: "red" }] });
    expect(lost(doc, "C1", "dtm-2s")).toEqual(["?"]);
  });

  it("lets go of the far end of a wire whose pin is gone, and of nothing else", () => {
    const doc = wired();
    setConnectorType(doc, "tC1", "dtm-2s");
    expect(cavities(doc, "C1")).toEqual(["1", "2", "2"]);
    expect(tableOf(doc, "C2").rows.map((r) => [r[5], r[6]])).toEqual([
      ["C1", "2"],
      ["", ""],
    ]);
    expect(tableOf(doc, "C2").rows[1]![2]).toBe("green/yellow");
    expect(tableOf(doc, "C3").rows[0]!.slice(5)).toEqual(["C1", "2"]);
  });

  it("takes the type away and leaves the rows", () => {
    const doc = wired();
    setConnectorType(doc, "tC1", "dtm-4s");
    const rows = tableOf(doc, "C1").rows.map((r) => [...r]);
    setConnectorType(doc, "tC1", "");
    expect(tableOf(doc, "C1").connector).toEqual({ type: "" });
    expect(tableOf(doc, "C1").rows).toEqual(rows);
  });

  it("does nothing for a type there is not, or a table with no cavities", () => {
    const doc = wired();
    expect(setConnectorType(doc, "tC1", "nonsense")).toBe(false);
    expect(tableOf(doc, "C1").connector).toBeUndefined();
    tableOf(doc, "C1").head![0] = "Whatever";
    tableOf(doc, "C1").head![6] = "x";
    expect(setConnectorType(doc, "tC1", "dtm-4s")).toBe(false);
  });

  it("keeps the picture open when the type changes", () => {
    const doc = wired();
    tableOf(doc, "C1").connector = { type: "dtm-4s", open: true };
    setConnectorType(doc, "tC1", "dtm-6s");
    expect(tableOf(doc, "C1").connector).toEqual({ type: "dtm-6s", open: true });
  });
});

describe("the type in a file", () => {
  const read = (connector: unknown, kind = "table"): unknown =>
    normalizeDoc({ tables: [{ id: "t", kind, title: "C1", rows: [["1"]], connector }] }).tables[0]!.connector;

  it("is kept, open or not, and one nobody knows is kept too", () => {
    expect(read({ type: "dtm-4s", open: true })).toEqual({ type: "dtm-4s", open: true });
    expect(read({ type: "from-a-later-version" })).toEqual({ type: "from-a-later-version" });
    expect(read({ type: "", open: "yes" })).toEqual({ type: "" });
  });

  it("is dropped when it is not one, and from what is not an ordinary table", () => {
    for (const bad of [undefined, null, "dtm-4s", [], {}, { type: 4 }]) expect(read(bad)).toBeUndefined();
    expect(read({ type: "dtm-4s" }, "title")).toBeUndefined();
  });

  it("is copied with the table and shared with nothing", () => {
    const doc = wired();
    tableOf(doc, "C1").connector = { type: "dtm-4s", open: true };
    const clip = copySelection(doc, [{ type: "table", id: "tC1" }]);
    const [first] = pasteClipping(doc, clip, { x: 0, y: 0 }, false);
    const [second] = pasteClipping(doc, clip, { x: 0, y: 0 }, false);
    const copy = findTable(doc, first!.id)!;
    expect(copy.connector).toEqual({ type: "dtm-4s", open: true });
    delete copy.connector!.open;
    expect(findTable(doc, second!.id)!.connector!.open).toBe(true);
    expect(clip.tables[0]!.connector!.open).toBe(true);
  });
});

describe("what the pins show", () => {
  it("is each wire's colours, two wires apart, and what an empty pin is waiting for", () => {
    const doc = wired();
    tableOf(doc, "C1").rows[3]![2] = "blue";
    const states = pinStates(tableOf(doc, "C1"));
    expect(states.get("1")!.wires).toHaveLength(1);
    expect(states.get("2")).toMatchObject({ rows: [1, 2], planned: null });
    expect(states.get("2")!.wires).toHaveLength(2);
    expect(states.get("3")!.wires).toEqual([]);
    expect(states.get("3")!.planned).toHaveLength(1);
    expect(states.get("4")!.wires[0]).toHaveLength(2);
  });

  it("is a wire with no colour when the colour is not one", () => {
    const doc = star({ C1: [{ cav: "1", to: "S1", color: "see note" }] });
    expect(pinStates(tableOf(doc, "C1")).get("1")!.wires).toEqual([[]]);
  });
});

describe("the check", () => {
  const issues = (doc: HarnessDoc): string[] =>
    validateDoc(doc, t as never)
      .filter((i) => i.rule === "connector-type")
      .map((i) => `${i.severity} ${i.message}`);
  const typed = (doc: HarnessDoc, types: Record<string, string>): HarnessDoc => {
    for (const [name, type] of Object.entries(types)) setConnectorType(doc, `t${name}`, type);
    return doc;
  };
  const mated = (types: Record<string, string>): HarnessDoc => {
    const doc = typed(star({ C1: blank("1"), C2: blank("1") }), types);
    const [a, b] = ["nC1", "nC2"].map((id) => doc.nodes.find((n) => n.id === id)!);
    a!.mate = b!.id;
    b!.mate = a!.id;
    return doc;
  };

  it("has nothing to say about a drawing with no types, or with a type just set", () => {
    expect(issues(wired())).toEqual([]);
    expect(issues(typed(wired(), { C1: "dtm-4s" }))).toEqual([]);
  });

  it("reports pins the connector has not got as an error, and missing ones as a warning", () => {
    const doc = typed(star({ C1: blank("1") }), { C1: "dtm-3s" });
    tableOf(doc, "C1").rows[2]![0] = "9";
    const found = issues(doc);
    expect(found[0]).toMatch(/^error validate.typeExtra .*"pins":"9"/);
    expect(found[1]).toMatch(/^warning validate.typeMissing .*"pins":"3"/);
  });

  it("warns about a type this version does not know", () => {
    const doc = star({ C1: blank("1") });
    tableOf(doc, "C1").connector = { type: "later" };
    expect(issues(doc)).toEqual([expect.stringMatching(/^warning validate.typeUnknown/)]);
  });

  it("knows which halves go together", () => {
    expect(issues(mated({ C1: "dtm-8s-a", C2: "dtm-8p-a" }))).toEqual([]);
    expect(issues(mated({ C1: "powerpole-2", C2: "powerpole-2" }))).toEqual([]);
    expect(issues(mated({ C1: "dtm-8s-a" }))).toEqual([]);
    expect(issues(mated({ C1: "dtm-8s-a", C2: "dtm-8p-c" }))).toEqual([
      expect.stringMatching(/^error validate.typeKeys .*"keyA":"A","keyB":"C"/),
    ]);
    expect(issues(mated({ C1: "dtm-8s-a", C2: "dtm-8s-a" }))[0]).toMatch(/^error validate.typeMates/);
    expect(issues(mated({ C1: "dtm-4s", C2: "dtm-6p" }))[0]).toMatch(/^error validate.typeMates/);
  });
});

describe("where things are in a table with a Type line", () => {
  const at = (connector?: Table["connector"]): Table => {
    const doc = star({ C1: blank("1", "2", "3", "4") });
    const table = tableOf(doc, "C1");
    if (connector) table.connector = connector;
    return Object.assign(table, { x: 100, y: 200 });
  };
  const height = (table: Table): number => tableSize(table, normalizeDoc({}).meta, t).h;

  it("takes no room without one, a line with it, and more with the picture open", () => {
    expect(height(at())).toBe(ROW_H * 6);
    expect(height(at({ type: "" }))).toBe(ROW_H * 7);
    expect(height(at({ type: "dtm-4s" }))).toBe(ROW_H * 7);
    expect(height(at({ type: "dtm-4s", open: true }))).toBeGreaterThan(ROW_H * 12);
    // nothing to show for a type that is not known
    expect(height(at({ type: "later", open: true }))).toBe(ROW_H * 7);
  });

  it.each([undefined, { type: "" }, { type: "dtm-4s" }, { type: "dtm-4s", open: true }])(
    "finds the same cell it gives the box of: %o",
    (connector) => {
      const table = at(connector);
      const rows = [TITLE_ROW, HEAD_ROW, 0, 1, 2, 3, ...(connector ? [TYPE_ROW] : [])];
      for (const row of rows) {
        const rect = cellRect(table, row, 0)!;
        expect(cellAt(table, { x: rect.x + 3, y: rect.y + rect.h / 2 })).toEqual({ row, col: 0 });
      }
      const last = cellRect(table, 3, 0)!;
      expect(last.y + last.h).toBeCloseTo(table.y + height(table));
    },
  );

  it("has no Type line once it has no cavities to set", () => {
    const table = at({ type: "dtm-4s", open: true });
    table.head![0] = "Whatever";
    table.head![6] = "x";
    expect(height(table)).toBe(ROW_H * 6);
  });

  it("has no cell in the picture or under the arrow", () => {
    const table = at({ type: "dtm-4s", open: true });
    const line = cellRect(table, TYPE_ROW, 0)!;
    expect(cellAt(table, { x: line.x + line.w - 4, y: line.y + 5 })).toBeNull();
    expect(cellAt(table, { x: line.x + 20, y: line.y + line.h + 30 })).toBeNull();
  });

  it("knows the pin of a row and the row of a pin, and its net", () => {
    const table = at({ type: "dtm-4s" });
    table.rows[2]![1] = "24V";
    expect(pinAt(table, { pin: "3" })).toEqual({ cavity: "3", row: 2, net: "24V" });
    expect(pinAt(table, { row: 2 })).toMatchObject({ cavity: "3" });
    expect(pinAt(table, { row: HEAD_ROW })).toBeUndefined();
    expect(pinAt(table, { pin: "9" })).toBeUndefined();
    expect(pinAt(at(), { row: 2 })).toBeUndefined();
  });
});

describe("two tables of one connector", () => {
  it("does not cut the wires of the other one when a pin they share goes from this one", () => {
    const doc = wired();
    doc.tables.push({ ...tableOf(doc, "C1"), id: "tspare", title: "C1 spare", node: undefined, rows: [] });
    const spare = findTable(doc, "tspare")!;
    spare.rows = ["1", "4"].map((c) => [c, "", "", "", "", "", ""]);
    expect(pinsLost(doc, spare, connectorType("dtm-2s")!)).toEqual([]);
    setConnectorType(doc, "tspare", "dtm-2s");
    expect(tableOf(doc, "C2").rows[1]!.slice(5)).toEqual(["C1", "4"]);
  });
});

describe("a shield grounded to a pin", () => {
  it("is a use of the pin, and is left grounded to nothing when the pin goes", () => {
    const doc = star({ C1: blank("1", "2", "3") });
    doc.cables = [
      { name: "K", twisted: false, shielded: true, cores: 2, grounds: [{ end: "C1", to: "C1.3" }] },
    ];
    expect(lost(doc, "C1", "dtm-2s")).toEqual(["3"]);
    setConnectorType(doc, "tC1", "dtm-2s");
    expect(doc.cables[0]!.grounds).toEqual([{ end: "C1", to: "" }]);
  });
});

describe("pins the new type calls something else", () => {
  it("are matched in order, and only when none of the names is already one of the type's", () => {
    const doc = star({ C1: blank("1", "2"), C2: blank("1", "2", "3"), C3: blank("RED", "2") });
    const type = connectorType("powerpole-2")!;
    expect([...renamedPins(tableOf(doc, "C1"), type)!]).toEqual([
      ["1", "RED"],
      ["2", "BLK"],
    ]);
    expect(renamedPins(tableOf(doc, "C2"), type)).toBeNull();
    expect(renamedPins(tableOf(doc, "C3"), type)).toBeNull();
    expect(renamedPins(tableOf(doc, "C1"), connectorType("dtm-4s")!)).toBeNull();
  });

  it("go by the colour of the wire where the cavity has one", () => {
    const type = connectorType("powerpole-2")!;
    const names = (a: string, b: string): (string | undefined)[] => {
      const doc = star({
        C1: [
          { cav: "1", color: a },
          { cav: "2", color: b, to: "S1" },
        ],
      });
      const map = renamedPins(tableOf(doc, "C1"), type)!;
      return [map.get("1"), map.get("2")];
    };
    expect(names("black", "red")).toEqual(["BLK", "RED"]);
    expect(names("white", "red/black")).toEqual(["BLK", "RED"]);
    expect(names("black", "")).toEqual(["BLK", "RED"]);
    expect(names("red", "red")).toEqual(["RED", "BLK"]);
    expect(names("blue", "green")).toEqual(["RED", "BLK"]);
  });

  it("keep their wires at both ends, the net that starts there and the shield grounded there", () => {
    const doc = star(
      {
        C1: [
          { cav: "1", net: "24V", to: "C2", pin: "1" },
          { cav: "2", to: "C2", pin: "2" },
        ],
        C2: [
          { cav: "1", net: "24V", to: "C1", pin: "1" },
          { cav: "2", to: "C1", pin: "2" },
        ],
      },
      { nets: [{ name: "24V", color: "red", join: "separate", from: "C1.1" }] },
    );
    doc.cables = [
      { name: "K", twisted: false, shielded: true, cores: 2, grounds: [{ end: "C1", to: "C1.2" }] },
    ];
    setConnectorType(doc, "tC1", "powerpole-2", true);
    expect(tableOf(doc, "C1").rows.map((r) => [r[0], r[5], r[6]])).toEqual([
      ["RED", "C2", "1"],
      ["BLK", "C2", "2"],
    ]);
    expect(tableOf(doc, "C2").rows.map((r) => r.slice(5))).toEqual([
      ["C1", "RED"],
      ["C1", "BLK"],
    ]);
    expect(doc.nets![0]!.from).toBe("C1.RED");
    expect(doc.cables[0]!.grounds![0]!.to).toBe("C1.BLK");
  });
});

describe("finding a connector by its type", () => {
  it("finds the name and the part number, and never replaces in them", () => {
    const doc = star({ C1: blank("1") });
    setConnectorType(doc, "tC1", "dtm-4s");
    for (const query of ["DTM", "dtm06-4s"])
      expect(findAll(doc, query, DEFAULT_FIND_OPTIONS)).toEqual([{ kind: "type", table: "tC1" }]);
    replaceAll(doc, "DTM", "XXX", DEFAULT_FIND_OPTIONS);
    expect(tableOf(doc, "C1").connector).toEqual({ type: "dtm-4s" });
  });
});
