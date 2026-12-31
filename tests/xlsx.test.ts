import { describe, expect, it } from "vitest";

import { normalizeDoc } from "@/core/normalize";
import { tableColumns } from "@/core/cavity";
import { bookConnectors, harnessBook, sizeLast } from "@/io/harnessbook";
import { columnName, sheetNames, writeXlsx } from "@/io/xlsx";
import type { Sheet } from "@/io/xlsx";
import { t } from "@/i18n";

/** The files of a zip that only stores, by what its directory says. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const out = new Map<string, string>();
  let at = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const start = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(start, true)).toBe(0x04034b50);
    const data = start + 30 + nameLength;
    out.set(name, new TextDecoder().decode(bytes.subarray(data, data + size)));
    at += 46 + nameLength;
  }
  return out;
}
const text = (sheet: Sheet | undefined): string[][] =>
  (sheet?.rows ?? []).map((row) => row.map((c) => String(c?.value ?? "")));

const HEAD = ["Cavity", "Net", "Colour", "AWG", "To", "PIN", "Length (mm)"];
const doc = normalizeDoc({
  meta: { title: "Front harness", revision: "B" },
  nets: [{ name: "5V", color: "blue", join: "splice" }],
  wireUnit: "awg",
  nodes: [
    { id: "e", x: 0, y: 0, kind: "connector", name: "ECU" },
    { id: "j", x: 100, y: 0, kind: "junction" },
    { id: "a", x: 200, y: 0, kind: "connector", name: "APPS" },
    { id: "s", x: 100, y: 50, kind: "connector", name: "S1", style: "splice" },
    { id: "f", x: 0, y: 200, kind: "connector", name: "Firewall" },
  ],
  segments: [
    { id: "1", a: "e", b: "j", len: "500 mm" },
    { id: "2", a: "j", b: "a", len: "470 mm" },
    { id: "3", a: "j", b: "s", len: "0 mm" },
  ],
  tables: [
    {
      id: "te",
      kind: "table",
      node: "e",
      title: "ECU",
      head: HEAD,
      rows: [
        ["1", "", "purple", "22", "APPS", "1", ""],
        ["2", "5V", "blue", "22", "S1", "", ""],
        ["3", "", "", "", "", "", ""],
      ],
    },
    {
      id: "ta",
      kind: "table",
      node: "a",
      title: "APPS",
      connector: { type: "dtm-3s" },
      head: HEAD,
      rows: [
        ["1", "", "purple", "22", "ECU", "1", "970"],
        ["2", "5V", "blue", "22", "S1", "", "970"],
        ["3", "5V", "blue", "22", "S1", "", '=1+1 <&> "x"'],
      ],
    },
  ],
});
const book = harnessBook(doc, t, { diagram: undefined, faces: new Map() });
const sheet = (name: string): Sheet => book.find((s) => s.name === name)!;

describe("the harness as a workbook", () => {
  it("has the diagram, the lists and a sheet for every connector", () => {
    expect(book.map((s) => s.name)).toEqual([
      t("book.diagram"),
      t("book.connectors"),
      t("book.all"),
      t("table.title.wirelist"),
      t("book.splices"),
      "APPS",
      "ECU",
      "Firewall",
    ]);
    expect(bookConnectors(doc).map((c) => !!c.table)).toEqual([true, true, false]);
  });

  it("lists connectors with their type, pins and where they go through splices", () => {
    const [, apps, ecu, firewall] = text(sheet(t("book.connectors")));
    expect(apps![0]).toBe("APPS");
    expect(apps![1]).toContain("DTM 3");
    expect(apps!.slice(3)).toEqual(["3", "3", "ECU"]);
    expect(ecu!.slice(3)).toEqual(["3", "2", "APPS"]);
    expect(firewall).toEqual(["Firewall", "", "", "", "", ""]);
    expect(sheet(t("book.connectors")).rows[1]![0]!.link).toBe("APPS");
  });

  it("writes the pin table as on the sheet, splices followed", () => {
    const rows = sheet("ECU").rows;
    const at = rows.findIndex((r) => r[0]?.value === "Cavity");
    expect(text(sheet("ECU"))[at + 2]).toEqual(["2", "5V", "blue", "", "S1 → APPS", "2, 3", "22"]);
    expect(rows[at + 1]![2]!.style).toMatchObject({ fill: "#7b1fa2", color: "#ffffff" });
    expect(rows[at + 1]![0]!.value).toBe(1);
    expect(rows[at + 1]![4]!.link).toBe("APPS");
  });

  it("lists every wire once, and what meets at each splice", () => {
    const wires = text(sheet(t("table.title.wirelist")));
    expect(wires).toHaveLength(5);
    // the length where the size was, and the size last
    expect(wires[0]!.slice(-3)).toEqual([t("table.head.wireLength"), t("table.head.net"), "AWG"]);
    expect(wires[1]!.slice(-3)).toEqual(["970", "", "22"]);
    // a wire to a splice is as long as the way to the splice, and blank when nobody typed it
    expect(wires.find((r) => r.includes("APPS.2"))!.at(-3)).toBe("970");
    expect(wires.find((r) => r.includes("ECU.2"))!.at(-3)).toBe("");
    expect(
      text(sheet(t("book.splices")))
        .slice(1)
        .map((r) => r[1]),
    ).toEqual(["ECU.2", "APPS.2", "APPS.3"]);
  });

  it("is a zip with every part that is named in it, and text that is only text", () => {
    const png = new Uint8Array([1, 2, 3]);
    const picture = { png, width: 100, height: 50 };
    const files = unzip(
      writeXlsx(harnessBook(doc, t, { diagram: picture, faces: new Map([["ta", picture]]) })),
    );
    const types = files.get("[Content_Types].xml")!;
    for (const [, part] of types.matchAll(/PartName="\/([^"]+)"/g)) expect(files.has(part!)).toBe(true);
    expect([...files.keys()].filter((f) => f.endsWith(".png"))).toHaveLength(3);
    const apps = files.get("xl/worksheets/sheet6.xml")!;
    expect(apps).toContain("=1+1 &lt;&amp;&gt; &quot;x&quot;");
    expect([...files.values()].join("")).not.toContain("<f>");
  });

  it("leads a pin to the table it is in when a connector has two", () => {
    const two = normalizeDoc({
      nodes: [{ id: "e", x: 0, y: 0, kind: "connector", name: "ECU" }],
      tables: ["1", "2"].map((pin) => ({
        id: `t${pin}`,
        kind: "table",
        node: "e",
        title: "ECU",
        head: HEAD,
        rows: [[pin, "", "red", "", `X${pin}`, "9", ""]],
      })),
    });
    const sheets = harnessBook(two, t, { diagram: undefined, faces: new Map() });
    expect(sheets.map((s) => s.name).slice(-2)).toEqual(["ECU", "ECU (2)"]);
    expect(sheets[3]!.rows.slice(1).map((r) => r[1]!.link)).toEqual(["ECU", "ECU (2)"]);
  });

  it("leaves nothing out of a table with no To, a housing, a connector with no table, or a shield", () => {
    const odd = normalizeDoc({
      nodes: [
        { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
        { id: "b", x: 9, y: 0, kind: "connector", name: "B" },
        { id: "g", x: 9, y: 9, kind: "connector", name: "G1" },
        { id: "s", x: 9, y: 9, kind: "connector", name: "S1", style: "splice" },
      ],
      cables: [{ name: "CAN1", twisted: true, shielded: true, cores: 2, grounds: [{ end: "A", to: "S1" }] }],
      tables: [
        {
          id: "ta",
          kind: "table",
          node: "a",
          head: HEAD,
          rows: [["1", "", "black", "", "G1", "", "short"]],
        },
        { id: "tb", kind: "table", node: "b", head: ["Cavity", "Remark"], rows: [["7", "kept"]] },
      ],
    });
    // one that is in no housing table is dropped when a file is read
    odd.tables[0]!.housing = "Grey one";
    const sheets = harnessBook(odd, t, { diagram: undefined, faces: new Map() });
    const of = (name: string): string[][] => text(sheets.find((s) => s.name === name));
    expect(of("A")).toContainEqual([t("book.housing"), "Grey one"]);
    expect(of("B").at(-1)).toEqual(["7", "kept"]);
    // what is no length is left on its pin, and never put where somebody cuts by it
    expect(of("A").at(-1)).toContain("short");
    expect(of("G1").at(-1)).toEqual(["A.1", "", "black", "", ""]);
    expect(of(t("book.splices"))[1]!.slice(0, 3)).toEqual(["S1", "A", t("book.drain", { name: "CAN1" })]);
    const list = of(t("book.connectors"));
    expect(list.find((r) => r[0] === "G1")!.at(-1)).toBe("A");
    expect(list.find((r) => r[0] === "B")!.slice(4, 6)).toEqual(["1", ""]);
  });

  it("shows every pin table together, with links to their own sheets", () => {
    const all = sheet(t("book.all"));
    const rows = text(all);
    for (const name of ["APPS", "ECU", "Firewall"]) {
      const title = all.rows.find((r) => r[0]?.value === name)!;
      expect(title[0]!.link).toBe(name);
    }
    for (const name of ["APPS", "ECU"]) {
      const own = text(sheet(name));
      const pins = own.slice(own.findIndex((r) => r[0] === "Cavity"));
      const at = rows.findIndex((r) => r[0] === name);
      expect(rows.slice(at + 2, at + 2 + pins.length)).toEqual(pins);
    }
  });

  it("puts the size last and the length in its place, and leaves the drawing as it is", () => {
    const before = JSON.stringify(doc);
    const [ecu, apps] = sizeLast(doc).tables;
    expect(apps!.head).toEqual(["Cavity", "Net", "Colour", "Length (mm)", "To", "PIN", "AWG"]);
    expect(apps!.rows[0]).toEqual(["1", "", "purple", "970", "ECU", "1", "22"]);
    expect(ecu!.rows[2]).toEqual(["3", "", "", "", "", "", ""]);
    expect(JSON.stringify(doc)).toBe(before);
    // read again, the columns are still what they were
    expect(tableColumns(normalizeDoc(sizeLast(doc)).tables[1]!)).toMatchObject({
      section: 6,
      dest: 4,
    });
  });

  it("works on an empty drawing", () => {
    const empty = harnessBook(normalizeDoc({}), t, { diagram: undefined, faces: new Map() });
    expect(empty).toHaveLength(2);
    expect(unzip(writeXlsx(empty)).size).toBe(7);
  });
});

describe("lengths in the workbook", () => {
  const head = ["Cavity", "Cable", "Colour", "To", "Length"];
  const harness = normalizeDoc({
    cables: [{ name: "C1", cores: 2 }],
    nodes: [
      { id: "a", x: 0, y: 0, kind: "connector", name: "A" },
      { id: "b", x: 100, y: 0, kind: "connector", name: "B" },
      { id: "s", x: 0, y: 100, kind: "connector", name: "S1", style: "splice" },
      { id: "g", x: 0, y: 200, kind: "connector", name: "G1" },
    ],
    segments: [
      { id: "ab", a: "a", b: "b", len: "500 mm" },
      { id: "as", a: "a", b: "s", len: "200 mm" },
      { id: "ag", a: "a", b: "g", len: "300 mm" },
    ],
    tables: [
      {
        id: "ta",
        kind: "table",
        node: "a",
        head,
        rows: [
          ["1", "C1", "red", "B.1", "450"],
          ["2", "", "black", "S1", ""],
          ["3", "", "blue", "G1", ""],
          ["4", "", "white", "S1", "150"],
        ],
      },
    ],
  });
  const sheets = harnessBook(harness, t, { diagram: undefined, faces: new Map() });
  const of = (name: string): string[][] => text(sheets.find((s) => s.name === name));
  const column = (rows: string[][], title: string): string[] => {
    const at = rows.findIndex((r) => r.includes(title));
    return rows.slice(at + 1).map((r) => r[rows[at]!.indexOf(title)]!);
  };
  const inCable = t("wirelist.inCable", { name: "C1" });

  it("never lets a length take the cable marker from a wire of a cable", () => {
    const list = of(t("table.title.wirelist"));
    expect(list.find((r) => r[1] === "A.1")).toContain(inCable);
    expect(list.find((r) => r[1] === "A.1")).not.toContain("450");
  });

  it("says the same length of a wire on the splice sheet as on the wire list", () => {
    expect(column(of(t("book.splices")), t("table.head.wireLength"))).toEqual(["", "150"]);
    expect(column(of("G1"), t("table.head.wireLength"))).toEqual([""]);
    expect(column(of(t("table.title.wirelist")), t("table.head.wireLength"))).toEqual([
      "450",
      inCable,
      "",
      "",
      "150",
    ]);
  });

  it("says a wire is in its cable on a sheet of a connector with no table", () => {
    const tied = structuredClone(harness);
    tied.tables[0]!.rows = [["1", "C1", "red", "G1", "450"]];
    const book = harnessBook(tied, t, { diagram: undefined, faces: new Map() });
    expect(column(text(book.find((s) => s.name === "G1")), t("table.head.wireLength"))).toEqual([inCable]);
  });

  it("puts the length after the colour and the size last, with nets and cables between", () => {
    const list = of(t("table.title.wirelist"));
    expect(list[0]).toEqual([
      t("table.head.num"),
      t("table.head.from"),
      t("table.head.to"),
      t("table.head.function"),
      t("table.head.color"),
      t("table.head.wireLength"),
      t("table.head.cable"),
    ]);
  });
});

describe("sheet names", () => {
  it("are ones Excel accepts, and never the same twice", () => {
    const long = "A".repeat(40);
    const names = sheetNames(["ECU", "ecu", "a/b:c*[d]?\\", "'x'", "", "History", long, long, "ECU (2)"]);
    expect(names).toEqual([
      "ECU",
      "ecu (2)",
      "a b c d",
      "x",
      "Sheet",
      "History (2)",
      "A".repeat(31),
      `${"A".repeat(27)} (2)`,
      "ECU (2) (2)",
    ]);
  });

  it("stay different and whole once what XML cannot hold is out", () => {
    const z = "Z".repeat(30);
    expect(sheetNames(["K", "K\u0001", "\u0001", z, `${z}\u{1F600}`])).toEqual([
      "K",
      "K (2)",
      "Sheet",
      z,
      `${"Z".repeat(27)} (2)`,
    ]);
  });

  it("counts columns past Z", () => {
    expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  });

  it("drops characters XML cannot hold", () => {
    const files = unzip(writeXlsx([{ name: "x", rows: [[{ value: "a\u0001b\uD800c\uFFFFd" }]] }]));
    expect(files.get("xl/worksheets/sheet1.xml")).toContain(">abcd<");
  });
});
