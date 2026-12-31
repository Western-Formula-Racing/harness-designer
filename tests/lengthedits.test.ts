/**
 * What an edit makes of the length of a wire. It is what the wire is cut to, so on every
 * path it stays with the wire between its two connectors and never ends up on another one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { autoLinkAll } from "@/core/autolink";
import { cell, destLabel, tableColumns } from "@/core/cavity";
import { writeCell, type CellWrite } from "@/core/celledit";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { setConnectorType } from "@/core/connectorpins";
import { DEFAULT_FIND_OPTIONS, findAll, replaceAll, replaceAt, type ReplacePass } from "@/core/find";
import { connectNet } from "@/core/netconnect";
import { normalizeDoc } from "@/core/normalize";
import {
  connectEnds,
  connectViaSplice,
  deleteConnector,
  deleteFromSheet,
  detailsConflict,
  disconnectWire,
  moveWireEnd,
} from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";
import { buildSchematic, portOffset } from "@/core/schematic";
import { Store } from "@/core/store";
import { linkTable } from "@/core/tableops";
import type { HarnessDoc, Table } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { t } from "@/i18n";
import { en } from "@/i18n/en";
import { it as italian } from "@/i18n/it";
import type { SchematicRenderer } from "@/render/schematic";
import type { InlineEditOptions } from "@/ui/inline-edit";
import { nodeItems } from "@/ui/menus/connector";
import { removeEntity } from "@/ui/menus/edit";
import { tableItems } from "@/ui/menus/table";
import type { MenuItem } from "@/ui/menu";
import { connectNetFlow } from "@/ui/nets";
import { attachSchematicInteraction } from "@/ui/schematic";
import { clearCell, editOnSheet } from "@/ui/sheet-edit";
import { unwireRow, wireRow } from "@/ui/wireto";

const editor = vi.hoisted(() => ({ options: null as InlineEditOptions | null }));
vi.mock("@/ui/inline-edit", () => ({
  openInlineEditor: (options: InlineEditOptions) => (editor.options = options),
}));
const menu = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("@/ui/menu", async (original) => ({
  ...(await original<object>()),
  openMenu: (_x: number, _y: number, items: MenuItem[]) => (menu.items = items),
}));
vi.mock("@/ui/catalog", async (original) => ({
  ...(await original<object>()),
  pickFreeTable: (_app: AppContext, tables: Table[]) => Promise.resolve({ type: "pick", key: tables[0]!.id }),
}));

/** `B.1`, the bare `B`, or any text, as it is written in To and PIN; then the length, and the net. */
type Pin = [cavity: string, to?: string, length?: string, net?: string];
const [LENGTH, COLOR, TO, PIN, NOTES] = [1, 2, 3, 4, 5];

/** Connectors in a row with no branches between them, and a splice S1. `loose` have tracking off. */
function drawing(pins: Record<string, Pin[]>, extra: Record<string, unknown> = {}, loose = ""): HarnessDoc {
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
      head: ["Cavity", "Length (mm)", "Colour", "To", "PIN", "Notes", "Net"],
      rows: pins[name]!.map(([cavity, to = "", length = "", net = ""]) => {
        const [, connector, pin] = /^(\w+)\.(\w+)$/.exec(to) ?? [];
        return [cavity, length, "", connector ?? to, pin ?? "", "", net];
      }),
    })),
    ...extra,
  });
}
const FREE: Pin[] = [["1"], ["2"], ["3"]];
/** A.1 to B.1, measured 500 at both ends unless said otherwise. */
const wired = (a = "500", b = a, loose = ""): HarnessDoc =>
  drawing({ A: [["1", "B.1", a], ["2"]], B: [["1", "A.1", b], ["2"]], C: FREE }, {}, loose);

/** Where each pin of a connector goes and the length it says: `B.1 500`. */
const pinsOf = (doc: HarnessDoc, name: string): string[] => {
  const table = doc.tables.find((x) => x.title === name)!;
  const cols = tableColumns(table);
  return table.rows.map((row) => `${destLabel(row, cols)} ${cell(row, cols.length)}`.trim());
};
const cutList = (doc: HarnessDoc): string[] =>
  wireRowsWithLength(doc).map((w) => `${w.from} ${w.to} ${w.lengthMm ?? "?"}`);
const disagree = (doc: HarnessDoc): string[] =>
  validateDoc(doc, (key) => key)
    .filter((i) => i.message === "validate.lengthEnds")
    .map((i) => i.message);
const type = (doc: HarnessDoc, name: string, row: number, col: number, value: string): CellWrite =>
  writeCell(doc, `t${name}`, row, col, value);

describe("a copy", () => {
  it.each([
    ["a drawing without cables", {}],
    ["one with cables", { cables: [{ name: "W1" }] }],
  ])("of a connector has none of the lengths of the original, in %s", (_name, extra) => {
    const doc = drawing(
      {
        A: [
          ["1", "B.1", "500"],
          ["2", "", "300"],
        ],
        B: [["1", "A.1", "500"]],
      },
      extra,
    );
    const clip = copySelection(doc, [
      { type: "node", id: "nA" },
      { type: "table", id: "tA" },
    ]);
    pasteClipping(doc, clip, { x: 0, y: 900 }, false);
    const copy = doc.tables.at(-1)!;
    expect(copy.id).not.toBe("tA");
    expect(copy.rows.map((row) => row[LENGTH])).toEqual(["", ""]);
    // where it goes is copied, so the length would have been that of a second wire
    expect(copy.rows[0]![TO]).toBe("B");
    expect(pinsOf(doc, "A")).toEqual(["B.1 500", "300"]);
  });

  it("of a table that is no pin-out keeps what is in it", () => {
    const doc = drawing(
      {},
      { tables: [{ id: "x", kind: "table", head: ["Item", "Length (mm)"], rows: [["Tube", "80"]] }] },
    );
    pasteClipping(doc, copySelection(doc, [{ type: "table", id: "x" }]), { x: 0, y: 0 }, false);
    expect(doc.tables[1]!.rows).toEqual([["Tube", "80"]]);
  });
});

