import { describe, expect, it } from "vitest";
import { writeCell } from "@/core/celledit";
import { canTrunks } from "@/core/canbus";
import { addCanNode, spliceCan } from "@/core/cansplice";
import { movePin } from "@/core/movepin";
import { normalizeDoc } from "@/core/normalize";
import { deleteConnector, disconnectWire, moveWireEnd } from "@/core/rewire";
import { routeWires, wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import {
  addLengthColumn,
  countNoteLengths,
  lengthRuns,
  setWireLength,
  setWireLengths,
  takeNoteLengths,
} from "@/core/wirelengths";
import { harnessBook } from "@/io/harnessbook";
import { t } from "@/i18n";
import { at, goes, star, type PinRow } from "./nethelpers";

const pins = (to: string): PinRow[] => [
  { cav: "1", to, pin: "1" },
  { cav: "2", to, pin: "2" },
];
const loose: PinRow[] = [{ cav: "1" }, { cav: "2" }];

/** A and B joined by two wires, a loose C, and nowhere measured on the branches. */
function pair(extra: Record<string, unknown> = {}): HarnessDoc {
  const doc = star({ A: pins("B"), B: pins("A"), C: loose }, extra, { A: "", B: "", C: "" });
  addLengthColumn(doc, "Length");
  return doc;
}
const len = (doc: HarnessDoc, name: string, row = 0): string => at(doc, name, row, "Length");
const lengths = (doc: HarnessDoc) => wireRowsWithLength(doc).map((w) => w.lengthMm);
const problems = (doc: HarnessDoc): string[] =>
  validateDoc(doc, (key) => key)
    .filter((i) => i.rule === "wire-lengths")
    .map((i) => `${i.severity} ${i.message}`);
const column = (doc: HarnessDoc, name: string): number =>
  doc.tables.find((x) => x.title === name)!.head!.indexOf("Length");

/** A store as the program has it, where every change settles the document. */
function store(doc: HarnessDoc): Store {
  const s = new Store();
  s.load(doc);
  return s;
}
const type = (s: Store, name: string, row: number, heading: string, value: string): void => {
  const table = s.doc.tables.find((x) => x.title === name)!;
  s.edit((doc) => void writeCell(doc, table.id, row, table.head!.indexOf(heading), value), "cell");
};

describe("the Length column", () => {
  it("is added once, after where the wire goes", () => {
    const doc = pair();
    expect(doc.tables[0]!.head!.slice(5)).toEqual(["To", "PIN", "Length"]);
    expect(addLengthColumn(doc, "Length")).toEqual([]);
    expect(addLengthColumn(normalizeDoc({}), "Length")).toEqual([]);
  });

  it("writes at both ends what is typed at one, changed or taken away", () => {
    const s = store(pair());
    type(s, "A", 0, "Length", "450");
    expect([len(s.doc, "A"), len(s.doc, "B")]).toEqual(["450", "450"]);
    type(s, "B", 0, "Length", "1.2 m");
    expect([len(s.doc, "A"), len(s.doc, "B")]).toEqual(["1.2 m", "1.2 m"]);
    expect(lengths(s.doc)).toEqual([1200, undefined]);
    type(s, "A", 0, "Length", "");
    expect([len(s.doc, "A"), len(s.doc, "B")]).toEqual(["", ""]);
    s.undo();
    expect([len(s.doc, "A"), len(s.doc, "B")]).toEqual(["1.2 m", "1.2 m"]);
    s.redo();
    expect(len(s.doc, "B")).toBe("");
  });

  it("fills an end that says nothing when a drawing is opened, and keeps two that disagree", () => {
    const doc = pair();
    doc.tables[0]!.rows[0]![column(doc, "A")] = "300";
    doc.tables[0]!.rows[1]![column(doc, "A")] = "100";
    doc.tables[1]!.rows[1]![column(doc, "B")] = "220";
    const s = store(doc);
    s.edit((d) => void (d.meta.title = "x"), "meta");
    expect(len(s.doc, "B")).toBe("300");
    expect([len(s.doc, "A", 1), len(s.doc, "B", 1)]).toEqual(["100", "220"]);
    expect(lengths(s.doc)).toEqual([300, undefined]);
    expect(problems(s.doc)).toEqual(["error validate.lengthMismatch"]);
  });

  it("takes 45 cm and 450 for the same, and tells what is no length", () => {
    const doc = pair();
    doc.tables[0]!.rows[0]![column(doc, "A")] = "45 cm";
    doc.tables[1]!.rows[0]![column(doc, "B")] = "450";
    expect(problems(doc)).toEqual([]);
    doc.tables[1]!.rows[0]![column(doc, "B")] = "ask Sam";
    expect(problems(doc)).toEqual(["warning validate.lengthUnread"]);
  });

  it("leaves a table that is not tracked alone", () => {
    const doc = pair();
    doc.tables[1]!.autoLink = false;
    const s = store(doc);
    type(s, "A", 0, "Length", "450");
    expect(len(s.doc, "B")).toBe("");
  });

  it("goes before the sum of the branches, which is used where nothing is written", () => {
    const doc = star({ A: pins("B"), B: pins("A") }, {}, { A: "100 mm", B: "200 mm" });
    expect(lengths(doc)).toEqual([300, 300]);
    addLengthColumn(doc, "Length");
    setWireLength(doc, ["B.1", "A.1"], "340");
    expect(lengths(doc)).toEqual([340, 300]);
    doc.tables[0]!.rows[1]![column(doc, "A")] = "310";
    doc.tables[1]!.rows[1]![column(doc, "B")] = "320";
    expect(lengths(doc)).toEqual([340, undefined]);
  });
});

describe("a length and its wire", () => {
  const measured = (): HarnessDoc => {
    const doc = pair();
    setWireLengths(
      doc,
      [
        ["A.1", "B.1"],
        ["A.2", "B.2"],
      ],
      "450",
    );
    return doc;
  };

  it("goes when the wire does", () => {
    const doc = measured();
    disconnectWire(doc, ["A.1", "B.1"]);
    expect([len(doc, "A"), len(doc, "B"), len(doc, "A", 1)]).toEqual(["", "", "450"]);
  });

  it("goes when the wire is sent to another connector", () => {
    const doc = measured();
    moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1");
    expect(goes(doc, "A")[0]).toBe("C.1");
    expect([len(doc, "A"), len(doc, "B"), len(doc, "C")]).toEqual(["", "", ""]);
    const s = store(measured());
    type(s, "A", 1, "To", "C");
    expect(len(s.doc, "A", 1)).toBe("");
  });

  it("stays when only the pin changes", () => {
    const s = store(measured());
    s.edit((doc) => void disconnectWire(doc, ["A.2", "B.2"]), "x");
    s.edit((doc) => void moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2"), "x");
    expect(goes(s.doc, "A")[0]).toBe("B.2");
    expect([len(s.doc, "A"), len(s.doc, "B", 1), len(s.doc, "B")]).toEqual(["450", "450", ""]);
    s.edit((doc) => void movePin(doc, "tA", "1", "2"), "x");
    expect(len(s.doc, "A", 1)).toBe("450");
  });

  it("is kept when it is typed before the wire is", () => {
    const s = store(pair());
    type(s, "C", 0, "Length", "80");
    type(s, "C", 0, "To", "S1");
    expect(len(s.doc, "C")).toBe("80");
  });

  it("is that of the whole trunk, so a CAN splice takes it away and joining again adds the pieces up", () => {
    const doc = star(
      {
        A: [
          { cav: "1", net: "CAN_H", to: "B", pin: "1" },
          { cav: "2", net: "CAN_L", to: "B", pin: "2" },
        ],
        B: [
          { cav: "1", net: "CAN_H", to: "A", pin: "1" },
          { cav: "2", net: "CAN_L", to: "A", pin: "2" },
        ],
        C: loose,
      },
      {},
      { A: "", B: "", C: "" },
    );
    addLengthColumn(doc, "Length");
    setWireLengths(
      doc,
      [
        ["A.1", "B.1"],
        ["A.2", "B.2"],
      ],
      "1000",
    );
    const cut = spliceCan(doc, t, { segment: "sA", share: 0.5, lengths: ["", ""] }, canTrunks(doc, "sA")[0]!);
    if (!cut.ok) throw new Error(cut.reason);
    expect([len(doc, "A"), len(doc, "B")]).toEqual(["", ""]);
    addCanNode(doc, t, cut.splice, { connector: "C", pins: { H: "1", L: "2" }, stub: "" });
    for (const c of ["H", "L"] as const) {
      const pin = c === "H" ? "1" : "2";
      expect(setWireLength(doc, [`A.${pin}`, `${cut.name}.${c}`], "400")).toBe(2);
      setWireLength(doc, [`B.${pin}`, `${cut.name}.${c}`], "600");
    }
    deleteConnector(doc, cut.name, cut.splice);
    expect(goes(doc, "A")).toEqual(["B.1", "B.2"]);
    expect([len(doc, "A"), len(doc, "B", 1)]).toEqual(["1000", "1000"]);
  });
});

describe("runs", () => {
  it("puts the wires between two places on one line", () => {
    const doc = pair();
    expect(lengthRuns(routeWires(doc))).toMatchObject([
      { ends: ["A", "B"], lengthMm: null, mixed: false, missing: 2 },
    ]);
    setWireLength(doc, ["A.1", "B.1"], "450");
    expect(lengthRuns(routeWires(doc))[0]).toMatchObject({ lengthMm: null, mixed: false, missing: 1 });
    setWireLength(doc, ["A.2", "B.2"], "460");
    expect(lengthRuns(routeWires(doc))[0]).toMatchObject({ lengthMm: null, mixed: true, missing: 0 });
    setWireLength(doc, ["A.2", "B.2"], "450");
    expect(lengthRuns(routeWires(doc))[0]).toMatchObject({ lengthMm: 450, mixed: false, missing: 0 });
    expect(lengthRuns([])).toEqual([]);
  });

  it("writes nothing for a wire that is not there", () => {
    expect(setWireLength(pair(), ["A.1", "C.1"], "5")).toBe(0);
    expect(setWireLength(normalizeDoc({}), ["A.1", "C.1"], "5")).toBe(0);
  });
});

describe("lengths kept in the notes", () => {
  function noted(): HarnessDoc {
    const doc = star(
      { A: [...pins("B"), { cav: "3", to: "S1" }, { cav: "4" }], B: pins("A") },
      {},
      { A: "", B: "" },
    );
    doc.nodes.push({ id: "s", x: 5, y: 5, kind: "connector", name: "S1", style: "splice", refs: "" });
    const notes = { A: ["450", "1200 (ORG 1400)", "970", "203"], B: ["450, pin to check", "2 wires"] };
    for (const [name, texts] of Object.entries(notes)) {
      const table = doc.tables.find((x) => x.title === name)!;
      table.head!.push("Notes");
      table.rows.forEach((row, i) => row.push(texts[i]!));
    }
    return doc;
  }

  it("moves those of wires, and leaves words, loose pins and whole runs through a splice", () => {
    const doc = noted();
    expect(countNoteLengths(doc)).toBe(3);
    addLengthColumn(doc, "Length");
    expect(takeNoteLengths(doc)).toBe(3);
    expect(doc.tables[0]!.rows.map((_, i) => [len(doc, "A", i), at(doc, "A", i, "Notes")])).toEqual([
      ["450", ""],
      ["1200", "(ORG 1400)"],
      ["", "970"],
      ["", "203"],
    ]);
    expect([len(doc, "B"), at(doc, "B", 0, "Notes")]).toEqual(["450", "pin to check"]);
    expect([len(doc, "B", 1), at(doc, "B", 1, "Notes")]).toEqual(["", "2 wires"]);
    expect(countNoteLengths(doc)).toBe(0);
    expect(takeNoteLengths(doc)).toBe(0);
  });

  it("exports the column as it is, with the notes as notes", () => {
    const doc = noted();
    addLengthColumn(doc, "Length");
    takeNoteLengths(doc);
    const book = harnessBook(doc, t, { diagram: undefined, faces: new Map() });
    const rows = (name: string): string[][] =>
      book.find((s) => s.name === name)!.rows.map((r) => r.map((c) => String(c?.value ?? "")));
    expect(rows("A").at(-3)).toEqual(expect.arrayContaining(["1200", "(ORG 1400)"]));
    const list = rows(t("table.title.wirelist"));
    const col = list[0]!.indexOf(t("book.length"));
    expect(list.slice(1).map((r) => r[col])).toEqual(["450 mm", "1.2 m", ""]);
  });
});
