/** The lengths typed for the wires of a CAN bus, of a cable and across a joint, and what is said about them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { autoLinkAll } from "@/core/autolink";
import { addCableColumn, cableStates, cutLengths, setWireCable } from "@/core/cables";
import { busLegs, canBuses, measureBus, type BusPart } from "@/core/canbus";
import {
  addLineNodes,
  awaitsLength,
  canTrunks,
  rejoinTrunk,
  spliceLine,
  type LineNode,
} from "@/core/cansplice";
import { cell, tableColumns } from "@/core/cavity";
import { writeCell } from "@/core/celledit";
import { routedWireList } from "@/core/factories";
import { normalizeDoc } from "@/core/normalize";
import { deleteFromSheet } from "@/core/rewire";
import { crossesJoint, routeWires, wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import type { HarnessDoc, Issue } from "@/core/types";
import { builtinRules, validateDoc, type ValidationContext } from "@/core/validate";
import { wireListRows } from "@/core/wirelist";
import { t, type Translate } from "@/i18n";
import { drawBus, legLength } from "@/render/canbus";
import { tellSpliced } from "@/ui/cansplice";
import { createCommandRegistry, registerBuiltinCommands } from "@/ui/commands";
import { deleteConnectorFlow } from "@/ui/menus/connector";
import { removeEntity } from "@/ui/menus/edit";
import { FakeElement, fakeDocument } from "./fakedom";

// off as it ships, and turned on by the tests of what is behind it
const branches = vi.hoisted(() => ({ cut: false }));
vi.mock("@/core/cutsource", () => ({
  get CUT_FROM_BRANCHES() {
    return branches.cut;
  },
}));
vi.mock("@/core/cables", { spy: true });

afterEach(() => {
  branches.cut = false;
  vi.unstubAllGlobals();
});

type Pair = [h: string, l: string];
const HEAD = ["Cavity", "Net", "Length (mm)", "To", "PIN"];

/** A and B at the ends of a branch with a CAN pair between them, and C beside it. */
function bus(atA: Pair = ["", ""], atB: Pair = atA, len = "1000 mm"): HarnessDoc {
  const node = (id: string, x: number, y = 0) => ({ id: `n${id}`, x, y, kind: "connector", name: id });
  const pins = (name: string, rows: string[][]) => ({
    id: `t${name}`,
    kind: "table",
    title: name,
    node: `n${name}`,
    head: HEAD,
    rows,
  });
  return normalizeDoc({
    nodes: [node("A", 0), node("B", 1000), node("C", 500, 300)],
    segments: [{ id: "s", a: "nA", b: "nB", len }],
    tables: [
      pins("A", [
        ["1", "CAN_H", atA[0], "B", "3"],
        ["2", "CAN_L", atA[1], "B", "4"],
      ]),
      pins("B", [
        ["3", "CAN_H", atB[0], "A", "1"],
        ["4", "CAN_L", atB[1], "A", "2"],
      ]),
      pins("C", [
        ["1", "", "", "", ""],
        ["2", "", "", "", ""],
      ]),
    ],
    nets: ["CAN_H", "CAN_L"].map((name) => ({ name, color: "", join: "splice" })),
  });
}
/** The same with H and L in one cable. */
function cabled(...args: Parameters<typeof bus>): HarnessDoc {
  const doc = bus(...args);
  addCableColumn(doc, "Cable");
  setWireCable(doc, ["A.1", "B.3"], "BUS", "twistedShielded");
  setWireCable(doc, ["A.2", "B.4"], "BUS", "twistedShielded");
  return doc;
}
const NODE: LineNode = { connector: "C", pins: { H: "1", L: "2" }, stub: "200 mm" };
function splice(doc: HarnessDoc, node?: LineNode, segment = "s", lengths: Pair = ["400 mm", "600 mm"]) {
  const at = { segment, share: 0.4, lengths };
  const out = spliceLine(doc, t, at, canTrunks(doc, segment)[0]!, node ? [node] : []);
  if (!out.ok) throw new Error(out.reason);
  return out;
}