describe("find and replace", () => {
  const replace = (doc: HarnessDoc, from: string, to: string) =>
    replaceAll(doc, from, to, DEFAULT_FIND_OPTIONS);

  it("clears the length of a wire it sends to another connector, at both ends", () => {
    const doc = drawing({ A: [["1", "", "500"]], B: [["1", "A.1", "500"]], C: FREE });
    doc.tables[0]!.rows[0]![TO] = "B.1";
    const [hit] = findAll(doc, "B.1", DEFAULT_FIND_OPTIONS);
    const pass: ReplacePass = {};
    expect(replaceAt(doc, hit!, "B.1", "C.1", DEFAULT_FIND_OPTIONS, pass)).toBe(true);
    expect(pass.unmeasured).toBe(true);
    expect([pinsOf(doc, "A"), pinsOf(doc, "B")]).toEqual([["C.1"], ["A.1"]]);

    const all = drawing({ A: [["1", "", "500"]], B: [["1"]], C: FREE });
    all.tables[0]!.rows[0]![TO] = "B.1";
    expect(replace(all, "B.1", "C.1")).toEqual({ changed: 1, held: 0, unmeasured: true });
    expect(cutList(all)).toEqual(["A.1 C.1 ?"]);
  });

  it("keeps the lengths when it only renames the connector", () => {
    const doc = wired();
    expect(replace(doc, "B", "PDU").unmeasured).toBeUndefined();
    expect(cutList(doc)).toEqual(["A.1 PDU.1 500"]);
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "PDU")[0]]).toEqual(["PDU.1 500", "A.1 500"]);
  });

  it("keeps them as well for a connector that is only a table", () => {
    const doc = drawing({ A: [["1", "BX.1", "500"]], BX: [["1", "A.1", "500"]] });
    delete doc.tables[1]!.node;
    doc.nodes = doc.nodes.filter((n) => n.name !== "BX");
    replace(doc, "BX", "PDU");
    expect([pinsOf(doc, "A"), pinsOf(doc, "PDU")]).toEqual([["PDU.1 500"], ["A.1 500"]]);
  });

  it("writes a length at both ends, once", () => {
    const one = wired("500");
    const hit = findAll(one, "500", DEFAULT_FIND_OPTIONS)[0]!;
    replaceAt(one, hit, "500", "650", DEFAULT_FIND_OPTIONS);
    expect(cutList(one)).toEqual(["A.1 B.1 650"]);

    // the other end is written from the first, and is not replaced in a second time
    const all = wired("500");
    expect(replace(all, "5", "55")).toMatchObject({ changed: 2 });
    expect([pinsOf(all, "A")[0], pinsOf(all, "B")[0]]).toEqual(["B.1 5500", "A.1 5500"]);
  });

  it("does not write one at an end that goes somewhere else, or that is not tracked", () => {
    const elsewhere = drawing({
      A: [["1", "B.1", "500"]],
      B: [["1", "C.1", "340"]],
      C: [["1", "B.1", "340"]],
    });
    replace(elsewhere, "500", "650");
    expect(pinsOf(elsewhere, "B")).toEqual(["C.1 340"]);
    const loose = wired("500", "480", "B");
    replace(loose, "500", "650");
    expect(pinsOf(loose, "B")[0]).toBe("A.1 480");
  });
});

describe("two ends that disagree", () => {
  const unsettled = (doc: HarnessDoc): void => {
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[0]]).toEqual(["B.1 500", "A.1 650"]);
    expect([cutList(doc), disagree(doc)]).toEqual([["A.1 B.1 ?"], ["validate.lengthEnds"]]);
  };

  it.each([
    ["a note", NOTES, "a note"],
    ["a colour", COLOR, "red"],
  ])("still do after typing %s", (_name, col, value) => {
    const doc = wired("500", "650");
    type(doc, "A", 0, col, value);
    unsettled(doc);
  });

  it("still do after Realign links", () => {
    const doc = wired("500", "650");
    autoLinkAll(doc);
    unsettled(doc);
  });

  it.each([
    [0, "A.2", ["", "B.1 500"], ["A.2 650", ""]],
    [1, "B.2", ["B.2 500", ""], ["", "A.1 650"]],
  ] as const)("still do when end %i goes to %s", (moving, to, a, b) => {
    const doc = wired("500", "650");
    expect(moveWireEnd(doc, ["A.1", "B.1"], moving, to)).toEqual({ ok: true });
    expect([pinsOf(doc, "A"), pinsOf(doc, "B")]).toEqual([a, b]);
    expect(disagree(doc)).toHaveLength(1);
  });

  it("agree again when the length is typed at either of them", () => {
    for (const end of ["A", "B"]) {
      const doc = wired("500", "650");
      type(doc, end, 0, LENGTH, "700");
      expect(cutList(doc)).toEqual(["A.1 B.1 700"]);
    }
  });

  it("are not disagreeing when one has a dash, which is filled in", () => {
    const typed = wired("500", "-");
    type(typed, "A", 0, NOTES, "a note");
    expect(pinsOf(typed, "B")[0]).toBe("A.1 500");
    const aligned = wired("-", "500");
    autoLinkAll(aligned);
    expect(cutList(aligned)).toEqual(["A.1 B.1 500"]);
  });
});

