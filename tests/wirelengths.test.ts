import { describe, expect, it } from "vitest";
import { addCableColumn, cableStates, setWireCable } from "@/core/cables";
import { canTrunks, spliceCan } from "@/core/cansplice";
import { cell, tableColumns } from "@/core/cavity";
import { writeCell } from "@/core/celledit";
import { cavityTable } from "@/core/factories";
import { DEFAULT_FIND_OPTIONS, replaceAll } from "@/core/find";
import { movePin } from "@/core/movepin";
import { connectNet } from "@/core/netconnect";
import { normalizeDoc } from "@/core/normalize";
import {
  clearRow,
  connectViaSplice,
  deleteConnector,
  deleteFromSheet,
  disconnectWire,
  moveWireEnd,
} from "@/core/rewire";
import { routeWires, wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import { importTableRows } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { addLengthColumn, moveNotesToLength } from "@/core/wirelengths";
import { t } from "@/i18n";

type Row = [cav: string, net: string, to: string, pin: string, length?: string, notes?: string];

/** A, B and C round a splice S1, a metre from A to B when `len` is given, with a pin-out each. */
function drawing(pins: Record<string, Row[]>, len = "", head = "Length (mm)"): HarnessDoc {
  const names = ["A", "B", "C"];
  return normalizeDoc({
    nodes: [
      ...names.map((name, i) => ({ id: `n${name}`, x: i * 500, y: i % 2, kind: "connector", name })),
      { id: "nS", x: 200, y: 200, kind: "connector", name: "S1", style: "splice" },
    ],
    segments: [
      { id: "ab", a: "nA", b: "nB", len },
      { id: "bc", a: "nB", b: "nC", len: "" },
      { id: "as", a: "nA", b: "nS", len: "" },
    ],
    tables: names.map((name) => ({
      id: `t${name}`,
      kind: "table",
      title: name,
      node: `n${name}`,
      head: ["Cavity", "Net", "To", "PIN", ...(head ? [head] : []), "Notes"],
      rows: (pins[name] ?? []).map(([cav, net, to, pin, length = "", notes = ""]) => [
        cav,
        net,
        to,
        pin,
        ...(head ? [length] : []),
        notes,
      ]),
    })),
  });
}
const wired = (a = "", b = a, len = ""): HarnessDoc =>
  drawing({ A: [["1", "", "B", "1", a]], B: [["1", "", "A", "1", b]], C: [["1", "", "", ""]] }, len);

const lengthAt = (doc: HarnessDoc, name: string, row = 0): string => {
  const table = doc.tables.find((x) => x.title === name)!;
  return cell(table.rows[row], tableColumns(table).length);
};
const notesAt = (doc: HarnessDoc, name: string, row = 0): string => {
  const table = doc.tables.find((x) => x.title === name)!;
  return cell(table.rows[row], table.head!.indexOf("Notes"));
};
const cutTo = (doc: HarnessDoc) => wireRowsWithLength(doc).map((w) => w.lengthMm);
const problems = (doc: HarnessDoc): string[] =>
  validateDoc(doc, (key) => key)
    .filter((i) => i.rule === "wire-lengths")
    .map((i) => i.message);
const LENGTH = 4;
const typeLength = (doc: HarnessDoc, name: string, row: number, value: string) => {
  const table = doc.tables.find((x) => x.title === name)!;
  return writeCell(doc, table.id, row, tableColumns(table).length!, value);
};

describe("the length of a wire", () => {
  it("is a column of every new connector", () => {
    expect(tableColumns(cavityTable(t, 0, 0)).length).toBeDefined();
    expect(tableColumns(cavityTable(t, 0, 0))).toMatchObject({ dest: 5, destPin: 6 });
  });

  it("is what was typed, and never what the branches come to", () => {
    expect(cutTo(wired("970", "970", "1000 mm"))).toEqual([970]);
    expect(cutTo(wired("", "", "1000 mm"))).toEqual([undefined]);
    expect(routeWires(wired("", "", "1000 mm"))[0]!.branchMm).toBe(1000);
    expect(cutTo(wired("1.2 m"))).toEqual([1200]);
    expect(cutTo(wired())).toEqual([undefined]);
  });

  it("is known for a wire whose connectors have no branch between them", () => {
    const doc = wired("970");
    doc.segments = [];
    expect(cutTo(doc)).toEqual([970]);
  });

  it("may be written at either end", () => {
    expect(cutTo(wired("", "970"))).toEqual([970]);
    expect(cutTo(wired("970", ""))).toEqual([970]);
  });

  it("is unknown when the two ends disagree, and the check says so", () => {
    const doc = wired("970", "790", "1000 mm");
    expect(cutTo(doc)).toEqual([undefined]);
    expect(problems(doc)).toEqual(["validate.lengthEnds"]);
    expect(problems(wired("1.2 m", "1200"))).toEqual([]);
  });

  it("is written at both ends as it is typed, changed and taken out", () => {
    const doc = wired();
    writeCell(doc, "tA", 0, LENGTH, "970");
    expect(lengthAt(doc, "B")).toBe("970");
    writeCell(doc, "tB", 0, LENGTH, "800");
    expect(lengthAt(doc, "A")).toBe("800");
    writeCell(doc, "tA", 0, LENGTH, "");
    expect([lengthAt(doc, "A"), lengthAt(doc, "B")]).toEqual(["", ""]);
    expect(cutTo(doc)).toEqual([undefined]);
  });

  it("is written whole at both ends, however it gets into the table, and is one step to undo", () => {
    const store = new Store();
    store.load(wired());
    const type = (value: string) => store.edit((doc) => void typeLength(doc, "A", 0, value));
    type("970.5");
    expect([lengthAt(store.doc, "A"), lengthAt(store.doc, "B")]).toEqual(["971", "971"]);
    type("1,200");
    expect([lengthAt(store.doc, "A"), lengthAt(store.doc, "B")]).toEqual(["1200", "1200"]);
    // the same length typed another way is no change
    type("1199.5");
    store.undo();
    expect([lengthAt(store.doc, "A"), lengthAt(store.doc, "B")]).toEqual(["971", "971"]);

    const replaced = wired("971");
    replaceAll(replaced, "971", "1,199.5", DEFAULT_FIND_OPTIONS);
    expect([lengthAt(replaced, "A"), lengthAt(replaced, "B"), cutTo(replaced)]).toEqual([
      "1200",
      "1200",
      [1200],
    ]);

    const imported = wired();
    importTableRows(imported, "tA", [imported.tables[0]!.head!, ["1", "", "B", "1", "970.5", "1,200"]]);
    expect(imported.tables[0]!.rows[0]).toEqual(["1", "", "B", "1", "971", "1,200"]);
    expect(cutTo(imported)).toEqual([971]);
  });

  it("goes to both ends when it was typed before the wire was made, on either side", () => {
    for (const [a, b] of [
      ["970", ""],
      ["", "970"],
    ] as const) {
      const doc = drawing({ A: [["1", "", "", "", a]], B: [["1", "", "", "", b]] });
      writeCell(doc, "tA", 0, 2, "B");
      writeCell(doc, "tA", 0, 3, "1");
      expect([lengthAt(doc, "A"), lengthAt(doc, "B")]).toEqual(["970", "970"]);
    }
  });

  it("goes as far as the splice for a wire to one", () => {
    const doc = drawing({ A: [["1", "", "S1", "", "150"]], B: [["1", "", "S1", "", "400"]] });
    expect(cutTo(doc)).toEqual([150, 400]);
  });
});

describe("the check of lengths", () => {
  it("says nothing of the branches, which are not what a wire is cut to", () => {
    for (const len of ["1000 mm", "970 mm", "", "tbd"])
      expect(problems(wired("970", "970", len))).toEqual([]);
  });

  it("warns about text that is no length, and leaves the wire without one", () => {
    const doc = wired("TBD", "TBD", "1000 mm");
    expect(cutTo(doc)).toEqual([undefined]);
    expect(problems(doc)).toEqual(["validate.lengthText"]);
    expect(problems(wired("-", "-"))).toEqual([]);
  });
});

describe("a length that is no longer true", () => {
  it("stays when the wire goes to another pin of the same connector", () => {
    const doc = drawing({
      A: [["1", "", "B", "1", "970"]],
      B: [
        ["1", "", "A", "1", "970"],
        ["2", "", "", ""],
      ],
    });
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2").ok).toBe(true);
    expect([lengthAt(doc, "A"), lengthAt(doc, "B"), lengthAt(doc, "B", 1)]).toEqual(["970", "", "970"]);
  });

  it("goes along when a pin is moved", () => {
    const doc = drawing({
      A: [
        ["1", "", "B", "1", "970"],
        ["2", "", "", ""],
      ],
      B: [["1", "", "A", "1", "970"]],
    });
    movePin(doc, "tA", "1", "2");
    expect(cutTo(doc)).toEqual([970]);
    expect(problems(doc)).toEqual([]);
  });

  it("goes when the wire is dragged to another connector", () => {
    const doc = wired("970");
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1").ok).toBe(true);
    expect(["A", "B", "C"].map((n) => lengthAt(doc, n))).toEqual(["", "", ""]);
  });

  it("goes when another connector is typed as where it goes, and says so", () => {
    const doc = wired("970");
    expect(writeCell(doc, "tA", 0, 2, "C").unmeasured).toBe(true);
    expect(lengthAt(doc, "A")).toBe("");
    const same = wired("970");
    expect(writeCell(same, "tA", 0, 3, "2").unmeasured).toBeUndefined();
    expect(lengthAt(same, "A")).toBe("970");
  });

  it("goes when the wire is taken out, by hand or with its connector or its splice", () => {
    const cut = wired("970");
    disconnectWire(cut, ["A.1", "B.1"]);
    const row = wired("970");
    clearRow(row, "tA", 0);
    const gone = wired("970");
    deleteConnector(gone, "B", "nB");
    const spliced = drawing({ A: [["1", "", "S1", "", "150"]] });
    deleteFromSheet(spliced, "node", "nS");
    expect([cut, row, gone, spliced].map((d) => lengthAt(d, "A"))).toEqual(["", "", "", ""]);
    expect([cut, row].map((d) => lengthAt(d, "B"))).toEqual(["", ""]);
  });

  it("goes when the wire is cut by a splice", () => {
    const doc = wired("970");
    expect(connectViaSplice(doc, { kind: "move", ends: ["A.1", "B.1"], moving: 1 }, "C.1").ok).toBe(true);
    expect(wireRowsWithLength(doc).every((w) => w.typedMm === undefined)).toBe(true);
  });

  it("goes when a net is wired afresh", () => {
    const doc = drawing({
      A: [["1", "N", "B", "1", "970"]],
      B: [["1", "N", "A", "1", "970"]],
      C: [["1", "N", "", ""]],
    });
    doc.nets = [{ name: "N", color: "red", join: "splice" }];
    expect(connectNet(doc, "N", true).added).toBe(3);
    expect(wireRowsWithLength(doc).some((w) => w.typedMm !== undefined)).toBe(false);
  });

  it("does not give a second wire of a pin the length of the first", () => {
    const doc = drawing({
      A: [["1", "N", "B", "1", "970"]],
      B: [["1", "N", "A", "1", "970"]],
      C: [["1", "N", "", ""]],
    });
    doc.nets = [{ name: "N", color: "red", join: "daisy", order: ["A", "B", "C"] }];
    connectNet(doc, "N");
    expect(cutTo(doc)).toEqual([970, undefined]);
  });
});

describe("a CAN pair with a length", () => {
  const pair = (): HarnessDoc => {
    const doc = drawing(
      {
        A: [
          ["1", "CAN_H", "B", "1", "970"],
          ["2", "CAN_L", "B", "2", "970"],
        ],
        B: [
          ["1", "CAN_H", "A", "1", "970"],
          ["2", "CAN_L", "A", "2", "970"],
        ],
      },
      "1000 mm",
    );
    doc.nets = ["CAN_H", "CAN_L"].map((name) => ({ name, color: "", join: "splice" }));
    return doc;
  };
  const cut = (doc: HarnessDoc) =>
    spliceCan(doc, t, { segment: "ab", share: 0.4, lengths: ["400 mm", "600 mm"] }, canTrunks(doc, "ab")[0]!);

  it("loses it where it is spliced, and each piece waits for its own", () => {
    const doc = pair();
    expect(cut(doc)).toMatchObject({ ok: true, unmeasured: true });
    expect(cutTo(doc)).toEqual([undefined, undefined, undefined, undefined]);
    expect(doc.segments.map((s) => s.len)).toEqual(expect.arrayContaining(["400 mm", "600 mm"]));
    expect(problems(doc)).toEqual([]);
  });

  it("is as long as its pieces when the splice is taken out, and unknown when one was not measured", () => {
    for (const [near, far, whole] of [
      ["410", "590", 1000],
      ["410", "", undefined],
    ] as const) {
      const doc = pair();
      const out = cut(doc);
      if (!out.ok) throw new Error(out.reason);
      const typed = (name: string, value: string): void => {
        for (const row of [0, 1]) typeLength(doc, name, row, value);
      };
      typed("A", near);
      typed("B", far);
      deleteFromSheet(doc, "node", out.splice);
      expect(wireRowsWithLength(doc).map((w) => w.typedMm)).toEqual([whole, whole]);
    }
  });

  it("is a cable cut to the length of the one wire that has one, and to none if they differ", () => {
    const doc = pair();
    addCableColumn(doc, "Cable");
    for (const pin of ["1", "2"]) setWireCable(doc, [`A.${pin}`, `B.${pin}`], "CAN1", "twisted");
    expect(cableStates(doc)[0]!.lengthMm).toBe(970);
    typeLength(doc, "A", 1, "");
    expect(cableStates(doc)[0]!.lengthMm).toBe(970);
    typeLength(doc, "A", 1, "500");
    expect(cableStates(doc)[0]!.lengthMm).toBeNull();
    expect(problems(doc)).toContain("validate.lengthCable");
  });
});

describe("lengths that were kept in Notes", () => {
  const old = (pins: Record<string, Row[]>): HarnessDoc => drawing(pins, "", "");

  it("move to a new column, at both ends of the wire", () => {
    const doc = old({
      A: [
        ["1", "", "B", "1", "", "970"],
        ["2", "", "B", "2", "", "keep this"],
        ["3", "", "", "", "", "12"],
      ],
      B: [
        ["1", "", "A", "1"],
        ["2", "", "A", "2"],
      ],
    });
    expect(moveNotesToLength(doc)).toEqual({ moved: 1, spliced: 0, differ: 0, unclear: 0 });
    expect([lengthAt(doc, "A"), lengthAt(doc, "B")]).toEqual(["970", "970"]);
    expect([0, 1, 2].map((r) => notesAt(doc, "A", r))).toEqual(["", "keep this", "12"]);
    expect(doc.tables.every((x) => tableColumns(x).length !== undefined)).toBe(true);
    expect(cutTo(doc)).toEqual([970, undefined]);
  });

  it("stay there for a wire to a splice, which was the whole run", () => {
    const doc = old({ A: [["1", "", "S1", "", "", "970"]], B: [["2", "", "C", "1", "", "300 mm"]] });
    expect(moveNotesToLength(doc)).toEqual({ moved: 1, spliced: 1, differ: 0, unclear: 0 });
    expect([lengthAt(doc, "A"), notesAt(doc, "A")]).toEqual(["", "970"]);
  });

  it("stay there when the two ends of a wire disagree", () => {
    const doc = old({
      A: [["1", "", "B", "1", "", "970"]],
      B: [
        ["1", "", "A", "1", "", "790"],
        ["2", "", "C", "1", "", "50"],
      ],
    });
    expect(moveNotesToLength(doc)).toEqual({ moved: 1, spliced: 0, differ: 1, unclear: 0 });
    expect([notesAt(doc, "A"), notesAt(doc, "B"), lengthAt(doc, "A")]).toEqual(["970", "790", ""]);
  });

  it("leave a drawing without any as it is", () => {
    const doc = old({ A: [["1", "", "B", "1", "", "see note 3"]] });
    const before = JSON.stringify(doc);
    expect(moveNotesToLength(doc)).toBeNull();
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("move once as the drawing is opened, and a number written in Notes later stays", () => {
    const store = new Store();
    const told: unknown[] = [];
    store.on("load", ({ lengths }) => told.push(lengths?.moved));
    store.load(old({ A: [["1", "", "B", "1", "", "970"]] }));
    store.edit((doc) => {
      const table = doc.tables.find((x) => x.title === "A")!;
      table.rows[0]![table.head!.indexOf("Notes")] = "7";
    });
    store.load(JSON.parse(JSON.stringify(store.doc)));
    expect(told).toEqual([1, undefined]);
    expect([lengthAt(store.doc, "A"), notesAt(store.doc, "A")]).toEqual(["970", "7"]);
  });
});

it("adds the column to the tables that have none, and only to those", () => {
  const doc = drawing({ A: [["1", "", "B", "1"]] }, "", "");
  expect(addLengthColumn(doc, () => "Length")).toEqual(["tA", "tB", "tC"]);
  expect(addLengthColumn(doc, () => "Length")).toEqual([]);
  expect(routeWires(doc)).toHaveLength(1);
});