const tableOf = (doc: HarnessDoc, name: string) => doc.tables.find((x) => x.title === name)!;
/** Types a length at a pin, as in the table. */
function type(doc: HarnessDoc, name: string, row: number, value: string): void {
  const table = tableOf(doc, name);
  writeCell(doc, table.id, row, tableColumns(table).length!, value);
}
const typeBoth = (doc: HarnessDoc, name: string, value: string): void =>
  [0, 1].forEach((row) => type(doc, name, row, value));
function dropColumn(doc: HarnessDoc, name: string): void {
  const table = tableOf(doc, name);
  const at = tableColumns(table).length!;
  for (const cells of [table.head!, ...table.rows]) cells.splice(at, 1);
}
/** Empties where the wires of a connector go, which its other end still says, and types a length on its pins. */
function loosen(doc: HarnessDoc, name: string, value: string): void {
  const table = tableOf(doc, name);
  const { dest, destPin } = tableColumns(table);
  for (const row of [0, 1]) for (const col of [dest!, destPin!]) writeCell(doc, table.id, row, col, "");
  typeBoth(doc, name, value);
}
const written = (doc: HarnessDoc, name: string): string[] => {
  const table = tableOf(doc, name);
  return table.rows.map((row) => cell(row, tableColumns(table).length));
};
const cutTo = (doc: HarnessDoc) => wireRowsWithLength(doc).map((w) => w.lengthMm);
/** Texts by their keys and what is filled in, whatever the language. */
const keys: Translate = (key, params) => [key, ...Object.values(params ?? {})].join(" ");
const issues = (doc: HarnessDoc, rule = "wire-lengths"): Issue[] =>
  validateDoc(doc, (key) => key).filter((i) => i.rule === rule);
const problems = (doc: HarnessDoc): string[] => issues(doc).map((i) => i.message);
const part = (doc: HarnessDoc): BusPart => canBuses(doc)[0]!.parts[0]!;
const legs = (doc: HarnessDoc) => busLegs(part(doc)).map((leg) => leg.lengthMm);
const trunkMm = (doc: HarnessDoc) => measureBus(part(doc)).trunkMm;
const cableMm = (doc: HarnessDoc) => cableStates(doc).map((s) => s.lengthMm);