describe("dragging the end of a wire", () => {
  /** A.1 says it goes to B.1, which goes to S1 and is 340 as far as there. */
  const contradicted = (): HarnessDoc =>
    drawing({ A: [["1", "B.1"], ["2"]], B: [["1", "S1", "340"], ["2"]], C: FREE });

  it.each(["B.2", "C.1"])("to %s leaves alone the wire its old pin really has", (to) => {
    const doc = contradicted();
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, to)).toEqual({ ok: true });
    expect(pinsOf(doc, "A")[0]).toBe(to);
    expect(pinsOf(doc, "B")[0]).toBe("S1 340");
  });

  it("through a splice leaves it alone too", () => {
    const doc = contradicted();
    const op = { kind: "move", ends: ["A.1", "B.1"], moving: 1 } as const;
    const outcome = connectViaSplice(doc, op, "C.1");
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome).not.toHaveProperty("unmeasured");
    expect(pinsOf(doc, "B")[0]).toBe("S1 340");
  });

  it("onto a pin that already has a wire to the same splice is refused, and both stay", () => {
    const doc = drawing({ A: [["1", "S1", "150"]], B: [["1", "S1", "400"]] });
    const before = JSON.stringify(doc);
    expect(moveWireEnd(doc, ["B.1", "S1"], 0, "A.1")).toEqual({ ok: false, reason: "occupied", other: "S1" });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it.each([
    ["500", ""],
    ["", "500"],
  ])("along its connector keeps a length written only at one end (%j and %j)", (a, b) => {
    for (const [moving, to] of [
      [0, "A.2"],
      [1, "B.2"],
    ] as const) {
      const doc = wired(a, b);
      expect(moveWireEnd(doc, ["A.1", "B.1"], moving, to)).toEqual({ ok: true });
      expect(cutList(doc)).toEqual([moving ? "A.1 B.2 500" : "A.2 B.1 500"]);
      // and both of its ends say it now
      expect(pinsOf(doc, "A")).toContain(moving ? "B.2 500" : "B.1 500");
      expect(pinsOf(doc, "B")).toContain(moving ? "A.1 500" : "A.2 500");
      expect(pinsOf(doc, moving ? "B" : "A")[0]).toBe("");
    }
  });

  it("keeps the length of a wire only its other end has written", () => {
    const doc = drawing({ A: [["1", "B.1", "500"]], B: FREE });
    doc.tables[1]!.rows[0]![LENGTH] = "300"; // waiting on the pin, and not said of this wire
    moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2");
    expect(cutList(doc)).toEqual(["A.1 B.2 500"]);
  });

  it("takes the length waiting on the pin when the wire has none, at both ends", () => {
    const doc = wired("");
    doc.tables[1]!.rows[1]![LENGTH] = "300";
    moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2");
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[1]]).toEqual(["B.2 300", "A.1 300"]);
  });

  it("to another connector says the length is gone, and only then", () => {
    const doc = wired();
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1")).toEqual({ ok: true, unmeasured: true });
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[0], pinsOf(doc, "C")[0]]).toEqual(["C.1", "", "A.1"]);
    for (const none of ["", "-"])
      expect(moveWireEnd(wired(none), ["A.1", "B.1"], 1, "C.1")).toEqual({ ok: true });
  });

  it("does not ask about the length of a wire that goes to another connector", () => {
    const doc = wired();
    doc.tables[2]!.rows[0]![LENGTH] = "300";
    doc.tables[1]!.rows[1]![LENGTH] = "300";
    const op = { kind: "move", ends: ["A.1", "B.1"], moving: 1 } as const;
    expect(detailsConflict(doc, op, "C.1")).toBeNull();
    // along the same one the length goes with it, and the pin says another
    expect(detailsConflict(doc, op, "B.2")?.differences).toMatchObject([{ start: "500", target: "300" }]);
    for (const [prefer, length] of [
      ["start", "500"],
      ["target", "300"],
    ] as const) {
      const answered = structuredClone(doc);
      moveWireEnd(answered, op.ends, 1, "B.2", prefer);
      expect(cutList(answered)).toEqual([`A.1 B.2 ${length}`]);
    }
  });

  /** The same drawing with a length waiting on a pin, and a colour if the window is to ask about something. */
  const waiting = (doc: HarnessDoc, name: string, row: number, length: string, color = ""): HarnessDoc => {
    Object.assign(doc.tables.find((x) => x.title === name)!.rows[row]!, { [LENGTH]: length, [COLOR]: color });
    return doc;
  };

  it.each([
    [1, "A"],
    [0, "B"],
  ] as const)("to another connector does not take the length waiting there, end %i", (moving, stays) => {
    const doc = waiting(wired(), "C", 0, "300");
    expect(moveWireEnd(doc, ["A.1", "B.1"], moving, "C.1")).toEqual({ ok: true, unmeasured: true });
    expect([pinsOf(doc, stays)[0], pinsOf(doc, "C")[0]]).toEqual(["C.1", `${stays}.1`]);
    expect(cutList(doc)).toEqual([`${stays}.1 C.1 ?`]);
    // one that had none was measured by nobody else
    const none = waiting(wired(""), "C", 0, "300");
    expect(moveWireEnd(none, ["A.1", "B.1"], moving, "C.1")).toEqual({ ok: true });
    expect([pinsOf(none, stays)[0], pinsOf(none, "C")[0]]).toEqual(["C.1 300", `${stays}.1 300`]);
  });

  it("does not take it when the end that stays is a splice either", () => {
    const spliced = (length: string): HarnessDoc =>
      waiting(drawing({ B: [["1", "S1", length]], C: FREE }), "C", 0, "300");
    const doc = spliced("400");
    expect(moveWireEnd(doc, ["B.1", "S1"], 0, "C.1")).toEqual({ ok: true, unmeasured: true });
    expect([pinsOf(doc, "B")[0], pinsOf(doc, "C")[0]]).toEqual(["", "S1"]);
    const none = spliced("");
    expect(moveWireEnd(none, ["B.1", "S1"], 0, "C.1")).toEqual({ ok: true });
    expect(cutList(none)).toEqual(["C.1 S1 300"]);
  });

  it.each(["", "C"])(
    "does not take it from a pin that said it had the wire already (untracked: %j)",
    (loose) => {
      const doc = drawing(
        { A: [["1", "B.1", "500"]], B: [["1", "A.1", "500"]], C: [["1", "A.1", "700"]] },
        {},
        loose,
      );
      expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1")).toEqual({ ok: true, unmeasured: true });
      expect(cutList(doc)).toEqual(["A.1 C.1 ?"]);
    },
  );

  it.each([
    [1, "B", "B.2", "500"],
    [0, "A", "A.2", "650"],
  ] as const)(
    "does not settle two ends that disagree by a question about the colour, end %i",
    (moving, name, to, length) => {
      for (const prefer of ["start", "target"] as const) {
        const doc = waiting(wired("500", "650"), name, 1, length, "blue");
        doc.tables[moving ? 0 : 1]!.rows[0]![COLOR] = "red";
        const op = { kind: "move", ends: ["A.1", "B.1"], moving } as const;
        expect(detailsConflict(doc, op, to)?.differences.map((d) => d.label)).toEqual(["Colour"]);
        expect(moveWireEnd(doc, op.ends, moving, to, prefer)).toEqual({ ok: true });
        expect([pinsOf(doc, "A").join(), pinsOf(doc, "B").join()]).toEqual(
          moving ? ["B.2 500,", ",A.1 650"] : [",B.1 500", "A.2 650,"],
        );
        expect(disagree(doc)).toHaveLength(1);
      }
    },
  );

  it("settles them when the length is what was asked about, and the pin's was picked", () => {
    const doc = waiting(wired("500", "650"), "B", 1, "300");
    moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2", "target");
    expect(cutList(doc)).toEqual(["A.1 B.2 300"]);
  });

  it("asks about the length the wire has, and not one waiting on a pin that says nothing of it", () => {
    const doc = drawing({ A: [["1", "", "300"]], B: [["1", "A.1", "500"], ["2"]] });
    waiting(doc, "B", 1, "300");
    const op = { kind: "move", ends: ["A.1", "B.1"], moving: 1 } as const;
    expect(detailsConflict(doc, op, "B.2")?.differences).toMatchObject([{ start: "500", target: "300" }]);
  });

  it("gives the wire the length that was picked, from a table that is not tracked too", () => {
    const moved = waiting(wired("500", "500", "B"), "B", 1, "300");
    moveWireEnd(moved, ["A.1", "B.1"], 1, "B.2", "target");
    expect(cutList(moved)).toEqual(["A.1 B.2 300"]);
    const made = drawing({ A: [["1", "", "500"]], B: [["1", "", "300"]] }, {}, "B");
    connectEnds(made, "A.1", "B.1", "target");
    expect(cutList(made)).toEqual(["A.1 B.1 300"]);
  });

  it.each([
    ["a splice", "S1", [], ""],
    ["a pin that does not say so", "C.1", [["1"]], "C"],
  ] as [string, string, Pin[], string][])(
    "onto %s the pin already has a wire to is refused, and both stay",
    (_name, to, C, loose) => {
      const two: Pin[] = [
        ["1", to, "300"],
        ["1", "B.1", "500"],
      ];
      const store = new Store();
      store.load(drawing({ A: two, B: [["1", "A.1", "500"]], C }, {}, loose));
      const before = JSON.stringify(store.doc);
      const refused = { ok: false, reason: "occupied", other: "A.1" };
      const changed = store.edit((doc) => {
        expect(moveWireEnd(doc, ["A.1", "B.1"], 1, to)).toEqual(refused);
        expect(moveWireEnd(doc, ["B.1", "A.1"], 0, to)).toEqual(refused);
      });
      expect([changed, store.canUndo, JSON.stringify(store.doc)]).toEqual([false, false, before]);
    },
  );

  it("onto a pin whose own wire comes to this one's free row is refused as well", () => {
    const doc = drawing({
      A: [["1", "B.1", "500"], ["1"]],
      B: [["1", "A.1", "500"]],
      C: [["1", "A.1", "700"]],
    });
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "C.1")).toMatchObject({ ok: false, reason: "occupied" });
    expect(cutList(doc)).toEqual(["A.1 B.1 500", "C.1 A.1 700"]);
  });

  it("does not write over the other wire of a pin with two", () => {
    const doc = drawing({
      A: [
        ["1", "B.1", "500"],
        ["1", "C.1", "700"],
      ],
      B: [["1", "A.1", "500"]],
      C: [["1"]],
    });
    connectEnds(doc, "A.1", "C.1");
    expect([pinsOf(doc, "A"), pinsOf(doc, "C")]).toEqual([["B.1 500", "C.1 700"], ["A.1 700"]]);
  });
});

