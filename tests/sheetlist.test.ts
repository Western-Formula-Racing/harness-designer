/** The wire list put on the sheet, once the drawing cuts its wires to something else. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { addCableColumn, setWireCable } from "@/core/cables";
import { canTrunks, spliceLine } from "@/core/cansplice";
import { tableColumns } from "@/core/cavity";
import { writeCell } from "@/core/celledit";
import { routedWireList } from "@/core/factories";
import { normalizeDoc } from "@/core/normalize";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import type { HarnessDoc, Issue, Table } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { wireListRows } from "@/core/wirelist";
import { setLocale, t } from "@/i18n";
import { createCommandRegistry, registerBuiltinCommands } from "@/ui/commands";

afterEach(() => setLocale("it"));

const LANGUAGES = ["en", "it"] as const;

/** A and B, 5 m of branch apart, with a CAN pair and a wire of no net between them. */
function drawing(h = "", l = h, loose = h): HarnessDoc {
  const pins = (name: string, other: string) => ({
    id: `t${name}`,
    kind: "table",
    title: name,
    node: `n${name}`,
    head: ["Cavity", "Net", "Length (mm)", "To", "PIN"],
    rows: [h, l, loose].map((mm, i) => [`${i + 1}`, ["CAN_H", "CAN_L", ""][i], mm, other, `${i + 1}`]),
  });
  return normalizeDoc({
    nodes: ["A", "B"].map((name, i) => ({ id: `n${name}`, x: i * 900, y: 0, kind: "connector", name })),
    segments: [{ id: "s", a: "nA", b: "nB", len: "5 m" }],
    tables: [pins("A", "B"), pins("B", "A")],
    nets: ["CAN_H", "CAN_L"].map((name) => ({ name, color: "", join: "splice" })),
  });
}
/** The same with H and L in one cable. */
function cabled(...lengths: string[]): HarnessDoc {
  const doc = drawing(...lengths);
  addCableColumn(doc, "Cable");
  for (const pin of ["1", "2"]) setWireCable(doc, [`A.${pin}`, `B.${pin}`], "W1", "twisted");
  return doc;
}
function spliced(): HarnessDoc {
  const doc = cabled("970");
  const at = { segment: "s", share: 0.4, lengths: ["2 m", "3 m"] as [string, string] };
  expect(spliceLine(doc, t, at, canTrunks(doc, "s")[0]!, []).ok).toBe(true);
  return doc;
}

/** Puts the wire list on the sheet as the command does, in the language of the screen. */
function insertList(doc: HarnessDoc, id = "list"): Table {
  const { wires, headings, cables } = routedWireList(t, doc);
  const title = t("table.title.wirelist");
  const rows = wireListRows(wires, cables);
  const table: Table = { id, x: 0, y: 0, kind: "table", title, head: headings, rows };
  doc.tables.push(table);
  return table;
}
/** Types the length of a wire at A, which goes to its other end too. */
function type(doc: HarnessDoc, row: number, value: string): void {
  const table = doc.tables.find((x) => x.title === "A")!;
  writeCell(doc, table.id, row, tableColumns(table).length!, value);
}
const outdated = (doc: HarnessDoc): Issue[] =>
  validateDoc(doc, t).filter((i) => i.rule === "sheet-wire-list");
/** The cell of a wire in the Length column of the list. */
const LENGTH = 6;

