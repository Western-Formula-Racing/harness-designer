/**
 * What becomes of the lengths of wires when a whole table changes, and when a wire is
 * typed somewhere else while its length is in doubt or only half of it is written.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { cell, destLabel, tableColumns } from "@/core/cavity";
import { writeCell, writeHeading } from "@/core/celledit";
import { DEFAULT_FIND_OPTIONS, findAll, replaceAll, replaceAt, type ReplacePass } from "@/core/find";
import { mergeNodes } from "@/core/graphedit";
import { changeTables } from "@/core/lengthrule";
import { connectNet } from "@/core/netconnect";
import { normalizeDoc } from "@/core/normalize";
import { wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import { deleteTableColumn, importTableRows, insertTableColumn, linkTable } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import type { InlineEditOptions } from "@/ui/inline-edit";
import type { MenuItem } from "@/ui/menu";
import { tableItems } from "@/ui/menus/table";
import { HEAD_ROW } from "@/render/tables";
import { editOnSheet } from "@/ui/sheet-edit";

const editor = vi.hoisted(() => ({ options: null as InlineEditOptions | null }));
vi.mock("@/ui/inline-edit", () => ({
  openInlineEditor: (options: InlineEditOptions) => (editor.options = options),
}));

/** `B.1`, the bare `B`, or any text, as it is written in To and PIN; then the length, and the net. */
type Pin = [cavity: string, to?: string, length?: string, net?: string];
const [CAVITY, LENGTH, TO, PIN, NOTES] = [0, 1, 2, 3, 4];
const HEAD = ["Cavity", "Length (mm)", "To", "PIN", "Notes", "Net"];
const FREE: Pin[] = [["1"], ["2"], ["3"]];

/** Connectors with no branches between them, and a splice S1. `loose` have tracking off. */
function drawing(pins: Record<string, Pin[]>, loose = "", extra: Record<string, unknown> = {}): HarnessDoc {
  const names = Object.keys(pins);
  return normalizeDoc({
    nodes: [
      ...names.map((name, i) => ({ id: `n${name}`, x: i * 500, y: 0, kind: "connector", name })),
      { id: "nS1", x: 200, y: 200, kind: "connector", name: "S1", style: "splice" },
    ],
    segments: [],
    tables: names.map((name) => ({
      id: `t${name}`,
      kind: "table",
      title: name,
      node: `n${name}`,
      ...(loose.includes(name) ? { autoLink: false } : {}),
      head: HEAD,
      rows: pins[name]!.map(([cavity, to = "", length = "", net = ""]) => {
        const [, connector, pin] = /^(\w+)\.(\w+)$/.exec(to) ?? [];
        return [cavity, length, connector ?? to, pin ?? "", "", net];
      }),
    })),
    ...extra,
  });
}
/** A.1 to B.1, measured 500 at both ends unless said otherwise. */
const wired = (a = "500", b = a, loose = ""): HarnessDoc =>
  drawing({ A: [["1", "B.1", a], ["2"]], B: [["1", "A.1", b], ["2"]], C: FREE }, loose);
/** The same wire across a pair that is plugged together. */
const mated = (a: string, b: string): HarnessDoc => {
  const doc = wired(a, b);
  const half = (id: string, mate: string) => ({ id, mate, x: 0, y: 0, kind: "connector", name: id });
  return normalizeDoc({
    ...doc,
    nodes: [...doc.nodes, half("J1", "J2"), half("J2", "J1")],
    segments: [
      { id: "a", a: "nA", b: "J1", len: "" },
      { id: "b", a: "nB", b: "J2", len: "" },
    ],
  });
};

/** Where each pin of a connector goes and the length it says: `B.1 500`. */
const pinsOf = (doc: HarnessDoc, name: string): string[] => {
  const table = doc.tables.find((x) => x.id === `t${name}`)!;
  const cols = tableColumns(table);
  return table.rows.map((row) => `${destLabel(row, cols)} ${cell(row, cols.length)}`.trim());
};
const ends = (doc: HarnessDoc): (string | undefined)[] => [pinsOf(doc, "A")[0], pinsOf(doc, "B")[0]];
const cutList = (doc: HarnessDoc): string[] =>
  wireRowsWithLength(doc).map((w) => `${w.from} ${w.to} ${w.lengthMm ?? "?"}`);