describe("deleting what a wire was measured from", () => {
  /** The table of A under another title, so that it goes by that once A is gone. */
  const titled = (title: string, doc = wired()): HarnessDoc => {
    doc.tables[0]!.title = title;
    return doc;
  };
  const lengths = (doc: HarnessDoc): string[] => doc.tables.flatMap((x) => x.rows.map((row) => row[LENGTH]!));

  it.each([
    ["with nothing written", ""],
    ["that names the connector only", "A"],
  ])("a pin the type does not have clears its far end, one %s", (_name, back) => {
    const doc = drawing({ A: [["1"], ["8", "B.1", "500"]], B: [["1", back, "500"]], C: FREE });
    setConnectorType(doc, "tA", "dtm-2s");
    expect(pinsOf(doc, "B")).toEqual([back]);
    if (back) return;
    connectEnds(doc, "B.1", "C.1");
    expect(cutList(doc)).toEqual(["B.1 C.1 ?"]);
  });

  it("leaves the length waiting on the free row of a pin whose other wire goes", () => {
    const pins = (): HarnessDoc =>
      drawing({
        B: [
          ["1", "", "300"],
          ["1", "A.8", "500"],
        ],
        A: [["1"], ["8", "B.1", "500"]],
      });
    const typed = pins();
    setConnectorType(typed, "tA", "dtm-2s");
    const deleted = pins();
    deleteConnector(deleted, "A", "nA");
    for (const doc of [typed, deleted]) expect(pinsOf(doc, "B")).toEqual(["300", ""]);
  });

  it("clears both ends when the table goes by its title after its connector", () => {
    const doc = titled("X");
    expect(deleteFromSheet(doc, "node", "nA")).toEqual({ wires: 0, lengthsCleared: true });
    expect(lengths(doc).join("")).toBe("");
    expect(cutList(doc)).toEqual(["X.1 B.1 ?", "B.1 A.1 ?"]);
  });

  it("does so too when the connector goes with its last branch", () => {
    const doc = titled("X");
    doc.nodes.find((n) => n.id === "nA")!.kind = "junction";
    doc.segments.push({ id: "s", a: "nA", b: "nB", len: "", refs: "" });
    expect(deleteFromSheet(doc, "segment", "s").lengthsCleared).toBe(true);
    expect(cutList(doc)).toEqual(["X.1 B.1 ?", "B.1 A.1 ?"]);
  });

  it("keeps them when the title is the same name", () => {
    for (const title of ["A", "A pin-out"]) {
      const doc = titled(title);
      expect(deleteFromSheet(doc, "node", "nA")).toEqual({ wires: 0 });
      expect(cutList(doc)).toEqual(["A.1 B.1 500"]);
    }
  });

  it("does not leave them for the next connector of a table with no title", () => {
    const doc = titled("");
    deleteFromSheet(doc, "node", "nA");
    linkTable(doc, "tA", "nC");
    expect(cutList(doc)).toContain("C.1 B.1 ?");
  });

  it("does not settle two ends that disagree by deleting the table of one", () => {
    const doc = wired("500", "650");
    expect(deleteFromSheet(doc, "table", "tA")).toEqual({ wires: 0, lengthsCleared: true });
    expect(cutList(doc)).toEqual(["B.1 A.1 ?"]);
    const agreed = wired();
    expect(deleteFromSheet(agreed, "table", "tA")).toEqual({ wires: 0 });
    expect(cutList(agreed)).toEqual(["B.1 A.1 500"]);
    // through a joint each end is a wire of its own
    const two = mated("500", "300");
    expect(deleteFromSheet(two, "table", "tA")).toEqual({ wires: 0 });
    expect(pinsOf(two, "B")[0]).toBe("A.1 300");
  });

  it("clears the length to a splice from a text that stays, and not to one with a longer name", () => {
    const doc = drawing({
      A: [
        ["1", "S1 → W1", "500"],
        ["2", "S10 → W1", "600"],
        ["3", "S1", "700"],
      ],
    });
    expect(deleteFromSheet(doc, "node", "nS1")).toEqual({ wires: 1, lengthsCleared: true });
    expect(pinsOf(doc, "A")).toEqual(["S1 → W1", "S10 → W1 600", ""]);
  });

  it("is told, and is one step to undo and redo", () => {
    const store = new Store();
    const said: string[] = [];
    const app = {
      t,
      store,
      toast: { show: (text: string) => said.push(text) },
      refreshProps: () => undefined,
    } as unknown as AppContext;
    store.load(titled("X"));
    const before = JSON.stringify(store.doc);
    removeEntity(app, "node", "nA");
    expect(said).toEqual([t("toast.lengthsCleared")]);
    const after = JSON.stringify(store.doc);
    store.undo();
    expect([JSON.stringify(store.doc), store.canUndo]).toEqual([before, false]);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
    store.load(wired());
    said.length = 0;
    removeEntity(app, "table", "tA");
    expect(said).toEqual([]);
  });
});