describe("a wire list on the sheet", () => {
  it("is right when it has just been inserted, whatever is in it", () => {
    for (const locale of LANGUAGES)
      for (const wireUnit of [undefined, "mm2", "awg"] as const)
        for (const make of [
          () => drawing(),
          () => drawing("1150", "391.26", ""),
          () => drawing("0.04", "1234.5", "1,200"),
          () => cabled("1150", "", "391"),
          () => cabled("1150", "970"),
          spliced,
          () => sampleDoc(t),
        ]) {
          setLocale(locale);
          const doc = make();
          if (wireUnit) doc.wireUnit = wireUnit;
          expect(insertList(doc).rows.length).toBeGreaterThan(0);
          expect(outdated(doc)).toEqual([]);
        }
  });

  it.each(LANGUAGES)(
    "is out of date once a wire is cut to another length, until it is inserted again: %s",
    (locale) => {
      setLocale(locale);
      const store = new Store();
      store.load(drawing("1150"));
      insertList(store.doc);
      type(store.doc, 0, "391");
      type(store.doc, 2, "391");
      expect(outdated(store.doc)).toEqual([
        {
          rule: "sheet-wire-list",
          severity: "warning",
          message: t("validate.lengthSheet", { title: t("table.title.wirelist") }),
          target: { type: "table", id: "list" },
        },
      ]);

      const app = {
        t,
        store,
        get doc() {
          return store.doc;
        },
        toast: { show: vi.fn() },
        commands: createCommandRegistry(),
      } as unknown as AppContext;
      registerBuiltinCommands(app);
      app.commands.run("insert.wirelist");
      expect(outdated(store.doc)).toEqual([]);
      expect(store.doc.tables.filter((x) => x.title === t("table.title.wirelist"))).toHaveLength(1);
    },
  );

  it("is out of date with the sums of branches that an earlier version put there", () => {
    const doc = drawing();
    for (const row of insertList(doc).rows) row[LENGTH] = "5 m";
    expect(outdated(doc)).toHaveLength(1);
  });

  it("is out of date when a wire has got a length since, or lost it, or its ends differ", () => {
    const measured = drawing();
    insertList(measured);
    type(measured, 0, "1150");
    expect(outdated(measured)).toHaveLength(1);

    const cleared = drawing("1150");
    insertList(cleared);
    type(cleared, 0, "");
    expect(outdated(cleared)).toHaveLength(1);

    const doubted = drawing("1150");
    insertList(doubted);
    doubted.tables[0]!.rows[0]![2] = "970";
    expect(outdated(doubted)).toHaveLength(1);
  });

  it("has the length of a cable on the line of the cable, and of its wires with it", () => {
    const longer = cabled("1150");
    insertList(longer);
    for (const row of [0, 1]) type(longer, row, "2000");
    expect(outdated(longer)).toHaveLength(1);

    const loose = cabled("1150");
    insertList(loose);
    setWireCable(loose, ["A.1", "B.1"], "");
    expect(outdated(loose)).toEqual([]);
    type(loose, 0, "391");
    expect(outdated(loose)).toHaveLength(1);
  });

  it("may have been made in the other language, or be there twice, and is not refreshed then", () => {
    for (const [made, read] of [LANGUAGES, [...LANGUAGES].reverse()] as const) {
      setLocale(made);
      const doc = drawing("1150");
      const list = insertList(doc);
      insertList(doc, "copy");
      setLocale(read);
      expect(outdated(doc)).toEqual([]);
      type(doc, 0, "391");
      const other = t("validate.lengthSheetOther", { title: list.title! });
      expect(outdated(doc).map((i) => i.message)).toEqual([other, other]);
      setLocale(made);
      expect(outdated(doc).map((i) => i.target?.id)).toEqual(["list", "copy"]);
      expect(outdated(doc)[0]!.message).toBe(t("validate.lengthSheet", { title: list.title! }));
    }
  });

  it("can be edited in any way that gives no wire another length", () => {
    const doc = cabled("1150", "1150", "391");
    const list = insertList(doc);
    list.rows.reverse();
    for (const row of list.rows) {
      [row[1], row[2]] = [row[2]!, row[1]!];
      if (row[LENGTH] === "391 mm") row[LENGTH] = "0.391 m";
      row.unshift("seen");
    }
    list.head!.unshift("Done");
    list.rows.push(["", "", "Total", "", "", "", "", "9 m"], ["", "", "X.1", "Y.1", "", "", "", "200 mm"]);
    expect(outdated(doc)).toEqual([]);
    list.rows.splice(0, 1);
    type(doc, 2, "500");
    expect(outdated(doc)).toEqual([]);

    const noted = drawing("1150");
    insertList(noted).rows[0]![LENGTH] = "ask first";
    expect(outdated(noted)).toEqual([]);
    noted.tables.at(-1)!.head![LENGTH] = "Remarks";
    type(noted, 1, "391");
    expect(outdated(noted)).toEqual([]);
  });
});

it("says nothing with no wire list on the sheet", () => {
  for (const doc of [drawing("1150"), sampleDoc(t), normalizeDoc({})]) expect(outdated(doc)).toEqual([]);
});