describe("a trunk joined again", () => {
  it("adds up lengths that are only at the connectors", () => {
    const old = bus();
    const first = splice(old);
    // as the splice tables were before there was a column for lengths
    dropColumn(old, first.name);
    typeBoth(old, "A", "500");
    typeBoth(old, "B", "700");
    expect(deleteFromSheet(old, "node", first.splice).unmeasured).toBeUndefined();
    expect(cutTo(old)).toEqual([1200, 1200]);

    const untracked = bus();
    for (const name of ["A", "B"]) tableOf(untracked, name).autoLink = false;
    const second = splice(untracked);
    typeBoth(untracked, "A", "500");
    typeBoth(untracked, "B", "700");
    expect(written(untracked, second.name)).toEqual(["", "", "", ""]);
    deleteFromSheet(untracked, "node", second.splice);
    expect(cutTo(untracked)).toEqual([1200, 1200]);
  });

  it("adds up lengths that are only at the splice", () => {
    const doc = bus();
    const { splice: id, name } = splice(doc);
    tableOf(doc, name).autoLink = false;
    ["500", "700", "500", "700"].forEach((mm, row) => type(doc, name, row, mm));
    expect([...written(doc, "A"), ...written(doc, "B")]).toEqual(["", "", "", ""]);
    deleteFromSheet(doc, "node", id);
    expect(cutTo(doc)).toEqual([1200, 1200]);
  });

  it("keeps the whole length at the one end that has a column for it", () => {
    for (const [bare, other] of [
      ["A", "B"],
      ["B", "A"],
    ] as const) {
      const doc = bus();
      const { splice: id, name } = splice(doc);
      dropColumn(doc, bare);
      typeBoth(doc, other, "700");
      const rows = tableOf(doc, name).rows;
      rows.forEach((_, row) => {
        if (!written(doc, name)[row]) type(doc, name, row, "500");
      });
      expect(deleteFromSheet(doc, "node", id).unmeasured).toBeUndefined();
      expect(written(doc, other)).toEqual(["1200", "1200"]);
      expect(cutTo(doc)).toEqual([1200, 1200]);
    }
  });

  it("says so when neither end has a column for the length", () => {
    const doc = bus();
    const { splice: id, name } = splice(doc);
    for (const end of ["A", "B"]) dropColumn(doc, end);
    [0, 1, 2, 3].forEach((row) => type(doc, name, row, "500"));
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBe(true);
    expect(cutTo(doc)).toEqual([undefined, undefined]);
  });

  it("has no length when the two ends of a piece disagree, and says so", () => {
    const doc = bus();
    const { splice: id } = splice(doc);
    typeBoth(doc, "A", "410");
    typeBoth(doc, "B", "590");
    tableOf(doc, "A").autoLink = false;
    typeBoth(doc, "A", "300");
    expect(trunkMm(doc)).toBeNull();
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBe(true);
    expect(cutTo(doc)).toEqual([undefined, undefined]);
    expect([...written(doc, "A"), ...written(doc, "B")]).toEqual(["", "", "", ""]);
  });

  it("has no length when only one piece was measured, and says so", () => {
    const doc = bus();
    const { splice: id } = splice(doc);
    typeBoth(doc, "A", "410");
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBe(true);
    expect(cutTo(doc)).toEqual([undefined, undefined]);
  });

  it("does not take a length waiting on a pin for that of the whole wire", () => {
    for (const [held, loose] of [
      ["A", "B"],
      ["B", "A"],
    ] as const)
      for (const tracked of [true, false]) {
        const doc = bus();
        const { splice: id, name } = splice(doc);
        typeBoth(doc, held, "410");
        loosen(doc, loose, "590");
        if (!tracked) tableOf(doc, loose).autoLink = false;
        const alone = structuredClone(doc);
        expect(rejoinTrunk(alone, name)).toEqual({ ok: true, unmeasured: true });
        expect([...written(alone, "A"), ...written(alone, "B")]).toEqual(["", "", "", ""]);

        const store = new Store();
        store.load(doc);
        const before = JSON.stringify(store.doc);
        let removed = {};
        store.edit((d) => void (removed = deleteFromSheet(d, "node", id)));
        expect(removed).toEqual({ wires: 4, unmeasured: true });
        expect(cutTo(store.doc)).toEqual([undefined, undefined]);
        store.undo();
        expect(JSON.stringify(store.doc)).toBe(before);
        store.redo();
        // nor when it is tracked again and everything is brought in step
        delete tableOf(store.doc, loose).autoLink;
        store.edit(autoLinkAll);
        expect(cutTo(store.doc)).toEqual([undefined, undefined]);
        expect([...written(store.doc, "A"), ...written(store.doc, "B")]).toEqual(["", "", "", ""]);
      }
  });

  it("adds up what the splice says of a pin that does not say it, unless that says something else", () => {
    for (const [held, loose] of [
      ["A", "B"],
      ["B", "A"],
    ] as const)
      for (const [waiting, whole] of [
        ["", "1000"],
        ["590", "1000"],
        ["600", ""],
      ] as const) {
        const doc = bus();
        const { splice: id, name } = splice(doc);
        typeBoth(doc, held, "410");
        loosen(doc, loose, waiting);
        const joints = tableOf(doc, name);
        joints.autoLink = false;
        joints.rows.forEach((_, row) => {
          if (!written(doc, name)[row]) type(doc, name, row, "590");
        });
        expect(!!deleteFromSheet(doc, "node", id).unmeasured).toBe(!whole);
        autoLinkAll(doc);
        expect([...written(doc, "A"), ...written(doc, "B")]).toEqual([whole, whole, whole, whole]);
        const mm = whole ? 1000 : undefined;
        expect(cutTo(doc)).toEqual([mm, mm]);
      }
  });

  it("has no length when one end of a piece has text where the other has a length", () => {
    const doc = bus();
    const { splice: id } = splice(doc);
    typeBoth(doc, "A", "410");
    typeBoth(doc, "B", "590");
    tableOf(doc, "A").autoLink = false;
    typeBoth(doc, "A", "TBD");
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBe(true);
    expect(cutTo(doc)).toEqual([undefined, undefined]);
  });

  it("is not made of one piece written twice", () => {
    const doc = bus();
    const { splice: id, name } = splice(doc);
    typeBoth(doc, "A", "410");
    const { rows } = tableOf(doc, name);
    rows[1] = [...rows[0]!];
    rows[3] = [...rows[2]!];
    expect(deleteFromSheet(doc, "node", id).severed).toBe(true);
    expect(routeWires(doc)).toEqual([]);
    expect(written(doc, "A")).toEqual(["", ""]);
  });

  it("says nothing when no length was typed", () => {
    const doc = bus();
    expect(deleteFromSheet(doc, "node", splice(doc).splice)).toEqual({ wires: 4 });
    expect(cutTo(doc)).toEqual([undefined, undefined]);
  });

  it("takes the length of a cable for the wire of it that has none", () => {
    const doc = cabled();
    const { splice: id } = splice(doc);
    type(doc, "A", 0, "410");
    type(doc, "B", 1, "650");
    expect(cableMm(doc)).toEqual([410, 650]);
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBeUndefined();
    expect([written(doc, "A"), written(doc, "B")]).toEqual([
      ["1060", "1060"],
      ["1060", "1060"],
    ]);
    expect(cableMm(doc)).toEqual([1060]);
  });

  it("does not make a length out of two cables whose wires disagree", () => {
    const doc = cabled();
    const { splice: id } = splice(doc);
    // each wire adds up to 1110, and neither piece has a length
    type(doc, "A", 0, "410");
    type(doc, "A", 1, "500");
    type(doc, "B", 0, "700");
    type(doc, "B", 1, "610");
    expect(cableMm(doc)).toEqual([null, null]);
    expect(deleteFromSheet(doc, "node", id).unmeasured).toBe(true);
    expect(cableMm(doc)).toEqual([null]);
  });

  it("counts a piece by its branches only when those are what wires are cut to", () => {
    branches.cut = true;
    const doc = bus();
    const one = splice(doc);
    typeBoth(doc, "A", "500");
    expect(trunkMm(doc)).toBe(1100);
    expect(deleteFromSheet(doc, "node", one.splice).unmeasured).toBeUndefined();
    expect(cutTo(doc)).toEqual([1100, 1100]);

    const untyped = bus();
    deleteFromSheet(untyped, "node", splice(untyped).splice);
    expect(written(untyped, "A")).toEqual(["", ""]);
    expect(cutTo(untyped)).toEqual([1000, 1000]);
  });

  it("gives the cable its own name back, whichever splice goes first", () => {
    for (const order of [
      [0, 1],
      [1, 0],
    ]) {
      const doc = cabled();
      const before = structuredClone(doc.cables);
      const first = splice(doc);
      const beyond = doc.segments.find((s) => s.len === "600 mm")!;
      const both = [first, splice(doc, undefined, beyond.id, ["200 mm", "400 mm"])];
      expect(doc.cables).toHaveLength(3);
      for (const i of order) deleteFromSheet(doc, "node", both[i]!.splice);
      expect(doc.cables).toEqual(before);
      expect(routeWires(doc).map((r) => r.wire.cable)).toEqual(["BUS", "BUS"]);
      expect(issues(doc, "cables").map((i) => i.message)).toEqual(["validate.shieldOpen"]);
    }
  });

  it("is undone, as the splice is, to the very same drawing", () => {
    const store = new Store();
    store.load(cabled(["970", ""]));
    const whole = JSON.stringify(store.doc);
    let id = "";
    store.edit((doc) => void (id = splice(doc, NODE).splice));
    store.edit((doc) => type(doc, "A", 0, "410"));
    const cut = JSON.stringify(store.doc);
    store.edit((doc) => void deleteFromSheet(doc, "node", id));
    const joined = JSON.stringify(store.doc);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(cut);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(joined);
    for (let i = 0; i < 3; i++) store.undo();
    expect(JSON.stringify(store.doc)).toBe(whole);
  });
});