describe("typing where a wire goes", () => {
  it("takes the length from the end that was left, and leaves the rest of its row", () => {
    const doc = wired();
    doc.tables[1]!.rows[0]![COLOR] = "red";
    expect(type(doc, "A", 0, TO, "C")).toMatchObject({ unmeasured: true });
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[0]]).toEqual(["C.1", "A.1"]);
    expect(doc.tables[1]!.rows[0]![COLOR]).toBe("red");
  });

  it("takes it along to another pin of the same connector", () => {
    const doc = wired();
    expect(type(doc, "A", 0, PIN, "2").unmeasured).toBeUndefined();
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")]).toEqual(["B.2 500", ["A.1", "A.1 500"]]);
  });

  it("does not pick up the length of a pin it passes through, or is sent to", () => {
    const doc = wired();
    doc.tables[2]!.rows[0]![LENGTH] = "300";
    doc.tables[2]!.rows[2]![LENGTH] = "250";
    type(doc, "A", 0, TO, "C"); // C.1, on the way to C.2
    expect(pinsOf(doc, "A")[0]).toBe("C.1");
    type(doc, "A", 0, PIN, "2");
    expect(cutList(doc)).toContain("A.1 C.2 ?");
    type(doc, "A", 0, PIN, "3");
    expect(pinsOf(doc, "A")[0]).toBe("C.3");
  });

  it("leaves the length of a wire that another row of the pin still has", () => {
    const twice: Pin[] = [
      ["1", "B.1", "500"],
      ["1", "B.1", "500"],
    ];
    const doc = drawing({ A: twice, B: [["1", "A.1", "500"]], C: FREE });
    type(doc, "A", 1, TO, "C");
    expect([pinsOf(doc, "A"), pinsOf(doc, "B")]).toEqual([["B.1 500", "C.1"], ["A.1 500"]]);
    // to another pin of the same connector it is a second wire all the same, and nobody measured it
    const along = drawing({ A: twice, B: [["1", "A.1", "500"], ["2"]] });
    expect(type(along, "A", 1, PIN, "2")).toMatchObject({ unmeasured: true });
    expect([pinsOf(along, "A"), pinsOf(along, "B")]).toEqual([
      ["B.1 500", "B.2"],
      ["A.1 500", "A.1"],
    ]);
  });

  it("does take the length waiting on the pin of a wire that is made by it", () => {
    const doc = drawing({ A: FREE, B: [["1", "", "300"]] });
    type(doc, "A", 0, TO, "B.1");
    expect(cutList(doc)).toEqual(["A.1 B.1 300"]);
  });

  it.each([
    ["GND frame", "GND engine"],
    ["Unità1", "Unità2"],
    ["S1 → W1", "S1 → W2"],
  ])("tells %s from %s", (from, to) => {
    const doc = drawing({ A: [["1", from, "500"]] });
    expect(type(doc, "A", 0, TO, to)).toMatchObject({ unmeasured: true });
    expect(pinsOf(doc, "A")).toEqual([to]);
  });

  it("clears both ends when it is emptied, a half-written one included", () => {
    const doc = wired();
    expect(type(doc, "A", 0, TO, "")).toMatchObject({ unmeasured: true });
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[0]]).toEqual(["", "A.1"]);
    const half = drawing({ A: [["1", "B.1", "500"]], B: [["1", "A", "500"]] });
    type(half, "A", 0, TO, "");
    expect(pinsOf(half, "B")).toEqual(["A"]);
  });

  it("has the length at both ends or at neither after a wrong connector is put right", () => {
    const doc = wired();
    type(doc, "A", 0, TO, "C");
    type(doc, "A", 0, TO, "B");
    expect([pinsOf(doc, "A")[0], pinsOf(doc, "B")[0]]).toEqual(["B.1", "A.1"]);
    type(doc, "A", 0, LENGTH, "480");
    expect(cutList(doc)).toContain("A.1 B.1 480");
  });

  it("does not say a dash was a length", () => {
    const doc = wired("-");
    expect(type(doc, "A", 0, TO, "C").unmeasured).toBeUndefined();
  });

  it("is one step to undo and redo, and none when nothing is changed", () => {
    const store = new Store();
    store.load(wired());
    const before = JSON.stringify(store.doc);
    expect(store.edit((doc) => void type(doc, "A", 0, TO, "B"))).toBe(false);
    expect(store.canUndo).toBe(false);
    store.edit((doc) => void type(doc, "A", 0, TO, "C"));
    const after = JSON.stringify(store.doc);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
  });
});