const lengths = (doc: HarnessDoc): string[] =>
  doc.tables.flatMap((x) => x.rows.map((row) => row[LENGTH] ?? "")).filter(Boolean);
const type = (doc: HarnessDoc, name: string, row: number, col: number, value: string) =>
  writeCell(doc, `t${name}`, row, col, value);

describe("typing over a wire whose two ends disagree", () => {
  const edits: [string, (doc: HarnessDoc) => unknown][] = [
    ["its PIN", (doc) => type(doc, "A", 0, PIN, "2")],
    ["its cavity", (doc) => type(doc, "A", 0, CAVITY, "9")],
    ["its PIN, cleared first", (doc) => [type(doc, "A", 0, PIN, ""), type(doc, "A", 0, PIN, "2")]],
  ];
  it.each(edits.flatMap(([name, edit]) => ["", "A", "B"].map((loose) => [name, loose, edit] as const)))(
    "%s leaves it no length at either end (not tracked: %j)",
    (_name, loose, edit) => {
      const doc = wired("500", "650", loose);
      edit(doc);
      expect(lengths(doc)).toEqual([]);
    },
  );

  it.each(edits)("%s keeps the length of one whose ends agree", (_name, edit) => {
    for (const loose of ["", "B"]) {
      const doc = wired("500", "500", loose);
      edit(doc);
      expect(ends(doc)).toEqual([expect.stringMatching(/^B\.[12] 500$/), "A.1"]);
    }
  });

  it.each(["", "B"])("nor does find and replace, one or all (not tracked: %j)", (loose) => {
    const written = (): HarnessDoc => {
      const doc = wired("500", "650", loose);
      Object.assign(doc.tables[0]!.rows[0]!, { [TO]: "B.1", [PIN]: "" });
      return doc;
    };
    const one = written();
    const pass: ReplacePass = {};
    const [hit] = findAll(one, "B.1", DEFAULT_FIND_OPTIONS);
    expect(replaceAt(one, hit!, "B.1", "B.2", DEFAULT_FIND_OPTIONS, pass)).toBe(true);
    const all = written();
    expect(replaceAll(all, "B.1", "B.2", DEFAULT_FIND_OPTIONS)).toMatchObject({ unmeasured: true });
    expect([pass.unmeasured, lengths(one), lengths(all)]).toEqual([true, [], []]);
  });

  it("leaves the two wires of a mated pair to themselves", () => {
    const doc = mated("500", "300");
    type(doc, "A", 0, PIN, "2");
    expect(ends(doc)).toEqual(["B.2 500", "A.1 300"]);
  });
});

describe("a wire that loses its length on the way to another connector", () => {
  const sent = (length: string, waiting: Pin): HarnessDoc => {
    const doc = drawing({ A: [["1", "B.1", length]], B: [["1", "A.1", length]], C: [waiting] });
    type(doc, "A", 0, TO, "C");
    return doc;
  };

  it("does not take the one waiting on the pin", () => {
    expect(cutList(sent("500", ["1", "", "300"]))).toContain("A.1 C.1 ?");
  });

  it("leaves a row that already goes to this very pin as it is", () => {
    expect(pinsOf(sent("500", ["1", "A.1", "300"]), "C")).toEqual(["A.1 300"]);
  });

  it("does take it when it never had one", () => {
    expect(cutList(sent("", ["1", "", "300"]))).toContain("A.1 C.1 300");
  });
});