describe("a trunk that is cut", () => {
  it("leaves its length on no pin, not even one that does not say where its wire goes", () => {
    for (const [held, loose] of [
      ["A", "B"],
      ["B", "A"],
    ] as const) {
      const doc = bus();
      loosen(doc, loose, "970");
      expect(splice(doc).unmeasured).toBe(true);
      expect([...written(doc, held), ...written(doc, loose)]).toEqual(["", "", "", ""]);
      autoLinkAll(doc);
      expect(cutTo(doc)).toEqual([undefined, undefined, undefined, undefined]);
    }
  });
});

describe("the lengths in the CAN bus window", () => {
  it("are the ones typed, and never those of the branches", () => {
    const doc = bus();
    splice(doc, { ...NODE, stub: "" });
    expect(legs(doc)).toEqual([null, null, null]);
    expect(measureBus(part(doc))).toEqual({ trunkMm: null, stub: null, stubUnknown: true });
    typeBoth(doc, "A", "410");
    typeBoth(doc, "B", "650");
    typeBoth(doc, "C", "150");
    expect(measureBus(part(doc))).toEqual({
      trunkMm: 1060,
      stub: { name: "C", mm: 150 },
      stubUnknown: false,
    });
  });

  it("are those of the cable, as in the wire list and the Cables panel", () => {
    const listed = (doc: HarnessDoc) => {
      const list = routedWireList(t, doc);
      return wireListRows(list.wires, list.cables)[0]![6];
    };
    for (const cut of [false, true])
      for (const len of ["1000 mm", "800 mm", ""]) {
        branches.cut = cut;
        const one = cabled(["970", ""], undefined, len);
        expect([cableMm(one), listed(one), trunkMm(one)]).toEqual([[970], "970 mm", 970]);
        const differ = cabled(["970", "500"], undefined, len);
        expect([cableMm(differ), listed(differ), trunkMm(differ)]).toEqual([[null], "", null]);
      }
  });

  it("are those of a cable measured by a wire that is not of the bus", () => {
    const doc = cabled();
    tableOf(doc, "A").rows.push(["5", "", "970", "B", "6", "BUS"]);
    tableOf(doc, "B").rows.push(["6", "", "970", "A", "5", "BUS"]);
    expect([cableMm(doc), legs(doc)]).toEqual([[970], [970]]);
  });

  it("are each wire's own in a cable that cannot be made", () => {
    const doc = cabled(["970", "970"]);
    tableOf(doc, "A").rows.push(["5", "", "300", "C", "1", "BUS"]);
    expect(cableStates(doc)[0]!.ends).toBeNull();
    expect(legs(doc)).toEqual([970]);
    expect([...cutLengths(doc, routeWires(doc)).values()].map((c) => c.mm)).toEqual([970, 970, 300]);
  });

  it("are not said to be of both wires when loose H and L differ", () => {
    const text = (...ends: Pair): string => legLength(busLegs(part(bus(ends)))[0]!, keys);
    const doc = bus(["970", "500"]);
    expect([legs(doc), trunkMm(doc)]).toEqual([[null], null]);
    expect(text("970", "500")).toBe("H 970 mm, L 500 mm");
    expect(text("970", "")).toBe("H 970 mm, L canBus.noLength");
    expect(text("", "")).toBe("canBus.noLength");
    expect(text("970", "970")).toBe("970 mm");
    // to the millimetre these two would read the same
    expect(text("1199.6", "1200.4")).toBe("H 1.1996 m, L 1.2004 m");
  });

  it("are drawn beside the wires", () => {
    vi.stubGlobal("document", fakeDocument);
    const picture = drawBus(part(bus(["970", "500"])), t) as unknown as FakeElement;
    const said = picture.all().filter((e) => e.getAttribute("class") === "canbus__unknown");
    expect(said.map((e) => e.textContent)).toEqual(["H 970 mm, L 500 mm"]);
  });
});