describe("clearing a length", () => {
  it("reaches an end that only names the connector, and is not brought back by it", () => {
    const doc = drawing({ A: [["1", "B.1", "500"]], B: [["1", "A", "500"]] });
    type(doc, "A", 0, LENGTH, "");
    expect(cutList(doc)).toEqual(["A.1 B.1 ?"]);
    type(doc, "A", 0, NOTES, "x");
    expect([pinsOf(doc, "A"), pinsOf(doc, "B")]).toEqual([["B.1"], ["A.1"]]);
  });

  it("does not clear that of the second wire of a pin", () => {
    const doc = drawing({
      A: [
        ["1", "B.1", "500"],
        ["1", "C.1", "700"],
      ],
      B: [["1", "A.1", "500"]],
      C: [["1", "A.1", "700"]],
    });
    type(doc, "B", 0, LENGTH, "");
    expect(pinsOf(doc, "A")).toEqual(["B.1", "C.1 700"]);
    type(doc, "C", 0, LENGTH, "650");
    expect(pinsOf(doc, "A")).toEqual(["B.1", "C.1 650"]);
  });
});

describe("a table that is not tracked", () => {
  it("is not given the length of a wire it does not have", () => {
    const doc = drawing({ A: [["1", "B.1", "500"]], B: FREE }, {}, "B");
    moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2");
    expect([pinsOf(doc, "A"), pinsOf(doc, "B")]).toEqual([["B.2 500"], ["", "", ""]]);
    const asked = drawing({ A: [["1", "B.1", "500"]], B: [["1"], ["2", "", "300"]] }, {}, "B");
    moveWireEnd(asked, ["A.1", "B.1"], 1, "B.2", "start");
    expect(pinsOf(asked, "B")).toEqual(["", "300"]);
    const made = drawing({ A: [["1", "", "500"]], B: [["1", "", "300"]] }, {}, "B");
    connectEnds(made, "A.1", "B.1", "start");
    expect([pinsOf(made, "A"), pinsOf(made, "B")]).toEqual([["B.1 500"], ["300"]]);
  });

  it("does not hide two ends that disagreed: then the wire has no length", () => {
    const doc = wired("500", "650", "B");
    expect(moveWireEnd(doc, ["A.1", "B.1"], 1, "B.2")).toEqual({ ok: true, unmeasured: true });
    expect(cutList(doc)).toEqual(["A.1 B.2 ?"]);
  });

  it("keeps no length on a pin whose wire is gone", () => {
    const written = (): HarnessDoc => drawing({ A: [["1", "B.1", "500"]], B: [["1", "", "500"]] }, {}, "B");
    const out = written();
    disconnectWire(out, ["A.1", "B.1"]);
    const deleted = written();
    deleteConnector(deleted, "A", "nA");
    const typed = written();
    type(typed, "A", 0, TO, "");
    for (const doc of [out, deleted, typed]) expect(pinsOf(doc, "B")).toEqual([""]);
  });
});

