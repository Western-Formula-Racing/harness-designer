import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { movePin, planPinMove } from "@/core/movepin";
import type { PinShift } from "@/core/movepin";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { en } from "@/i18n/en";
import { besidePointer } from "@/ui/pindrag";
import { drawMovePreview } from "@/ui/pinmovepreview";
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
    drawMovePreview(host as unknown as HTMLElement, planPinMove(doc, "tA", from, to)!, t);
    return host;
  };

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

  it("leaves out the middle of a long list and keeps its ends", () => {
    const nets = Array.from({ length: 40 }, (_, i) => `N${i + 1}`);
    const list = shown(star({ A: pins(...nets) }), "1", "40").children[2]!;
    expect(list.children).toHaveLength(8);
    expect(list.children[0]!.textContent).toBe("N4040 → 39");
    expect(list.children[6]!.textContent).toBe("+ 32 more, each to the next pin");
    expect(list.children[7]!.textContent).toBe("N22 → 1");
  });

  it("stays on screen at either edge", () => {
    expect(besidePointer(100, 200, 1000)).toBe(114);
    expect(besidePointer(950, 200, 1000)).toBe(736);
    expect(besidePointer(150, 300, 320)).toBe(8);
  });
});