describe("typing on a pin whose wire is only written at its other end", () => {
  const half = (a = "500", b = "500", c: Pin[] = FREE): HarnessDoc =>
    drawing({ A: [["1", "", a]], B: [["1", "A.1", b], ["2"]], C: c });

  it.each([[["C.1"]], [["C", "1"]]])("%j does not carry its length there", ([to, pin]) => {
    const doc = half();
    type(doc, "A", 0, TO, to!);
    if (pin) type(doc, "A", 0, PIN, pin);
    expect(ends(doc)).toEqual(["C.1", "A.1 500"]);
    expect(pinsOf(doc, "C")[0]).toBe("A.1");
  });

  it("does not take one waiting there in its place either", () => {
    const doc = half("500", "500", [["1", "", "300"]]);
    type(doc, "A", 0, TO, "C.1");
    expect(cutList(doc)).toContain("A.1 C.1 ?");
  });

  it.each([[["B.1"]], [["B", "1"]]])("%j completes it, and keeps the length", ([to, pin]) => {
    const doc = half();
    type(doc, "A", 0, TO, to!);
    if (pin) type(doc, "A", 0, PIN, pin);
    expect(cutList(doc)).toEqual(["A.1 B.1 500"]);
  });

  it.each([[["B.2"]], [["B", "2"]]])("%j makes a second wire, which nobody measured", ([to, pin]) => {
    for (const b of ["500", "650"]) {
      const doc = half("500", b);
      type(doc, "A", 0, TO, to!);
      if (pin) type(doc, "A", 0, PIN, pin);
      expect(cutList(doc)).toEqual(["A.1 B.2 ?", `B.1 A.1 ${b}`]);
    }
  });

  it("keeps a length typed in a second row, for the wire to come", () => {
    const doc = drawing({
      A: [
        ["1", "B.1", "500"],
        ["1", "", "300"],
      ],
      B: [["1", "A.1", "500"]],
      C: FREE,
    });
    expect(type(doc, "A", 1, TO, "C.1").unmeasured).toBeUndefined();
    expect(cutList(doc)).toEqual(["A.1 B.1 500", "A.1 C.1 300"]);
  });
});

