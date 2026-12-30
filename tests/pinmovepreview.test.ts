import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { movePin, planPinMove, previewPinMove } from "@/core/movepin";
import type { PinShift } from "@/core/movepin";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { en } from "@/i18n/en";
import { besidePointer } from "@/ui/pindrag";
import { drawMovePreview, fitMovePreview } from "@/ui/pinmovepreview";
import { FakeElement, fakeDocument } from "./fakedom";
import { at, star } from "./nethelpers";
import type { PinRow } from "./nethelpers";

const pins = (...nets: string[]): PinRow[] => nets.map((net, i) => ({ cav: String(i + 1), net }));

const mated = (a: PinRow[], b: PinRow[]): HarnessDoc => {
  const doc = star({ A: a, B: b });
  doc.nodes.find((n) => n.name === "A")!.mate = "nB";
  doc.nodes.find((n) => n.name === "B")!.mate = "nA";
  return doc;
};

const ground = (doc: HarnessDoc, to: string): void => {
  const end = to.split(".")[0]!;
  doc.cables = [{ name: "W1", cores: 0, twisted: false, shielded: true, grounds: [{ end, to }] }];
};

const netsByPin = (doc: HarnessDoc, name: string): Record<string, string> =>
  Object.fromEntries(
    doc.tables.find((t) => t.title === name)!.rows.map((row, i) => [row[0]!, at(doc, name, i, "Net")]),
  );

const brief = (shifts: PinShift[] = []): string[] => shifts.map((s) => `${s.name} ${s.from}>${s.to}`);

describe("planning a pin move", () => {
  it.each([
    ["forward over a full range", pins("P", "Q", "R"), "1", "3", ["P 1>3", "R 3>2", "Q 2>1"]],
    ["backward over a full range", pins("P", "Q", "R"), "3", "1", ["R 3>1", "P 1>2", "Q 2>3"]],
    ["up to an empty pin between", pins("P", "Q", "", "R", "S"), "1", "5", ["P 1>5", "S 5>4", "R 4>3"]],
    ["onto an empty pin", pins("P", "Q", ""), "1", "3", ["P 1>3"]],
    ["onto a pin with no row", pins("P", "Q"), "1", "7", ["P 1>7"]],
  ])("%s says what the move then does", (_, rows, from, to, expected) => {
    const doc = star({ A: rows });
    const before = JSON.stringify(doc);
    const old = netsByPin(doc, "A");
    const plan = planPinMove(doc, "tA", from, to)!;
    expect(JSON.stringify(doc)).toBe(before);
    expect(brief(plan.shifts)).toEqual(expected);

    movePin(doc, "tA", from, to);
    const now = netsByPin(doc, "A");
    for (const shift of plan.shifts) expect(now[shift.to]).toBe(shift.name);
    const touched = new Set(plan.shifts.flatMap((s) => [s.from, s.to]));
    for (const pin of Object.keys(old)) if (!touched.has(pin)) expect(now[pin]).toBe(old[pin]);
    expect(Object.values(now).filter(Boolean).sort()).toEqual(Object.values(old).filter(Boolean).sort());
  });

  it("names an incoming-only pin by where its wire comes from", () => {
    const doc = star({ A: pins("P", "", ""), B: [{ cav: "4", to: "A", pin: "2" }] });
    expect(brief(planPinMove(doc, "tA", "1", "2")!.shifts)).toEqual(["P 1>2", "B.4 2>1"]);
  });

  it("lists a double crimp once, with both nets", () => {
    const doc = star({
      A: [
        { cav: "1", net: "P" },
        { cav: "2", net: "Q" },
        { cav: "2", net: "R" },
      ],
    });
    expect(brief(planPinMove(doc, "tA", "1", "2")!.shifts)).toEqual(["P 1>2", "Q + R 2>1"]);
  });

  it("names wires with no net by the pins they go to", () => {
    const doc = star({
      A: [
        { cav: "1", to: "ECU", pin: "7" },
        { cav: "2", to: "ECU", pin: "8" },
      ],
      ECU: [{ cav: "7" }, { cav: "8" }],
    });
    expect(brief(planPinMove(doc, "tA", "1", "2")!.shifts)).toEqual(["ECU.7 1>2", "ECU.8 2>1"]);
  });

  it("makes room on a pin that only has the shield of a cable, and says so", () => {
    const doc = star({ A: pins("P", "", "") });
    ground(doc, "A.3");
    const plan = planPinMove(doc, "tA", "1", "3")!;
    expect(plan.shifts.map((s) => [s.from, s.to, s.shields])).toEqual([
      ["1", "3", []],
      ["3", "2", ["W1"]],
    ]);
    movePin(doc, "tA", "1", "3");
    expect(doc.cables![0]!.grounds![0]!.to).toBe("A.2");
  });

  it("has nothing to plan for the same pin, an unknown one or an unknown table", () => {
    const doc = star({ A: pins("P") });
    expect(planPinMove(doc, "tA", "1", "1")).toBeNull();
    expect(planPinMove(doc, "tA", "9", "1")).toBeNull();
    expect(planPinMove(doc, "gone", "1", "2")).toBeNull();
    expect(planPinMove(star({ A: [] }), "tA", "1", "2")).toBeNull();
  });
});