/** A and B on either side of a pair that is plugged together. */
const mated = (a: string, b: string): HarnessDoc => {
  const doc = drawing({ A: [["1", "B.1", a], ["2"]], B: [["1", "A.1", b], ["2"]], C: FREE });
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

describe("a wire across mated connectors", () => {
  const ends = (doc: HarnessDoc) => [pinsOf(doc, "A"), pinsOf(doc, "B")];

  it("is two wires, and what is typed at one end is not written at the other", () => {
    const doc = mated("500", "300");
    type(doc, "A", 0, LENGTH, "650");
    expect(ends(doc)).toEqual([
      ["B.1 650", ""],
      ["A.1 300", ""],
    ]);
    type(doc, "A", 0, LENGTH, "");
    expect(pinsOf(doc, "B")[0]).toBe("A.1 300");
    type(doc, "A", 0, NOTES, "x");
    expect(pinsOf(doc, "A")[0]).toBe("B.1");
  });

  it("keeps the length of the side that is not touched", () => {
    const moved = mated("500", "300");
    moveWireEnd(moved, ["A.1", "B.1"], 1, "B.2");
    expect(ends(moved)).toEqual([
      ["B.2 500", ""],
      ["", "A.1 300"],
    ]);
    const loose = mated("500", "300");
    loose.tables[1]!.autoLink = false;
    expect(moveWireEnd(loose, ["A.1", "B.1"], 1, "B.2")).toEqual({ ok: true, unmeasured: true });
    expect(ends(loose)).toEqual([
      ["B.2 500", ""],
      ["", ""],
    ]);
    const half = mated("500", "");
    moveWireEnd(half, ["A.1", "B.1"], 1, "B.2");
    expect(pinsOf(half, "B")).toEqual(["", "A.1"]);
    const typed = mated("500", "300");
    type(typed, "A", 0, TO, "C");
    expect(pinsOf(typed, "B")[0]).toBe("A.1 300");
  });

  it("asks about the length of the side that is moved across mated connectors, and not the other", () => {
    const doc = mated("500", "300");
    const op = { kind: "move", ends: ["A.1", "B.1"], moving: 1 } as const;
    doc.tables[1]!.rows[1]![LENGTH] = "300";
    expect(detailsConflict(doc, op, "B.2")).toBeNull();
    doc.tables[1]!.rows[1]![LENGTH] = "450";
    expect(detailsConflict(doc, op, "B.2")?.differences).toMatchObject([{ start: "300", target: "450" }]);
  });
});

describe("a pin table given to another connector", () => {
  it("loses the lengths measured from the one it had", () => {
    const doc = wired();
    expect(linkTable(doc, "tA", "nS1")).toBe(true);
    expect(doc.tables[0]!.node).toBe("nS1");
    expect(doc.tables[0]!.rows.map((row) => row[LENGTH])).toEqual(["", ""]);
  });

  it("keeps them when it goes by the same name, linked or not", () => {
    const doc = wired();
    expect(linkTable(doc, "tA")).toBe(false);
    expect(doc.tables[0]!.node).toBeUndefined();
    expect(linkTable(doc, "tA", "nA")).toBe(false);
    expect(cutList(doc)).toEqual(["A.1 B.1 500"]);
  });
});

describe("what the person is told", () => {
  let store: Store;
  let said: string[];
  let app: AppContext;
  const load = (doc: HarnessDoc): void => store.load(doc);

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
      dialogs: {
        choose: (o: { choices: { value: unknown }[] }) => Promise.resolve(o.choices[0]!.value),
        confirm: () => Promise.resolve(true),
      },
      focusNet: () => undefined,
      schematic: { fitView: () => undefined },
    } as unknown as AppContext;
  });
  afterEach(() => vi.unstubAllGlobals());
  const run = (items: MenuItem[], label: string): void => {
    const item = items.find((i) => "label" in i && i.label === label);
    if (!item || !("run" in item)) throw new Error(`no ${label}`);
    item.run();
  };
  /** Types in the To cell, by the entry of its list that opens it for that. */
  const typeTo = (value: string): void => {
    editOnSheet(app, { selection: { type: "table", id: "tA" }, row: 0, col: TO });
    run(menu.items, t("wireTo.type"));
    editor.options!.onCommit(value, "none");
  };

  it("when a wire is typed to another connector, and when it is typed away", () => {
    load(wired());
    typeTo("C");
    expect(said).toContain(t("toast.lengthDropped"));
    load(wired());
    said.length = 0;
    typeTo("");
    expect(said).toContain(t("toast.lengthWireOut"));
    expect(said).not.toContain(t("toast.lengthDropped"));
  });

  it("when a wire is sent to another connector from the list, but not along its own", async () => {
    load(wired());
    await wireRow(app, { tableId: "tA", row: 0 }, "C.1");
    expect(said).toEqual([t("toast.rewire.moved", { from: "A.1", to: "C.1" }), t("toast.lengthDropped")]);
    load(wired());
    said.length = 0;
    await wireRow(app, { tableId: "tA", row: 0 }, "B.2");
    expect(said).toEqual([t("toast.rewire.moved", { from: "A.1", to: "B.2" })]);
    expect(cutList(store.doc)).toEqual(["A.1 B.2 500"]);
  });

  it("when a text gives way to a wire, whose length it was not", async () => {
    load(drawing({ A: [["1", "S1 → W1", "500"]], B: FREE }));
    const before = JSON.stringify(store.doc);
    await wireRow(app, { tableId: "tA", row: 0 }, "B.1");
    expect(cutList(store.doc)).toEqual(["A.1 B.1 ?"]);
    expect(said).toContain(t("toast.lengthDropped"));
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("without a question about the length of that text", async () => {
    const choose = vi.spyOn(app.dialogs, "choose");
    load(drawing({ A: [["1", "S1 → W1", "500"]], B: [["1", "", "300"]] }));
    await wireRow(app, { tableId: "tA", row: 0 }, "B.1");
    expect(choose).not.toHaveBeenCalled();
    expect(cutList(store.doc)).toEqual(["A.1 B.1 300"]);
  });

  it("nothing of a length that was typed before the wire was made, which stays", async () => {
    load(drawing({ A: [["1", "", "500"]], B: FREE }));
    await wireRow(app, { tableId: "tA", row: 0 }, "B.1");
    expect(cutList(store.doc)).toEqual(["A.1 B.1 500"]);
    expect(said).toEqual([t("toast.rewire.made", { from: "A.1", to: "B.1" })]);
  });

  it.each([
    ["the list", () => unwireRow(app, { tableId: "tA", row: 0 })],
    ["Delete", () => clearCell(app, "tA", 0, TO)],
  ])("a text taken out with %s takes its length along", (_name, clear) => {
    load(drawing({ A: [["1", "S1 → W1", "500"]] }));
    clear();
    expect(pinsOf(store.doc, "A")).toEqual([""]);
  });

  it("when a net is wired afresh, in the same message", async () => {
    const nets = { nets: [{ name: "P", color: "" }] };
    const net = (length: string): HarnessDoc =>
      drawing({ A: [["1", "B.1", length, "P"]], B: [["1", "A.1", length, "P"]] }, nets);
    expect(connectNet(net("500"), "P", true)).toMatchObject({ removed: 1, unmeasured: true });
    expect(connectNet(net("-"), "P", true)).toMatchObject({ removed: 1, unmeasured: false });
    load(net("500"));
    await connectNetFlow(app, "P", true);
    expect(said.join()).toContain(t("toast.netLengths"));
    expect(cutList(store.doc)).toEqual(["A.1 B.1 ?"]);
  });

  /** Drops the B.1 end of the wire A.1 to B.1 on the first pin of a box of the schematic. */
  const drop = async (box: string, answer: "start" | "splice" = "start"): Promise<void> => {
    const model = buildSchematic(store.doc);
    const wire = model.wires[0]!;
    const end = String([wire.fromLabel, wire.toLabel].indexOf("B.1"));
    class Handle {
      closest = (selector: string): unknown =>
        selector.includes('"end"')
          ? { getAttribute: (name: string) => (name === "data-wire" ? wire.id : end) }
          : null;
    }
    vi.stubGlobal("Element", Handle);
    vi.stubGlobal("window", { addEventListener: () => undefined });
    vi.stubGlobal("document", { addEventListener: () => undefined });
    const on: Record<string, (ev: object) => void> = {};
    const schematic = {
      model: () => model,
      screenToWorld: (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX, y: ev.clientY }),
      requestRedraw: () => undefined,
    } as unknown as SchematicRenderer;
    const svg = {
      addEventListener: (name: string, fn: (ev: object) => void) => (on[name] = fn),
      setPointerCapture: () => undefined,
      hasPointerCapture: () => false,
    } as unknown as SVGSVGElement;
    attachSchematicInteraction({
      store,
      schematic,
      svg,
      onFocusChange: () => undefined,
      notify: (message) => said.push(message),
      askDetails: () => Promise.resolve(answer),
    });
    const spot = model.byName.get(box)!;
    const at = (clientX: number, clientY: number): object => ({
      pointerId: 1,
      button: 0,
      target: new Handle(),
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      clientX,
      clientY,
    });
    const pin = at(spot.x + spot.w / 2, spot.y + portOffset(spot, 0));
    on["pointerdown"]!(at(-500, -500));
    on["pointermove"]!(pin);
    on["pointerup"]!(pin);
    await Promise.resolve();
  };

  it("when a wire is dragged to another connector in the schematic, or joined there through a splice", async () => {
    load(wired());
    await drop("C");
    expect(cutList(store.doc)).toEqual(["A.1 C.1 ?"]);
    expect(said).toContain(t("toast.lengthDropped"));

    said.length = 0;
    const doc = wired();
    doc.tables[0]!.rows[0]![COLOR] = "red";
    doc.tables[2]!.rows[0]![COLOR] = "blue";
    load(doc);
    await drop("C", "splice");
    expect(pinsOf(store.doc, "A")[0]).toBe("S2");
    expect(said).toContain(t("toast.lengthDropped"));

    said.length = 0;
    load(wired("-"));
    await drop("C");
    expect(said).toEqual([t("toast.rewire.moved", { from: "A.1", to: "C.1" })]);
  });

  /** A.1 to B.1, and a node X that has no table of its own. */
  const spare = (node: object, tableNode: string | undefined): HarnessDoc => {
    const doc = wired();
    const nodes = [...doc.nodes, { id: "nX", x: 0, y: 300, ...node }];
    return normalizeDoc({
      ...doc,
      nodes,
      tables: doc.tables.map((x) => (x.id === "tA" ? { ...x, node: tableNode } : x)),
    });
  };
  const relinked = (): void => {
    expect(store.doc.tables[0]).toMatchObject({ node: "nX", rows: [{ [LENGTH]: "" }, {}] });
    expect(said).toContain(t("toast.lengthsRelinked"));
    store.undo();
    expect(cutList(store.doc)).toEqual(["A.1 B.1 500"]);
  };

  it("when a table is linked to another connector", () => {
    load(spare({ kind: "connector", name: "X" }, "nA"));
    vi.stubGlobal("window", { innerWidth: 800, innerHeight: 600 });
    run(tableItems(app, "tA"), t("menu.linkToConnector"));
    run(menu.items, "X");
    relinked();
  });

  it("when a connector is merged into one with another name", () => {
    load(spare({ kind: "connector", name: "X" }, "nA"));
    store.select({ type: "node", id: "nA" });
    store.toggle({ type: "node", id: "nX" });
    run(nodeItems(app, "nX"), t("menu.mergeNodes", { n: 2 }));
    relinked();
  });

  it("when a table is picked for a node that keeps another name", async () => {
    // the table belongs to nothing, and a junction has the name the node would take from it
    const doc = spare({ kind: "connector", name: "X", style: "splice" }, undefined);
    doc.nodes[0]!.kind = "junction";
    load(doc);
    run(nodeItems(app, "nX"), `○ ${t("menu.connector")}`);
    await Promise.resolve();
    relinked();
  });

  it("that joining through a splice clears the length of the wire that was there, as it does", () => {
    const doc = drawing({ A: [["1", "B.1", "500"]], B: [["1", "A.1", "500"]], C: [["1", "", "300"]] });
    const op = { kind: "move", ends: ["A.1", "B.1"], moving: 1 } as const;
    expect(connectViaSplice(doc, op, "C.1")).toMatchObject({ ok: true, unmeasured: true });
    // the pin it was dropped on had no wire, and what was measured for one stays
    expect([pinsOf(doc, "A"), pinsOf(doc, "B"), pinsOf(doc, "C")]).toEqual([["S2"], [""], ["S2 300"]]);
    expect(en["dialog.wireDetails.body"]).toMatch(/length of a wire that was already there is cleared/);
    expect(italian["dialog.wireDetails.body"]).toMatch(/lunghezza di un filo che c'era già viene tolta/);
  });
});