describe("a wire through a joint", () => {
  /** A and B on their own halves, with P plugged into Q between them, and one wire. */
  function through(from: string, to: string, lengths: Pair, cable = ""): HarnessDoc {
    const mates: Record<string, string> = { P: "Q", Q: "P" };
    const pins = (name: string, dest: string, length: string) => ({
      id: `t${name}`,
      kind: "table",
      title: name,
      node: name,
      head: ["Cavity", "Length (mm)", "To", "PIN", "Cable"],
      rows: [["1", length, dest, "1", cable]],
    });
    return normalizeDoc({
      ...(cable ? { cables: [{ name: cable, cores: 1 }] } : {}),
      nodes: ["A", "P", "Q", "B"].map((name, i) => ({
        ...{ id: name, x: i * 300, y: 0, kind: "connector", name },
        ...(mates[name] ? { mate: mates[name] } : {}),
      })),
      segments: [
        { id: "ap", a: "A", b: "P", len: "300 mm" },
        { id: "qb", a: "Q", b: "B", len: "700 mm" },
      ],
      tables: [pins(from, to, lengths[0]), pins(to, from, lengths[1])],
    });
  }

  it("has no length in any list, whatever is typed for it", () => {
    for (const cut of [false, true])
      for (const lengths of [
        ["300", ""],
        ["", "700"],
        ["300", "700"],
        ["300", "300"],
      ] as Pair[])
        for (const [a, b] of [
          ["A", "B"],
          ["B", "A"],
        ] as const) {
          branches.cut = cut;
          const doc = through(a, b, lengths);
          expect(cutTo(doc)).toEqual([undefined]);
          expect(wireListRows(routedWireList(t, doc).wires)[0]![6]).toBe("");
          expect(cableMm(through(a, b, lengths, "W"))).toEqual([null]);
        }
  });

  it("is told apart whichever end of it is at the joint", () => {
    for (const [a, b] of [
      ["A", "Q"],
      ["Q", "A"],
      ["P", "Q"],
    ] as const) {
      const doc = through(a, b, ["300", "300"]);
      expect(crossesJoint(doc, a, b)).toBe(true);
      expect(cutTo(doc)).toEqual([undefined]);
    }
    expect(cutTo(through("A", "P", ["300", "300"]))).toEqual([300]);
  });

  it("is told apart where one half of the pair has no branch yet", () => {
    for (const [a, b] of [
      ["A", "Q"],
      ["Q", "A"],
      ["P", "Q"],
    ] as const) {
      const doc = through(a, b, ["300", "300"]);
      doc.segments = doc.segments.filter((x) => x.id === "ap");
      expect(crossesJoint(doc, a, b)).toBe(true);
      expect(cutTo(doc)).toEqual([undefined]);
      expect(routeWires(doc)[0]).toMatchObject({ jointed: true, unreachable: false });
      doc.segments = [];
      expect(routeWires(doc)[0]).toMatchObject({ jointed: a === "P", unreachable: false });
    }
  });

  it("is one wire from either end when a way round the joint is as short", () => {
    const mates: Record<string, string> = { P: "Q", Q: "P" };
    // which way is found first from an end is down to the order the branches were drawn in
    for (const order of [
      ["J-X", "X-Y", "K-Y", "J-P", "Q-K"],
      ["J-P", "Q-K", "J-X", "X-Y", "K-Y"],
      ["J-X", "Q-K", "X-Y", "K-Y", "J-P"],
      ["J-P", "K-Y", "X-Y", "Q-K", "J-X"],
    ])
      for (const [a, b] of [
        ["C", "D"],
        ["D", "C"],
      ] as const) {
        const { tables } = through(a, b, ["900", ""]);
        const doc = normalizeDoc({
          nodes: [..."CDJKXYPQ"].map((name, i) => ({
            ...{ id: name, name, x: i * 100, y: 0, kind: "JKXY".includes(name) ? "junction" : "connector" },
            ...(mates[name] ? { mate: mates[name] } : {}),
          })),
          segments: ["C-J", "D-K", ...order].map((id) => ({ id, a: id[0], b: id[2], len: "100 mm" })),
          tables: tables.map((table) => ({ ...table, node: table.title })),
        });
        expect(crossesJoint(doc, a, b)).toBe(false);
        expect(routeWires(doc)[0]!.path).toHaveLength(5);
        expect(cutTo(doc)).toEqual([900]);
      }
  });

  it("is reported once, as two wires and not as ends that disagree", () => {
    for (const lengths of [
      ["300", ""],
      ["300", "700"],
      ["300", "300"],
    ] as Pair[])
      expect(problems(through("A", "B", lengths))).toEqual(["validate.lengthJoint"]);
    expect(problems(through("A", "B", ["", ""]))).toEqual([]);
    branches.cut = true;
    const pair = through("A", "B", ["300", "300"], "W");
    tableOf(pair, "A").rows.push(["2", "400", "B", "2", "W"]);
    tableOf(pair, "B").rows.push(["2", "400", "A", "2", "W"]);
    expect(problems(pair)).toEqual(["validate.lengthJoint", "validate.lengthJoint"]);
  });
});

