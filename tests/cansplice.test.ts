import { describe, expect, it, vi } from "vitest";
import {
  addLineNodes,
  canLine,
  canPins,
  canTrunks,
  cutLength,
  spliceLine,
  type LineNode,
  type SpliceOutcome,
} from "@/core/cansplice";
import { addCableColumn, cableStates, setGround, setWireCable } from "@/core/cables";
import { movePin } from "@/core/movepin";
import { connectNet } from "@/core/netconnect";
import { netState, wiredOtherwise } from "@/core/nets";
import { buildNetGraph } from "@/core/netgraph";
import { normalizeDoc } from "@/core/normalize";
import { deleteFromSheet, disconnectWire } from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { suggestedWires, takeSuggestions } from "@/core/wiresuggest";
import { wireTargets } from "@/core/wiretargets";
import { t } from "@/i18n";
import type { AppContext } from "@/app/context";
import { picksUpPin } from "@/ui/pindrag";
import { harnessBook } from "@/io/harnessbook";
import { table, type PinRow } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

/** The check is read by its keys; the tables that are made need headings that say what their columns are. */
const keys = (key: string): string => key;

/** A and B at the ends of one branch of a metre, with a CAN pair between them, and a loose C. */
function trunk(extra: Record<string, unknown> = {}, c: PinRow[] = [{ cav: "1" }, { cav: "2" }]): HarnessDoc {
  const node = (id: string, x: number, y = 0) => ({ id: `n${id}`, x, y, kind: "connector", name: id });
  return normalizeDoc({
    nodes: [node("A", 0), node("B", 1000), node("C", 500, 300)],
    segments: [{ id: "s", a: "nA", b: "nB", len: "1000 mm" }],
    tables: [
      table("A", [
        { cav: "1", net: "CAN_H", color: "white", to: "B", pin: "3" },
        { cav: "2", net: "CAN_L", color: "blue", to: "B", pin: "4" },
      ]),
      table("B", [
        { cav: "3", net: "CAN_H", color: "white", to: "A", pin: "1" },
        { cav: "4", net: "CAN_L", color: "blue", to: "A", pin: "2" },
      ]),
      table("C", c),
    ],
    nets: [
      { name: "CAN_H", color: "white", join: "splice" },
      { name: "CAN_L", color: "blue", join: "splice" },
    ],
    ...extra,
  });
}
const node = (connector: string, H = "1", L = "2"): LineNode => ({
  connector,
  pins: { H, L },
  stub: "200 mm",
});
const cut = (doc: HarnessDoc, who?: LineNode, segment = "s"): SpliceOutcome =>
  spliceLine(
    doc,
    t,
    { segment, share: 0.4, lengths: ["400 mm", "600 mm"] },
    canTrunks(doc, segment)[0]!,
    who ? [who] : [],
  );
const wires = (doc: HarnessDoc) =>
  Object.fromEntries(wireRowsWithLength(doc).map((w) => [[w.from, w.to].sort().join(" "), w.lengthMm]));
const problems = (doc: HarnessDoc) => validateDoc(doc, keys).map((i) => `${i.rule} ${i.message}`);
const shape = (doc: HarnessDoc) => doc.tables.map((x) => [x.title, x.rows]);
const spliceOf = (outcome: SpliceOutcome): string => (outcome.ok ? outcome.splice : "");

describe("telling the wires of a bus", () => {
  it("pairs names that differ only in H and L", () => {
    expect(canLine("CAN1_H")).toEqual({ conductor: "H", bus: "can1" });
    expect(canLine("CAN1_L")?.bus).toBe("can1");
    expect(canLine("STR_DAQ_CAN_H_SPL")?.bus).toBe(canLine("STR_DAQ_CAN_L_SPL")?.bus);
    expect(canLine("CAN High to diagnostics")).toEqual({ conductor: "H", bus: "can to diagnostics" });
    expect(canLine("CANL")?.conductor).toBe("L");
  });

  it("leaves other names alone", () => {
    for (const name of ["", "CAN", "SCAN_H", "24V", "CANOPY_LOW", "CAN_HEAT"])
      expect(canLine(name)).toBeNull();
  });
});