describe("planning a pin move on a mated pair", () => {
  it("moves the mate the same way, and one undo restores both", () => {
    const store = new Store();
    store.load(mated(pins("X", "Y", "Z"), pins("X", "Y", "Z")));
    const before = JSON.stringify(store.doc);
    const plan = planPinMove(store.doc, "tA", "3", "1")!;
    expect(plan.mate).toMatchObject({ name: "B", missing: [] });
    expect(brief(plan.mate!.shifts)).toEqual(["Z 3>1", "X 1>2", "Y 2>3"]);
    store.edit((doc) => void movePin(doc, "tA", "3", "1"));
    const after = JSON.stringify(store.doc);
    expect(netsByPin(store.doc, "B")).toEqual({ 1: "Z", 2: "X", 3: "Y" });
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    expect(JSON.stringify(store.doc)).toBe(after);
  });

  it("makes room for a pin only the mate has something on", () => {
    const doc = mated(pins("X", "", ""), pins("", "M", ""));
    const plan = planPinMove(doc, "tA", "1", "2")!;
    expect(brief(plan.shifts)).toEqual(["X 1>2"]);
    expect(brief(plan.mate!.shifts)).toEqual(["M 2>1"]);
    expect(movePin(doc, "tA", "1", "2")).toEqual({ mate: "B" });
    expect(netsByPin(doc, "B")).toEqual({ 1: "M", 2: "", 3: "" });
  });

  it("does not say that an empty mate moved", () => {
    const doc = mated(pins("X", ""), pins("", ""));
    expect(planPinMove(doc, "tA", "1", "2")!.mate).toMatchObject({ shifts: [], missing: [] });
    expect(movePin(doc, "tA", "1", "2")).toEqual({});
  });

  it("says that the mate moved when all it had there was a shield", () => {
    const doc = mated(pins("X", ""), pins("", ""));
    ground(doc, "B.2");
    expect(planPinMove(doc, "tA", "1", "2")!.mate!.shifts).toEqual([
      { name: "", from: "2", to: "1", wires: [], shields: ["W1"] },
    ]);
    expect(movePin(doc, "tA", "1", "2")).toEqual({ mate: "B" });
    expect(doc.cables![0]!.grounds![0]!.to).toBe("B.1");
  });

  it.each([
    ["the pin that was left", pins("X", "Y", ""), pins("X", "Y"), "1", "3", ["A.1 X"], []],
    [
      "a pin of the mate",
      [...pins("X", "", ""), { cav: "4", net: "Z" }],
      pins("X", "", ""),
      "4",
      "3",
      ["B.3 Z"],
      [],
    ],
    ["no pin, but two nets", pins("X", "Y", "Z"), pins("X", "Y"), "3", "1", [], ["1", "2"]],
    ["no pin when the mate has no net there", pins("X", "Y", "Z", ""), pins("X", "Y"), "3", "4", [], []],
  ])("tells what a mate that stays does to %s", (_, a, b, from, to, filled, clashes) => {
    const store = new Store();
    store.load(mated(a, b));
    const before = JSON.stringify(store.doc);
    const old = { A: netsByPin(store.doc, "A"), B: netsByPin(store.doc, "B") };
    const plan = previewPinMove(store.doc, "tA", from, to)!;
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(plan.mate!.stays!.filled.map((f) => `${f.connector}.${f.pin} ${f.net}`)).toEqual(filled);
    expect(plan.mate!.stays!.clashes).toEqual(clashes);

    store.edit((doc) => void movePin(doc, "tA", from, to));
    const now = { A: netsByPin(store.doc, "A"), B: netsByPin(store.doc, "B") };
    const moved: Record<string, string> = { ...old.A };
    for (const [pin, next] of plan.names) moved[next] = old.A[pin] ?? "";
    for (const { connector, pin, net } of plan.mate!.stays!.filled) {
      if (connector === "A") moved[pin] = net;
      else old.B[pin] = net;
    }
    expect(now).toEqual({ A: moved, B: old.B });
    expect(Object.keys(now.B).filter((pin) => now.B[pin] !== now.A[pin])).toEqual(clashes);
  });

  it("does not warn of a net coming back where the tables are not linked", () => {
    const doc = mated(pins("X", "Y", ""), pins("X", "Y"));
    doc.tables[0]!.autoLink = false;
    expect(previewPinMove(doc, "tA", "1", "3")!.mate!.stays!.filled).toEqual([]);
  });

  it("names the pins a mate lacks, and leaves it alone", () => {
    const doc = mated(pins("X", "Y", "Z"), pins("X", "Y"));
    expect(planPinMove(doc, "tA", "3", "1")!.mate).toMatchObject({ shifts: [], missing: ["3"] });
    movePin(doc, "tA", "3", "1");
    expect(netsByPin(doc, "B")).toEqual({ 1: "X", 2: "Y" });
  });
});