describe("the check of lengths", () => {
  it("reports text that is no length once for each wire", () => {
    expect(issues(bus(["TBD", ""])).map((i) => i.message)).toEqual(["validate.lengthText"]);
    expect(problems(bus(["TBD", "ask"]))).toEqual(["validate.lengthText", "validate.lengthText"]);
    const loose = bus();
    typeBoth(loose, "C", "TBD");
    expect(problems(loose)).toEqual(["validate.lengthText", "validate.lengthText"]);
  });

  it("does not compare the wires of a cable that goes to different places", () => {
    const doc = cabled(["970", "970"]);
    tableOf(doc, "A").rows.push(["5", "", "300", "C", "1", "BUS"]);
    expect(issues(doc, "cables").map((i) => i.message)).toContain("validate.cableEnds");
    expect(problems(doc)).toEqual([]);
    expect(problems(cabled(["970", "300"]))).toEqual(["validate.lengthCable"]);
  });

  it("tells apart two lengths that read the same", () => {
    branches.cut = true;
    const said = (typed: string) =>
      validateDoc(bus([typed, typed], undefined, "1200.4 mm"), keys).find((i) => i.rule === "wire-lengths")
        ?.message;
    expect(said("1199.6")).toBe("validate.lengthBranches A.1 B.3 1.1996 m 1.2004 m");
    expect(said("970")).toBe("validate.lengthBranches A.1 B.3 970 mm 1.2004 m");
  });

  it("opens the table where the length is put right", () => {
    const opens = (doc: HarnessDoc) => issues(doc).map((i) => i.target);
    expect(opens(bus(["", ""], ["", "TBD"]))).toEqual([{ type: "table", id: "tB" }]);
    expect(opens(bus(["970", ""], ["790", ""]))).toEqual([{ type: "table", id: "tA" }]);
    expect(opens(cabled(["970", "790"]))).toEqual([{ type: "table", id: "tA" }]);
  });

  it("works out the cables once for all the rules, and a rule run alone does it by itself", () => {
    const doc = cabled(["970", "300"]);
    vi.mocked(cableStates).mockClear();
    validateDoc(doc, t);
    expect(cableStates).toHaveBeenCalledTimes(1);
    const alone = { doc, t, tables: [] } as unknown as ValidationContext;
    const rule = builtinRules.find((r) => r.id === "wire-lengths")!;
    expect(rule.run(alone)).toHaveLength(1);
  });
});