describe("finding a trunk", () => {
  it("finds the pair a branch carries, whichever way the branch is drawn", () => {
    const doc = trunk();
    expect(canTrunks(doc, "s")).toMatchObject([{ ends: ["A", "B"], forward: true }]);
    Object.assign(doc.segments[0]!, { a: "nB", b: "nA" });
    expect(canTrunks(doc, "s")).toMatchObject([{ ends: ["A", "B"], forward: false }]);
  });

  it("finds none with half a pair, or on a branch that is not there", () => {
    const doc = trunk();
    doc.tables[0]!.rows.pop();
    doc.tables[1]!.rows.pop();
    expect(canTrunks(doc, "s")).toEqual([]);
    expect(canTrunks(doc, "gone")).toEqual([]);
  });

  it("goes by the function of the wires in a drawing with no nets", () => {
    const pins = (rows: string[][], name: string) => ({
      ...table(name, []),
      head: ["Cavity", "Function", "To"],
      rows,
    });
    const doc = trunk({
      nets: undefined,
      tables: [
        pins(
          [
            ["1", "CAN High", "B.3"],
            ["2", "CAN Low", "B.4"],
          ],
          "A",
        ),
        pins(
          [
            ["3", "CAN High", "A.1"],
            ["4", "CAN Low", "A.2"],
          ],
          "B",
        ),
      ],
    });
    expect(canTrunks(doc, "s")).toHaveLength(1);
  });

  it("takes a plain splice for H and one for L as the same end", () => {
    const doc = trunk();
    const splice = (id: string, name: string) =>
      ({ id, x: 1000, y: 0, kind: "connector", name, style: "splice", refs: "" }) as const;
    doc.nodes.push(splice("nh", "X_CAN_H_SPL"), splice("nl", "X_CAN_L_SPL"));
    doc.segments.push(
      { id: "h", a: "nB", b: "nh", len: "0 mm", refs: "" },
      { id: "l", a: "nB", b: "nl", len: "0 mm", refs: "" },
    );
    doc.tables[0]!.rows.forEach((row, i) => row.splice(5, 2, i ? "X_CAN_L_SPL" : "X_CAN_H_SPL", ""));
    doc.tables[1]!.rows.forEach((row) => row.splice(5, 2, "", ""));
    expect(canTrunks(doc, "s")).toHaveLength(1);
    expect(cut(doc, node("C"))).toMatchObject({ ok: true });
    expect(wires(doc)).toMatchObject({ "S1.H X_CAN_H_SPL": 600, "S1.L X_CAN_L_SPL": 600, "C.1 S1.H": 200 });
  });
});