describe("showing a planned move", () => {
  beforeEach(() => void vi.stubGlobal("document", fakeDocument));
  afterEach(() => vi.unstubAllGlobals());

  const t = (key: string, params: Record<string, string | number> = {}): string =>
    en[key as keyof typeof en].replace(/\{(\w+)\}/g, (_, k: string) => String(params[k]));
  const shown = (doc: HarnessDoc, from: string, to: string): FakeElement => {
    const host = new FakeElement("div");
    drawMovePreview(host as unknown as HTMLElement, previewPinMove(doc, "tA", from, to)!, t);
    return host;
  };
  /** As many columns as fit, in a window with room for `room` rows of every list one under the other. */
  const fitted = (doc: HarnessDoc, columns: number, room: number): FakeElement => {
    const host = new FakeElement("div");
    const lists = (): FakeElement[] => host.children.filter((c) => c.tag === "ul");
    const height = (list: FakeElement): number =>
      Math.ceil(list.children.length / Number(list.style["columnCount"] ?? 1));
    const fits = (): boolean => lists().reduce((sum, list) => sum + height(list), 0) <= room;
    fitMovePreview(host as unknown as HTMLElement, previewPinMove(doc, "tA", "1", "40")!, t, columns, fits);
    return host;
  };
  const forty = Array.from({ length: 40 }, (_, i) => `N${i + 1}`);

  it("is one line on an empty pin", () => {
    expect(shown(star({ A: pins("P", "") }), "1", "2").children.map((c) => c.textContent)).toEqual([
      "P: pin 1 → 2",
    ]);
  });

  it("shows both halves, or why the mate stays", () => {
    const both = shown(mated(pins("X", "Y"), pins("X", "Y")), "1", "2").textContent;
    expect(both).toBe("X: pin 1 → 2Making roomY2 → 1B moves tooX1 → 2Y2 → 1");
    const short = shown(mated(pins("X", "Y"), pins("X")), "1", "2").textContent;
    expect(short).toContain("B will not move with it. Pins it does not have: 2");
  });

  it("says which nets come back, and names a shield after its cable", () => {
    const text = shown(mated(pins("X", "Y", ""), pins("X", "Y")), "1", "3").textContent;
    expect(text).toContain("Nets filled in again from the other half: A.1 X");
    const clash = shown(mated(pins("X", "Y", "Z"), pins("X", "Y")), "3", "1").textContent;
    expect(clash).toContain("Pins on a different net than B: 1, 2");
    const doc = star({ A: pins("P", "") });
    ground(doc, "A.2");
    expect(shown(doc, "1", "2").textContent).toContain("Shield of W12 → 1");
  });

  it("names every wire and the shield of a double crimp, and keeps one wire short", () => {
    const doc = star({
      A: [
        { cav: "1", net: "P", to: "C", pin: "3" },
        { cav: "2", net: "GND", to: "C", pin: "1" },
        { cav: "2", net: "GND", to: "C", pin: "2" },
      ],
      C: [
        { cav: "1", net: "GND", to: "A", pin: "2" },
        { cav: "2", net: "GND", to: "A", pin: "2" },
        { cav: "3", net: "P", to: "A", pin: "1" },
      ],
    });
    ground(doc, "A.2");
    const text = shown(doc, "1", "2").children.map((c) => c.textContent);
    expect(text).toEqual(["P: pin 1 → 2", "Making room", "GND (C.1, C.2) + Shield of W12 → 1"]);
    expect(shown(doc, "2", "1").children[0]!.textContent).toBe("GND (C.1, C.2) + Shield of W1: pin 2 → 1");
  });

  it("counts a wire that only the other end has written, and does not name wires twice", () => {
    const doc = star({
      A: [{ cav: "1", net: "P" }, { cav: "2", net: "GND", to: "C", pin: "1" }, { cav: "3" }],
      C: [
        { cav: "1", net: "GND", to: "A", pin: "2" },
        { cav: "2", net: "GND", to: "A", pin: "2" },
        { cav: "3", to: "A", pin: "3" },
        { cav: "4", to: "A", pin: "3" },
      ],
    });
    expect(shown(doc, "1", "2").children[2]!.textContent).toBe("GND (C.1, C.2)2 → 1");
    expect(shown(doc, "1", "3").children[2]!.children[0]!.textContent).toBe("C.3 + C.43 → 2");
  });

  it("shows every pin of a long move, in more columns where one is too tall", () => {
    const one = fitted(star({ A: pins(...forty) }), 5, 40).children[2]!;
    expect(one.children).toHaveLength(39);
    const both = fitted(mated(pins(...forty), pins(...forty)), 5, 20);
    const lists = both.children.filter((c) => c.tag === "ul");
    expect(lists.map((list) => list.children.length)).toEqual([39, 40]);
    expect(lists.map((list) => list.style["columnCount"])).toEqual(["4", "4"]);
  });

  it("leaves out the middle only for what does not fit, and says what is true of it", () => {
    // pin 20 only has something on the mate, and a shield is among what is left out
    const doc = mated(pins(...forty.map((net, i) => (i === 19 ? "" : net))), pins(...forty));
    doc.tables[0]!.autoLink = false;
    ground(doc, "A.15");
    const host = fitted(doc, 1, 20);
    const lists = host.children.filter((c) => c.tag === "ul");
    expect(lists.map((list) => list.children.length)).toEqual([10, 10]);
    expect(lists.map((list) => list.children[8]!.textContent)).toEqual([
      "+ 29 more pins, with all that is on them",
      "+ 31 more pins, with all that is on them",
    ]);
    expect(lists[0]!.children[0]!.textContent).toBe("N4040 → 39");
    expect(lists[0]!.children[9]!.textContent).toBe("N22 → 1");
  });

  it("stays on screen at either edge", () => {
    expect(besidePointer(100, 200, 1000)).toBe(114);
    expect(besidePointer(950, 200, 1000)).toBe(736);
    expect(besidePointer(150, 300, 320)).toBe(8);
  });
});