describe("a wire and its branches", () => {
  it("keeps the length typed for it when no branch leads from one end to the other", () => {
    const doc = bus(["970", "970"]);
    const at = (id: string, x: number) =>
      ({ id, x, y: 90, kind: "junction", name: "", style: "none", refs: "" }) as const;
    doc.nodes.push(at("j1", 100), at("j2", 900));
    doc.segments = [
      { id: "a", a: "nA", b: "j1", len: "100 mm", refs: "" },
      { id: "b", a: "nB", b: "j2", len: "100 mm", refs: "" },
    ];
    for (const cut of [false, true]) {
      branches.cut = cut;
      expect(routeWires(doc).map((r) => [r.unreachable, r.lengthMm])).toEqual([
        [true, 970],
        [true, 970],
      ]);
      expect(problems(doc)).toEqual([]);
    }
  });

  it("counts nothing for the branch that shows a splice, when wires are cut to their branches", () => {
    branches.cut = true;
    const doc = bus();
    splice(doc, NODE);
    expect(doc.segments.filter((s) => s.len === "0 mm")).toHaveLength(1);
    expect(legs(doc)).toEqual([400, 600, 200]);
    // anywhere else it is a field nobody has filled in
    expect(cutTo(bus(["", ""], undefined, "0 mm"))).toEqual([undefined, undefined]);
  });
});