describe("splicing a node in", () => {
  it("cuts both wires at one place and joins the node, each at its own length", () => {
    const doc = trunk();
    expect(cut(doc, node("C"))).toMatchObject({ ok: true, name: "S1" });
    expect(wires(doc)).toEqual({
      "A.1 S1.H": 400,
      "A.2 S1.L": 400,
      "B.3 S1.H": 600,
      "B.4 S1.L": 600,
      "C.1 S1.H": 200,
      "C.2 S1.L": 200,
    });
    expect(doc.tables.find((x) => x.title === "C")!.rows.map((r) => r.slice(1, 3))).toEqual([
      ["CAN_H", "white"],
      ["CAN_L", "blue"],
    ]);
    expect(problems(doc)).toEqual([]);
    expect(netState(doc, "CAN_H")!.islands).toHaveLength(1);
  });

  it("splices again between two splices", () => {
    const doc = trunk();
    cut(doc, node("C"));
    const beyond = doc.segments.find((s) => s.len === "600 mm")!;
    expect(cut(doc, node("D"), beyond.id)).toMatchObject({ ok: true, name: "S2", made: [{}] });
    expect(Object.keys(wires(doc)).sort()).toEqual(
      ["A.1 S1.H", "A.2 S1.L", "B.3 S2.H", "B.4 S2.L", "C.1 S1.H", "C.2 S1.L"]
        .concat("S1.H S2.H", "S1.L S2.L", "D.1 S2.H", "D.2 S2.L")
        .sort(),
    );
    expect(problems(doc)).toEqual([]);
    expect(netState(doc, "CAN_L")!.islands).toHaveLength(1);
  });

  it("makes a connector for a name the drawing does not have", () => {
    const doc = trunk();
    const outcome = cut(doc, node("DAQ", "7", "8"));
    expect(outcome).toMatchObject({ ok: true, made: [{}] });
    expect(doc.tables.find((x) => x.title === "DAQ")!.rows.map((r) => r[0])).toEqual(["7", "8"]);
    expect(problems(doc)).toEqual([]);
  });

  it("puts in the splice alone, and takes a node and then another later", () => {
    const doc = trunk();
    const outcome = cut(doc);
    expect(problems(doc)).toEqual([]);
    expect(addLineNodes(doc, t, spliceOf(outcome), [node("C")])).toMatchObject({ ok: true });
    expect(addLineNodes(doc, t, spliceOf(outcome), [node("D")])).toMatchObject({ ok: true, made: [{}] });
    expect(Object.keys(wires(doc))).toHaveLength(8);
    expect(problems(doc)).toEqual([]);
  });

  it("changes nothing when it cannot be done, and says why", () => {
    const busy = [{ cav: "1", to: "Z9" }, { cav: "2" }];
    const cases: [HarnessDoc, LineNode, string][] = [
      [trunk({}, busy), node("C"), "occupied"],
      [trunk({}, [{ cav: "1", net: "24V" }, { cav: "2" }]), node("C"), "net"],
      [trunk(), node("C", "1", "1"), "pins"],
      [trunk(), node("C", "", "2"), "pins"],
      [trunk(), node("no good"), "name"],
      [trunk(), node("A"), "occupied"],
    ];
    for (const [doc, who, reason] of cases) {
      const before = JSON.stringify(doc);
      expect(cut(doc, who), reason).toMatchObject({ ok: false, reason });
      expect(JSON.stringify(doc)).toBe(before);
    }
  });

  it("refuses wires that went away while the window was open", () => {
    const doc = trunk();
    const [old] = canTrunks(doc, "s");
    for (const x of doc.tables) for (const row of x.rows) row.splice(5, 2, "", "");
    const at = { segment: "s", share: 0.5, lengths: ["", ""] as const };
    expect(spliceLine(doc, t, at, old!, [])).toEqual({ ok: false, reason: "gone" });
  });

  it("offers the free pins of a connector that are named for the bus", () => {
    const doc = trunk({}, [
      { cav: "8", net: "CAN_L" },
      { cav: "9", net: "CAN_H" },
    ]);
    expect(canPins(doc, "C")).toEqual({ H: "9", L: "8" });
    expect(canPins(doc, "A")).toEqual({});
    expect(canPins(doc, "none")).toEqual({});
  });

  it("does not take two colours on many nodes for a mistake when no net says so", () => {
    const doc = trunk();
    delete doc.nets;
    for (const x of doc.tables) for (const row of x.rows) row[1] = "";
    const pair = {
      wires: { H: ["A.1", "B.3"], L: ["A.2", "B.4"] },
      ends: ["A", "B"],
      forward: true,
    } as const;
    spliceLine(doc, t, { segment: "s", share: 0.4, lengths: ["400 mm", "600 mm"] }, pair, [node("C")]);
    expect(problems(doc)).toEqual([]);
  });
});

describe("the cable of a bus", () => {
  const cabled = (ground: string): HarnessDoc => {
    const doc = trunk();
    addCableColumn(doc, "Cable");
    setWireCable(doc, ["A.1", "B.3"], "BUS", "twistedShielded");
    setWireCable(doc, ["A.2", "B.4"], "BUS", "twistedShielded");
    setGround(doc, "BUS", ground, "shell");
    return doc;
  };

  it("is cut with its wires into cables that can each be made", () => {
    for (const ground of ["A", "B"]) {
      const doc = cabled(ground);
      cut(doc, node("C"));
      const states = cableStates(doc).map((s) => [s.cable.name, [...s.ends!].sort().join("-"), s.lengthMm]);
      expect(states).toEqual([
        ["BUS", "A-S1", 400],
        ["BUS-2", "B-S1", 600],
        ["BUS-3", "C-S1", 200],
      ]);
      expect(problems(doc)).toEqual([]);
    }
  });

  it("is one again when the splice goes", () => {
    for (const ground of ["A", "B"]) {
      const doc = cabled(ground);
      const before = structuredClone(doc.cables);
      const outcome = cut(doc, node("C"));
      deleteFromSheet(doc, "node", spliceOf(outcome));
      expect(doc.cables).toEqual(before);
      expect(cableStates(doc)[0]!.wires).toHaveLength(2);
    }
  });
});