describe("importing a CSV", () => {
  const csv = (doc: HarnessDoc, ...rows: string[][]) =>
    importTableRows(doc, "tA", [["Cavity", "Length (mm)", "To", "PIN"], ...rows]);

  it.each([
    ["sends its wire elsewhere", ["1", "", "C", "1"]],
    ["sends it to another pin", ["1", "", "B", "2"]],
    ["leaves its pin out", ["2", "", "", ""]],
    ["empties it", ["1", "", "", ""]],
  ])("that %s clears the length at the end that was left", (_name, row) => {
    const doc = wired();
    expect(csv(doc, row)).toEqual({ unmeasured: true });
    expect(pinsOf(doc, "B")[0]).toBe("A.1");
  });

  it("that has the same wire keeps it, in any order and with the length left out", () => {
    for (const length of ["500", ""]) {
      const doc = wired();
      expect(csv(doc, ["2", "", "", ""], ["1", length, "B", "1"])).toEqual({});
      expect(cutList(doc)).toEqual(["A.1 B.1 500"]);
    }
  });

  it("does not settle two ends that disagree by being blank there", () => {
    const blank = wired("500", "650");
    expect(csv(blank, ["1", "", "B", "1"])).toEqual({ unmeasured: true });
    expect(cutList(blank)).toEqual(["A.1 B.1 ?"]);
    const same = wired("500", "650");
    expect(csv(same, ["1", "500", "B", "1"])).toEqual({});
    expect(ends(same)).toEqual(["B.1 500", "A.1 650"]);
  });

  it("leaves the other side of a mated pair alone", () => {
    const doc = mated("500", "300");
    csv(doc, ["1", "", "C", "1"]);
    expect(pinsOf(doc, "B")[0]).toBe("A.1 300");
  });

  it("that is refused changes nothing", () => {
    const doc = wired();
    doc.tables[0]!.connector = { type: "dtm-12s-a" };
    const before = JSON.stringify(doc);
    expect(csv(doc, ["99", "", "C", "1"])).toEqual({ refused: { reason: "pins", pins: ["99"] } });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe("a table given to another connector", () => {
  const relinks: [string, (doc: HarnessDoc, to: string) => boolean][] = [
    ["linking it", (doc, to) => linkTable(doc, "tA", to)],
    [
      "merging its node",
      (doc, to) => changeTables(doc, doc.tables, () => void mergeNodes(doc, ["nA", to], to)),
    ],
  ];
  it.each(relinks)("by %s has no lengths, nor have the other ends", (_name, relink) => {
    for (const b of ["500", "650"]) {
      const doc = wired("500", b);
      expect(relink(doc, "nS1")).toBe(true);
      expect(lengths(doc)).toEqual([]);
    }
  });

  it("keeps them all under the same name", () => {
    const doc = wired();
    expect(linkTable(doc, "tA")).toBe(false);
    const nameless = wired();
    nameless.nodes.push({ ...nameless.nodes[0]!, id: "nX", name: "" });
    expect(changeTables(nameless, nameless.tables, () => void mergeNodes(nameless, ["nA", "nX"], "nX"))).toBe(
      false,
    );
    for (const x of [doc, nameless]) expect(cutList(x)).toEqual(["A.1 B.1 500"]);
  });

  it("has none to take along when it belonged to nobody in between", () => {
    const doc = wired();
    delete doc.tables[0]!.title;
    expect(linkTable(doc, "tA")).toBe(true);
    linkTable(doc, "tA", "nC");
    expect(lengths(doc)).toEqual([]);
  });
});

describe("a column that says where the wires go", () => {
  const changes: [string, (doc: HarnessDoc, col: number) => boolean | undefined][] = [
    ["deleted", (doc, col) => deleteTableColumn(doc, "tA", col)],
    ["headed with something else", (doc, col) => writeHeading(doc, "tA", col, "X").unmeasured],
  ];
  const cases = changes.flatMap(([how, change]) =>
    [CAVITY, TO, PIN].map((col) => [HEAD[col]!, how, col, change] as const),
  );

  it.each(cases)("%s, %s, settles no disagreement", (_heading, _how, col, change) => {
    const doc = wired("500", "650");
    expect(change(doc, col)).toBe(true);
    expect(cutList(doc).filter((wire) => !wire.endsWith("?"))).toEqual([]);
    expect(lengths(doc).filter((text) => /500|650/.test(text))).toEqual([]);
  });

  it.each(cases)("%s, %s, keeps a length the other end still says", (_heading, _how, col, change) => {
    const doc = wired();
    change(doc, col);
    expect(cutList(doc)).toContain("B.1 A.1 500");
  });

  it.each(changes)("%s and then there again has no length for another wire", (_how, change) => {
    const doc = drawing({ A: [["1", "S1", "500"]], C: FREE });
    expect(change(doc, TO)).toBe(true);
    insertTableColumn(doc, "tA", TO, "To");
    const { dest } = tableColumns(doc.tables[0]!);
    type(doc, "A", 0, dest!, "C.1");
    expect(cutList(doc)).toEqual(["A.1 C.1 ?"]);
  });

  it("whose place another one takes leaves no length on another wire", () => {
    // with no Cavity column the PIN is read as one, and the two rows change places
    const crossed = drawing({
      A: [
        ["1", "B.2", "500"],
        ["2", "B.1", "700"],
      ],
      B: [
        ["1", "A.2", "700"],
        ["2", "A.1", "500"],
      ],
    });
    expect(deleteTableColumn(crossed, "tA", CAVITY)).toBe(true);
    expect(cutList(crossed).filter((wire) => /^A.*\d\d\d$/.test(wire))).toEqual([]);

    const doc = wired();
    doc.tables[0]!.rows[0]![NOTES] = "C.1";
    writeHeading(doc, "tA", NOTES, "Goes to");
    expect(cutList(doc)).toEqual(["A.1 B.1 500"]);
    expect(deleteTableColumn(doc, "tA", TO)).toBe(true);
    expect(lengths(doc)).toEqual([]);
  });

  it("with the lengths in it gone, leaves the word to the other end", () => {
    for (const b of ["500", "650"]) {
      const doc = wired("500", b);
      expect(deleteTableColumn(doc, "tA", LENGTH)).toBe(false);
      expect(cutList(doc)).toEqual([`A.1 B.1 ${b}`]);
    }
  });

  it("is told of by find and replace, when it is the heading that is replaced", () => {
    const doc = wired("500", "650");
    const whole = { ...DEFAULT_FIND_OPTIONS, whole: true };
    doc.tables[1]!.head![PIN] = "Pin of dest";
    expect(replaceAll(doc, "PIN", "X", whole)).toMatchObject({ held: 0, unmeasured: true });
  });

  it("is not one that says something else", () => {
    const doc = wired("500", "650");
    const only = drawing({ A: [["1", "", "500"]], B: [["1", "A.1", "500"]] });
    for (const x of [doc, only]) {
      const before = lengths(x);
      expect(deleteTableColumn(x, "tA", NOTES)).toBe(false);
      expect(writeHeading(x, "tA", NOTES, "Remarks")).toEqual({});
      expect(lengths(x)).toEqual(before);
    }
  });
});

describe("wiring a net afresh", () => {
  const nets = { nets: [{ name: "P", color: "" }] };
  it.each([
    ["A", drawing({ A: [["1", "B.1", "500", "P"]], B: [["1", "", "500", "P"]] }, "", nets)],
    ["B", drawing({ A: [["1", "", "500", "P"]], B: [["1", "A.1", "500", "P"]] }, "", nets)],
  ])("leaves no length on the new wires when only %s has the old one written", (_end, doc) => {
    expect(connectNet(doc, "P", true)).toMatchObject({ removed: 1, unmeasured: true });
    expect(cutList(doc)).toEqual(["A.1 B.1 ?"]);
  });
});

describe("what the person is told, and one step to undo it", () => {
  let store: Store;
  let said: string[];
  let app: AppContext;
  beforeEach(() => {
    store = new Store();
    said = [];
    const say = (text: string): number => said.push(text);
    app = {
      t,
      store,
      get doc() {
        return store.doc;
      },
      toast: { show: say, error: say },
      refreshProps: () => undefined,
      renderer: { worldToScreen: (p: object) => p },
    } as unknown as AppContext;
  });
  const head = (col: number, value: string): void => {
    editOnSheet(app, { selection: { type: "table", id: "tA" }, row: HEAD_ROW, col });
    editor.options!.onCommit(value, "none");
  };
  const importCsv = async (text: string): Promise<void> => {
    app.pickCsv = () => Promise.resolve(text);
    pick(t("props.table.importCsv"));
    await Promise.resolve();
    await Promise.resolve();
  };
  const pick = (label: string, col?: number): void => {
    const item = tableItems(app, "tA", 0, col).find((i): i is MenuItem => "label" in i && i.label === label);
    if (!item || !("run" in item)) throw new Error(`no ${label}`);
    item.run();
  };
  const SENT = "Cavity,Length (mm),To,PIN\n1,,C,1";

  const changes: [string, () => void | Promise<void>][] = [
    ["a CSV", () => importCsv(SENT)],
    ["a deleted column", () => pick(t("props.table.deleteColumn", { n: PIN + 1 }), PIN)],
    ["a changed heading", () => head(PIN, "X")],
  ];
  it.each(changes)("after %s", async (_name, change) => {
    store.load(wired("500", "650"));
    const before = JSON.stringify(store.doc);
    await change();
    expect(said).toContain(t("toast.lengthsCleared"));
    expect(cutList(store.doc).filter((wire) => !wire.endsWith("?"))).toEqual([]);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.canUndo).toBe(false);
  });

  it("and nothing when no length is cleared, nor a step when nothing changes", async () => {
    store.load(wired());
    const { head: titles, rows } = store.doc.tables[0]!;
    await importCsv([titles!, ...rows].map((row) => row.join(",")).join("\n"));
    head(PIN, "PIN");
    expect(store.canUndo).toBe(false);
    head(NOTES, "Remarks");
    pick(t("props.table.deleteColumn", { n: NOTES + 1 }), NOTES);
    expect(said).not.toContain(t("toast.lengthsCleared"));
    expect(cutList(store.doc)).toEqual(["A.1 B.1 500"]);
  });
});
