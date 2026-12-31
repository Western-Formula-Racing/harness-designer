/** One wire, one length: on every sheet of the workbook, in its picture of the drawing, and in the wire list. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { canTrunks, spliceCan } from "@/core/cansplice";
import { cell, tableColumns } from "@/core/cavity";
import { writeCell } from "@/core/celledit";
import { routedWireList } from "@/core/factories";
import { normalizeDoc } from "@/core/normalize";
import { deleteFromSheet } from "@/core/rewire";
import { branchLengthMm, wireRowsWithLength } from "@/core/routing";
import { drawnTarget } from "@/core/scale";
import { halfLength } from "@/core/spliceplace";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { moveNotesToLength, sameLength } from "@/core/wirelengths";
import { parseCsv, wireListCsv, wireListRows } from "@/core/wirelist";
import { t } from "@/i18n";
import { exportXlsxFile } from "@/io/exporters";
import { harnessBook, lengthsAsListed, sizeLast } from "@/io/harnessbook";
import type { Sheet } from "@/io/xlsx";
import { ROW_H } from "@/render/tables";
import { FakeElement, fakeDocument } from "./fakedom";

const made = vi.hoisted(() => ({ sheets: [] as unknown[] }));
vi.mock("@/io/xlsx", async (original) => {
  const real = await original<typeof import("@/io/xlsx")>();
  return {
    ...real,
    writeXlsx: (sheets: readonly Sheet[]) => {
      made.sheets = [...sheets];
      return real.writeXlsx(sheets);
    },
  };
});
vi.mock("@/io/file", async (original) => ({
  ...(await original<typeof import("@/io/file")>()),
  downloadBlob: () => {},
}));

const HEAD = ["Cavity", "Cable", "AWG", "Length (mm)", "To", "PIN"];
type Row = [pin: string, length: string, to?: string, cable?: string];

/** A and B, pin to pin unless a row says otherwise, a splice S1, and G1 with no table. */
function drawing(a: Row[], b: Row[] = [], head = HEAD): HarnessDoc {
  const rows = (own: Row[], other: string): string[][] =>
    own.map(([pin, length, to = other, cable = ""]) => [
      pin,
      cable,
      "22",
      length,
      to,
      to === other ? pin : "",
    ]);
  return normalizeDoc({
    cables: ["C1", "C2"].map((name) => ({ name, cores: 2 })),
    nodes: [
      { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
      { id: "b", x: 900, y: 0, kind: "connector", name: "B" },
      { id: "s", x: 400, y: 300, kind: "connector", name: "S1", style: "splice" },
      { id: "g", x: 0, y: 600, kind: "connector", name: "G1" },
    ],
    // the branches say something else, so that nothing here can come from them
    segments: [{ id: "ab", a: "a", b: "b", len: "5000 mm" }],
    tables: [
      { id: "tA", x: 0, y: 700, kind: "table", node: "a", title: "A", head, rows: rows(a, "B") },
      { id: "tB", x: 900, y: 700, kind: "table", node: "b", title: "B", head, rows: rows(b, "A") },
    ],
  });
}
const both = (length: string): HarnessDoc => drawing([["1", length]], [["1", length]]);

type Value = string | number;
const book = (doc: HarnessDoc): Sheet[] => harnessBook(doc, t, { diagram: undefined, faces: new Map() });
const named = (sheets: Sheet[], name: string): Value[][] =>
  sheets.find((s) => s.name === name)!.rows.map((row) => row.map((c) => c?.value ?? ""));
/** The column under a heading, from the first row that has it. */
const under = (rows: Value[][], heading: string): Value[] => {
  const at = rows.findIndex((r) => r.includes(heading));
  return rows.slice(at + 1).map((r) => r[rows[at]!.indexOf(heading)]!);
};
const onSheet = (doc: HarnessDoc, name: string): Value[] => under(named(book(doc), name), "Length (mm)");
const listed = (doc: HarnessDoc): Value[] =>
  under(named(book(doc), t("table.title.wirelist")), t("table.head.wireLength"));
const cutTo = (doc: HarnessDoc) => wireRowsWithLength(doc).map((w) => w.lengthMm);

describe("a comma and a point in a length", () => {
  it.each([
    ["1,200", 1200],
    ["1,200 mm", 1200],
    ["12,000", 12000],
    ["1.200", 2],
    ["970.5", 971],
  ])("are that of the thousands and that of the decimals: %s is %i mm in every list", (length, mm) => {
    const doc = both(length);
    expect(cutTo(doc)).toEqual([mm]);
    expect(validateDoc(doc, (key) => key).filter((i) => i.rule === "wire-lengths")).toEqual([]);
    expect(onSheet(doc, "A")).toEqual([mm]);
    expect(listed(doc)).toEqual([mm]);
  });

  it.each(["0,500", "1200,500", "1,200,000", "1.200,5"])(
    "are no length where they are neither: %s",
    (length) => {
      const doc = both(length);
      expect(cutTo(doc)).toEqual([undefined]);
      const issues = validateDoc(doc, (key, vars) => `${key} ${String(vars?.["text"])}`);
      expect(issues.filter((i) => i.rule === "wire-lengths").map((i) => i.message)).toEqual([
        `validate.lengthText ${length}`,
      ]);
      // seen on the connector, as it was typed, and nowhere that wires are cut from
      expect(onSheet(doc, "A")).toEqual([length]);
      expect(listed(doc)).toEqual([""]);
    },
  );

  it("are read the same in Notes, where a number under 10 stays", () => {
    const head = HEAD.map((h) => (h === "Length (mm)" ? "Notes" : h));
    const doc = drawing(
      [
        ["1", "1,200"],
        ["2", "970.5"],
        ["3", "1.200"],
      ],
      [],
      head,
    );
    expect(moveNotesToLength(doc)).toMatchObject({ moved: 2, unclear: 1 });
    const { rows, head: headings } = doc.tables[0]!;
    expect(rows.map((row) => row[headings!.indexOf("Notes")])).toEqual(["", "", "1.200"]);
    expect(rows.map((row) => cell(row, tableColumns(doc.tables[0]!).length))).toEqual(["1200", "971", ""]);
    expect(cutTo(doc)).toEqual([1200, 971, undefined]);
    expect(["1.2", "1200"].map((mm) => sameLength("1,200", mm))).toEqual([false, true]);
    expect(sameLength("1.200 m", "1200")).toBe(true);
  });

  it("are read before the two pieces are added when a CAN splice is taken out", () => {
    for (const [near, whole] of [
      ["1,200", 1701],
      ["1200.25", 1702],
      ["0,500", undefined],
    ] as const) {
      const doc = drawing(
        [
          ["1", ""],
          ["2", ""],
        ],
        [
          ["1", ""],
          ["2", ""],
        ],
        ["Cavity", "Net", "AWG", "Length (mm)", "To", "PIN"],
      );
      for (const table of doc.tables) table.rows.forEach((row, i) => (row[1] = ["CAN_H", "CAN_L"][i]!));
      doc.nets = ["CAN_H", "CAN_L"].map((name) => ({ name, color: "", join: "splice" }));
      const out = spliceCan(
        doc,
        t,
        { segment: "ab", share: 0.5, lengths: ["", ""] },
        canTrunks(doc, "ab")[0]!,
      );
      if (!out.ok) throw new Error(out.reason);
      for (const [i, value] of [near, "500.5"].entries()) {
        const table = doc.tables[i]!;
        for (const row of [0, 1]) writeCell(doc, table.id, row, tableColumns(table).length!, value);
      }
      deleteFromSheet(doc, "node", out.splice);
      expect(cutTo(doc)).toEqual([whole, whole]);
    }
  });

  it("are both that of the decimals in a branch, which the program divides that far itself", () => {
    const doc = drawing([]);
    const branch = doc.segments[0]!;
    branch.len = "195 mm";
    for (let times = 0; times < 3; times++) branch.len = halfLength(branch.len);
    expect(branch.len).toBe("24.375 mm");
    expect(halfLength("48,75 mm")).toBe("24,375 mm");
    expect(branchLengthMm(doc, { ...branch, len: "24,375 mm" })).toBe(24.375);
    doc.scale = { on: true, mmPerSquare: 5 };
    const opened = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(branchLengthMm(opened, opened.segments[0])).toBe(24.375);
    expect(drawnTarget(opened, opened.segments[0]!)).toEqual({ length: 97.5, short: false });
  });
});

describe("lengths under a heading in millimetres", () => {
  const doc = drawing(
    [
      ["1", "1.2 m"],
      ["2", "38 in"],
      ["3", "TBD"],
      ["4", "0.5 m", ""],
    ],
    [
      ["1", "1.2 m"],
      ["2", "38 in"],
      ["3", "TBD"],
    ],
  );

  it("are millimetres on the sheet of a connector and on the one with every pin table", () => {
    expect(onSheet(doc, "A")).toEqual([1200, 966, "TBD", 500]);
    expect(under(named(book(doc), t("book.all")), "Length (mm)").slice(0, 3)).toEqual([1200, 966, "TBD"]);
    expect(listed(doc)).toEqual([1200, 966, ""]);
  });

  it("are not left under a heading that says no unit", () => {
    for (const [plain, unit] of [
      ["Length", "Length (mm)"],
      ["Lunghezza", "Lunghezza (mm)"],
    ] as const) {
      const old = drawing(
        [["1", "38 in"]],
        [],
        HEAD.map((h) => (h === "Length (mm)" ? plain : h)),
      );
      expect(under(named(book(old), "A"), unit)).toEqual([966]);
    }
  });
});

describe("part of a millimetre", () => {
  const doc = drawing([
    ["1", "1234.5"],
    ["2", "1234.6 mm"],
    ["3", "2 km"],
    ["4", "1000.5", "S1"],
    ["5", "1200.5", "G1"],
    ["6", "2500.4", "B", "C1"],
    ["7", "2500.4", "B", "C1"],
  ]);
  const inCable = t("wirelist.inCable", { name: "C1" });

  it("is rounded up in the workbook, whose lengths are whole numbers", () => {
    expect(listed(doc)).toEqual([1235, 1235, 2_000_000, 1001, 1201, 2501, inCable, inCable]);
    expect(onSheet(doc, "A")).toEqual([1235, 1235, 2_000_000, 1001, 1201, 2501, 2501]);
    expect(under(named(book(doc), t("book.splices")), t("table.head.wireLength"))).toEqual([1001]);
    expect(under(named(book(doc), "G1"), t("table.head.wireLength"))).toEqual([1201]);
  });

  it("is rounded up in the CSV and in the list on the sheet as well", () => {
    const { wires, headings, cables } = routedWireList(t, doc);
    const lengths = (rows: string[][]): string[] => rows.map((row) => row[6]!);
    const written = ["1.235 m", "1.235 m", "2000 m", "1.001 m", "1.201 m", "2.501 m", inCable, inCable];
    expect(lengths(wireListRows(wires, cables))).toEqual(written);
    expect(lengths(parseCsv(wireListCsv(wires, headings, cables)))).toEqual([
      t("table.head.length"),
      ...written,
    ]);
    const whole = routedWireList(
      t,
      drawing([
        ["1", "1235"],
        ["2", "970"],
        ["3", "965.2"],
        ["4", "1500"],
      ]),
    );
    expect(wireListCsv(whole.wires, whole.headings).split("\r\n").slice(1)).toEqual([
      "1;A.1;B.1;;;22 AWG;1.235 m",
      "2;A.2;B.2;;;22 AWG;970 mm",
      "3;A.3;B.3;;;22 AWG;966 mm",
      "4;A.4;B.4;;;22 AWG;1.5 m",
    ]);
  });
});

describe("the picture, the pin sheets and the wire list", () => {
  /** Everything in the picture of the drawing, as it was when the picture was taken. */
  let picture: FakeElement[] = [];

  beforeEach(() => {
    const element = (tag: string): FakeElement => {
      const node = Object.assign(new FakeElement(tag), {
        getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600 }),
        getContext: () => ({
          fillRect: () => {},
          drawImage: () => {},
          measureText: (text: string) => ({ width: text.length * 6 }),
        }),
        toBlob: (done: (blob: Blob) => void) => done(new Blob(["png"])),
      });
      Object.defineProperty(node, "innerHTML", { get: () => ((picture = node.all()), "") });
      return node;
    };
    vi.stubGlobal("document", {
      ...fakeDocument,
      documentElement: {},
      createElement: element,
      createElementNS: (_ns: string, tag: string) => element(tag),
    });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal(
      "Image",
      class {
        onload = (): void => {};
        set src(_: string) {
          queueMicrotask(() => this.onload());
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  /** What a cell of a table says in the picture; row -1 is the headings. */
  const drawn = (table: string, row: number, col: number): string => {
    const num = (e: FakeElement, name: string): number => Number(e.attrs[name]);
    const group = picture.find((e) => e.tag === "g" && e.attrs["data-id"] === table)!;
    const box = group.children.find(
      (e) => e.tag === "rect" && e.attrs["data-row"] === `${row}` && e.attrs["data-col"] === `${col}`,
    )!;
    const [x, y] = [num(box, "x"), num(box, "y")];
    return group.children
      .filter((e) => e.tag === "text" && num(e, "x") >= x && num(e, "x") < x + num(box, "width"))
      .filter((e) => num(e, "y") > y && num(e, "y") <= y + ROW_H)
      .map((e) => e.textContent)
      .join("");
  };

  async function exported(doc: HarnessDoc): Promise<Sheet[]> {
    const errors: string[] = [];
    const toast = { show: () => {}, error: (message: string) => errors.push(message) };
    await exportXlsxFile({ doc, t, toast } as unknown as AppContext);
    expect(errors).toEqual([]);
    return made.sheets as Sheet[];
  }

  /** The length the wire list gives a pin, which for a wire in a cable is on the line of the cable. */
  function inList(sheets: Sheet[], pin: string): Value | undefined {
    const [head, ...rows] = named(sheets, t("table.title.wirelist"));
    const at = (row: Value[], key: string): Value => row[head!.indexOf(t(key))] ?? "";
    const wire = rows.find((r) => at(r, "table.head.from") === pin || at(r, "table.head.to") === pin);
    if (!wire) return undefined;
    const cable = at(wire, "table.head.cable");
    if (!cable) return at(wire, "table.head.wireLength");
    expect(at(wire, "table.head.wireLength")).toBe(t("wirelist.inCable", { name: String(cable) }));
    // the line of a cable is the one above its wires
    return at(
      rows.find((r) => at(r, "table.head.cable") === cable)!,
      "table.head.wireLength",
    );
  }

  const CASES: [what: string, a: Row, b: Row | undefined, says: Value, list: Value | undefined][] = [
    ["typed in metres", ["1", "1.2 m"], ["1", "1200"], 1200, 1200],
    ["typed in inches", ["2", "38 in"], ["2", "38 in"], 966, 966],
    ["typed with a tenth", ["3", "1234.5"], ["3", "1234.5"], 1235, 1235],
    ["typed at one end", ["4", "970"], ["4", ""], 970, 970],
    ["blank", ["5", ""], ["5", ""], "", ""],
    ["no length yet", ["6", "TBD"], ["6", "TBD"], "TBD", ""],
    ["no length yet at one end", ["7", "TBD"], ["7", "500"], 500, 500],
    ["typed with a comma", ["8", "1,200"], ["8", "1,200"], 1200, 1200],
    ["typed with a comma that means nothing", ["19", "0,500"], ["19", "0,500"], "0,500", ""],
    ["two that disagree", ["9", "970"], ["9", "790"], "", ""],
    ["two that are the same once rounded", ["10", "38 in"], ["10", "965.2"], 966, 966],
    ["in a cable", ["11", "0.45 m", "B", "C1"], ["11", "450", "A", "C1"], 450, 450],
    ["in a cable, typed for its other wire", ["12", "", "B", "C1"], ["12", "", "A", "C1"], 450, 450],
    ["in a cable whose wires disagree", ["13", "300", "B", "C2"], ["13", "300", "A", "C2"], "", ""],
    ["the other of those wires", ["14", "400", "B", "C2"], ["14", "400", "A", "C2"], "", ""],
    ["to a splice", ["15", "15 cm", "S1"], undefined, 150, 150],
    ["to a splice, blank", ["16", "", "S1"], undefined, "", ""],
    ["of a pin with no wire", ["17", "0.5 m", ""], undefined, 500, undefined],
    ["of a pin with no wire, with a comma", ["18", "1,200", ""], undefined, 1200, undefined],
  ];

  it("agree on every length", async () => {
    const rowsOf = (end: 1 | 2): Row[] => CASES.flatMap((c) => (c[end] ? [c[end]] : []));
    const doc = drawing(rowsOf(1), rowsOf(2));
    const before = JSON.stringify(doc);
    const sheets = await exported(doc);
    expect(JSON.stringify(doc)).toBe(before);

    const col = tableColumns(sizeLast(doc).tables[0]!).length!;
    const all = under(named(sheets, t("book.all")), "Length (mm)");
    for (const [end, name, table] of [
      [1, "A", "tA"],
      [2, "B", "tB"],
    ] as const) {
      expect(drawn(table, -1, col)).toBe("Length (mm)");
      const own = under(named(sheets, name), "Length (mm)");
      const rows = CASES.filter((c) => c[end]);
      expect(own).toHaveLength(rows.length);
      rows.forEach(([what, , , says, list], i) => {
        const pin = `${name}.${rows[i]![end]![0]}`;
        expect(own[i], `${what}, sheet of ${pin}`).toBe(says);
        expect(drawn(table, i, col), `${what}, picture of ${pin}`).toBe(String(says));
        expect(inList(sheets, pin), `${what}, wire list of ${pin}`).toBe(list);
        // a number is only ever the one of the list
        if (list !== undefined) expect(typeof own[i] === "number" ? own[i] : "").toBe(list);
      });
      // A comes first on the sheet with all of them, and B after its title and headings
      const start = name === "A" ? 0 : all.indexOf("Length (mm)") + 1;
      expect(all.slice(start, start + rows.length)).toEqual(own);
    }
  });

  it("give the same wire list when the lengths are written the way they show them", () => {
    const doc = drawing(
      CASES.map((c) => c[1]),
      CASES.flatMap((c) => (c[2] ? [c[2]] : [])),
    );
    const list = routedWireList(t, doc);
    const copy = sizeLast(doc);
    lengthsAsListed(copy, list);
    const again = routedWireList(t, copy);
    expect(wireListRows(again.wires, again.cables)).toEqual(wireListRows(list.wires, list.cables));
  });
});