describe("a cable on one side of a splice only", () => {
  it("is that of the whole trunk when the splice goes, whichever side it is on", () => {
    for (const [end, pins] of [
      ["A", ["1", "2"]],
      ["B", ["3", "4"]],
    ] as const)
      for (const ground of ["", end, "S1"]) {
        const doc = trunk();
        const id = spliceOf(cut(doc));
        addCableColumn(doc, "Cable");
        pins.forEach((pin, i) =>
          setWireCable(doc, [`${end}.${pin}`, i ? "S1.L" : "S1.H"], "TW", "twistedShielded"),
        );
        if (ground) setGround(doc, "TW", ground, "shell");
        const before = structuredClone(doc.cables);
        deleteFromSheet(doc, "node", id);
        expect(wireRowsWithLength(doc).map((w) => w.cable)).toEqual(["TW", "TW"]);
        expect(doc.cables).toEqual(before);
      }
  });

  it("is the one made first when the sides are in two cables", () => {
    for (const [first, second] of [
      ["A", "B"],
      ["B", "A"],
    ] as const) {
      const doc = trunk();
      const id = spliceOf(cut(doc));
      addCableColumn(doc, "Cable");
      const pinsOf = { A: ["1", "2"], B: ["3", "4"] };
      for (const end of [first, second]) {
        pinsOf[end].forEach((pin, i) =>
          setWireCable(doc, [`${end}.${pin}`, i ? "S1.L" : "S1.H"], `TW${end}`, "twistedShielded"),
        );
        setGround(doc, `TW${end}`, end, "shell");
      }
      deleteFromSheet(doc, "node", id);
      expect(wireRowsWithLength(doc).map((w) => w.cable)).toEqual([`TW${first}`, `TW${first}`]);
      expect(doc.cables?.map((c) => [c.name, c.grounds?.map((g) => g.end).sort()])).toEqual([
        [`TW${first}`, ["A", "B"]],
      ]);
    }
  });
});

describe("taking a splice out", () => {
  it("joins the trunk again and lets go of the node, from the node or from its table", () => {
    for (const from of ["node", "table"] as const) {
      const doc = trunk();
      const before = shape(doc).slice(0, 2);
      const id = spliceOf(cut(doc, node("C")));
      deleteFromSheet(doc, from, from === "node" ? id : doc.tables.find((x) => x.node === id)!.id);
      expect(shape(doc).slice(0, 2)).toEqual(before);
      expect(wires(doc)).toEqual({ "A.1 B.3": 1000, "A.2 B.4": 1000 });
      expect(doc.nodes.some((n) => n.id === id)).toBe(false);
      expect(doc.tables).toHaveLength(3);
    }
  });

  it("joins one splice to the next", () => {
    const doc = trunk();
    const first = spliceOf(cut(doc, node("C")));
    cut(doc, node("D"), doc.segments.find((s) => s.len === "600 mm")!.id);
    deleteFromSheet(doc, "node", first);
    expect(Object.keys(wires(doc)).sort()).toEqual(
      ["A.1 S2.H", "A.2 S2.L", "B.3 S2.H", "B.4 S2.L", "D.1 S2.H", "D.2 S2.L"].sort(),
    );
  });

  it("only disconnects when nobody can tell which wires were the trunk", () => {
    const doc = trunk();
    const id = spliceOf(cut(doc, node("C")));
    addLineNodes(doc, t, id, [node("D")]);
    deleteFromSheet(doc, "node", id);
    expect(wires(doc)).toEqual({});
  });

  it("is one undo step each way", () => {
    const store = new Store();
    store.load(trunk());
    const start = JSON.stringify(store.doc);
    let id = "";
    store.edit((doc) => void (id = spliceOf(cut(doc, node("C")))));
    const spliced = JSON.stringify(store.doc);
    expect(problems(store.doc)).toEqual([]);
    store.edit((doc) => deleteFromSheet(doc, "node", id));
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(spliced);
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(start);
    // and it is the same drawing once saved and opened
    expect(problems(normalizeDoc(JSON.parse(spliced)))).toEqual([]);
  });
});