describe("what is said after an edit of the bus", () => {
  const show = vi.fn();
  beforeEach(() => show.mockClear());
  function open(doc: HarnessDoc): AppContext {
    const store = new Store();
    store.load(doc);
    return {
      store,
      get doc() {
        return store.doc;
      },
      t,
      toast: { show, error: show },
      dialogs: { confirm: () => Promise.resolve(true) },
      schematic: { focusedWire: null, requestRedraw: () => {} },
      refreshProps: () => {},
      commands: createCommandRegistry(),
    } as unknown as AppContext;
  }
  const said = (): string[] => show.mock.calls.map(([text]) => String(text));

  it("tells that the pieces have no cut length, whether one was cleared or not", () => {
    for (const [doc, cleared] of [
      [bus(), false],
      [bus(["970", "970"]), true],
    ] as const) {
      show.mockClear();
      const app = open(doc);
      const done = splice(app.doc, NODE);
      tellSpliced(app, done, "C");
      expect(said()).toHaveLength(1);
      expect(said()[0]).toContain(t("toast.splice.noLength", { name: "S1" }));
      expect(said()[0]!.includes(t("toast.splice.unmeasured"))).toBe(cleared);
    }
  });

  it("does not ask for lengths that are known", () => {
    branches.cut = true;
    const app = open(bus());
    const done = splice(app.doc, NODE);
    expect(awaitsLength(app.doc, done.name)).toBe(false);
    tellSpliced(app, done, "C");
    expect(said()).toEqual([t("toast.splice.joined", { node: "C", name: "S1" })]);
  });

  it("tells that a length went with a splice, however the splice is deleted", async () => {
    const ways: ((app: AppContext, id: string) => unknown)[] = [
      (app, id) => removeEntity(app, "node", id),
      (app, id) => removeEntity(app, "table", app.doc.tables.find((x) => x.node === id)!.id),
      (app, id) => deleteConnectorFlow(app, "S1", id, true, true),
      (app, id) => {
        registerBuiltinCommands(app);
        app.store.select({ type: "node", id });
        return app.commands.run("edit.delete");
      },
    ];
    for (const remove of ways)
      for (const far of ["", "590"]) {
        show.mockClear();
        const doc = bus();
        const { splice: id } = splice(doc);
        typeBoth(doc, "A", "410");
        if (far) typeBoth(doc, "B", far);
        const app = open(doc);
        const before = JSON.stringify(app.doc);
        await remove(app, id);
        expect(cutTo(app.doc)).toEqual(far ? [1000, 1000] : [undefined, undefined]);
        expect(said()).toEqual(far ? [] : [t("toast.splice.rejoined")]);
        app.store.undo();
        expect(JSON.stringify(app.doc)).toBe(before);
      }
  });

  it("tells that the bus is cut when the trunk cannot be joined again", () => {
    const doc = bus(["1000", "1000"]);
    const { splice: id } = splice(doc, NODE);
    const { rows } = tableOf(doc, "C");
    rows.push(["7", "", "", "", ""], ["8", "", "", "", ""]);
    expect(addLineNodes(doc, t, id, [{ ...NODE, pins: { H: "7", L: "8" } }])).toMatchObject({ ok: true });
    const app = open(doc);
    removeEntity(app, "node", id);
    expect(routeWires(app.doc)).toEqual([]);
    expect(said()).toEqual([t("toast.splice.severed", { n: 8 })]);
  });

  it("says nothing of a bus when a CAN splice with no wires is deleted", () => {
    const doc = bus();
    const { splice: id, name } = splice(doc);
    const { rows } = doc.tables.find((x) => x.node === id)!;
    for (const table of doc.tables) for (const row of table.rows) if (row[3] === name) row[3] = row[4] = "";
    for (const row of rows) row.fill("", 1);
    const app = open(doc);
    removeEntity(app, "node", id);
    expect(said()).toEqual([]);
  });
});