describe("a net with a CAN splice", () => {
  it("is never wired as a whole, which would undo the trunk", () => {
    const doc = trunk({}, [{ cav: "1" }, { cav: "2" }, { cav: "3", net: "CAN_H" }]);
    cut(doc, node("C"));
    const before = JSON.stringify(doc);
    expect(connectNet(doc, "CAN_H")).toMatchObject({ added: 0, blocked: true, lineSplices: ["S1"] });
    expect(connectNet(doc, "CAN_L")).toMatchObject({ added: 0, blocked: false, left: 1 });
    expect(connectNet(doc, "CAN_L", true)).toMatchObject({ removed: 0, blocked: true });
    expect(JSON.stringify(doc)).toBe(before);
    expect(wiredOtherwise(buildNetGraph(doc), netState(doc, "CAN_L")!)).toBe(false);
  });
});

describe("suggested wires on a net with a CAN splice", () => {
  const PAIR: PinRow[] = [
    { cav: "1", net: "CAN_H" },
    { cav: "2", net: "CAN_L" },
  ];
  /** The trunk, and C and D on its nets with no wire. */
  const waiting = (): HarnessDoc => {
    const doc = trunk({}, PAIR);
    return normalizeDoc({
      ...doc,
      nodes: [...doc.nodes, { id: "nD", x: 700, y: 300, kind: "connector", name: "D" }],
      tables: [...doc.tables, table("D", PAIR)],
    });
  };
  const offers = (doc: HarnessDoc, id: string) => [...(suggestedWires(doc).get(id)?.values() ?? [])];

  it("do not join two nodes past the splice, one by one or all together", () => {
    const doc = waiting();
    expect(offers(doc, "tC")).toEqual([{ to: "D.1" }, { to: "D.2" }]);
    cut(doc);
    expect([offers(doc, "tC"), offers(doc, "tD")]).toEqual([[], []]);
    expect(takeSuggestions(doc, "tC")).toEqual({ made: 0, differ: 0 });
  });

  it("go to a joint that has room, which the list under To puts first as well", () => {
    const doc = waiting();
    cut(doc, node("C"));
    disconnectWire(doc, ["C.1", "S1.H"]);
    expect(offers(doc, "tD")).toEqual([{ to: "S1.H" }]);
    expect(wireTargets(doc, "tD", 0).sameNet[0]?.name).toBe("S1");
  });

  it("leave other nets as they were", () => {
    const doc = trunk({}, [{ cav: "1", net: "5V" }]);
    doc.nets!.push({ name: "5V", color: "red", join: "separate" });
    doc.tables[0]!.rows.push(["9", "5V", "", "", "", "", ""]);
    cut(doc);
    expect(offers(doc, "tC")).toEqual([{ to: "A.9" }]);
  });
});

it("keeps H and L of a CAN splice where they are when a pin is dragged", () => {
  const doc = trunk();
  const splice = spliceOf(cut(doc, node("C")));
  const joints = doc.tables.find((x) => x.node === splice)!;
  const before = JSON.stringify(doc);
  const app = { doc } as unknown as AppContext;
  expect(picksUpPin(app, { table: joints.id, pin: "H", shownBy: [] })).toBe(false);
  expect(picksUpPin(app, { table: "tA", pin: "1", shownBy: [] })).toBe(true);
  expect(movePin(doc, joints.id, "H", "L")).toBeNull();
  expect(movePin(doc, joints.id, "H", "X")).toBeNull();
  expect(JSON.stringify(doc)).toBe(before);
});

it("divides a length in the unit it was written in", () => {
  expect(cutLength("1000 mm", 0.437)).toEqual(["440 mm", "560 mm"]);
  expect(cutLength("1,5 m", 0.5)).toEqual(["0,75 m", "0,75 m"]);
  expect(cutLength("to be defined", 0.5)).toEqual(["", ""]);
  expect(cutLength("", 0.5)).toEqual(["", ""]);
});

it("lists the two joints of a CAN splice in the workbook, and not as a connector", () => {
  const doc = trunk();
  cut(doc, node("C"));
  const sheets = harnessBook(doc, keys, { diagram: undefined, faces: new Map() });
  const splices = sheets.find((s) => s.rows[0]?.[0]?.value === "book.splice")!;
  expect(splices.rows.slice(1).map((r) => [r[0]?.value, r[1]?.value])).toEqual([
    ["S1.H", "A.1"],
    ["S1.H", "B.3"],
    ["S1.H", "C.1"],
    ["S1.L", "A.2"],
    ["S1.L", "B.4"],
    ["S1.L", "C.2"],
  ]);
  expect(sheets.map((s) => s.name)).not.toContain("S1");
});
