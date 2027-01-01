import { describe, expect, it, vi } from "vitest";
import { busesAt, busLegs, busStops, canBuses, measureBus, type BusPart, type BusStop } from "@/core/canbus";
import { addCableColumn, setWireCable } from "@/core/cables";
import { addLineNodes, canTrunks, spliceLine } from "@/core/cansplice";
import { mateConnectors } from "@/core/graphedit";
import { connectNet } from "@/core/netconnect";
import { normalizeDoc } from "@/core/normalize";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { star, table, type PinRow } from "./nethelpers";

// the sums of the branches are what is looked at here, and they are off for now
vi.mock("@/core/cutsource", () => ({ CUT_FROM_BRANCHES: true }));

const pair = (to = "", h = "", l = ""): PinRow[] => [
  { cav: "1", net: "CAN_H", color: "white", ...(to ? { to, pin: h } : {}) },
  { cav: "2", net: "CAN_L", color: "blue", ...(to ? { to, pin: l } : {}) },
];

/** A and B at the ends of a metre of bundle, wired to each other, and C and D not yet on the bus. */
function straight(): HarnessDoc {
  const node = (id: string, x: number, y = 0) => ({ id: `n${id}`, x, y, kind: "connector", name: id });
  return normalizeDoc({
    nodes: [node("A", 0), node("B", 1000), node("C", 300, 300), node("D", 700, 300)],
    segments: [{ id: "s", a: "nA", b: "nB", len: "1000 mm" }],
    tables: [
      table("A", pair("B", "1", "2")),
      table("B", pair("A", "1", "2")),
      table("C", pair()),
      table("D", pair()),
    ],
    nets: [
      { name: "CAN_H", color: "white", join: "splice" },
      { name: "CAN_L", color: "blue", join: "splice" },
    ],
  });
}

function splice(
  doc: HarnessDoc,
  segment: string,
  connector: string,
  lengths: [string, string],
  stub: string,
) {
  const at = { segment, share: 0.5, lengths };
  const node = { connector, pins: { H: "1", L: "2" }, stub };
  const out = spliceLine(doc, t, at, canTrunks(doc, segment)[0]!, [node]);
  if (!out.ok) throw new Error(out.reason);
  return out;
}

/** The same bus with C and D spliced in. */
function spliced(): { doc: HarnessDoc; first: string; second: string } {
  const doc = straight();
  const one = splice(doc, "s", "C", ["300 mm", "700 mm"], "150 mm");
  const rest = doc.segments.find((s) => s.len === "700 mm")!;
  const two = splice(doc, rest.id, "D", ["400 mm", "300 mm"], "250 mm");
  return { doc, first: one.name, second: two.name };
}

const said = (stop: BusStop): string =>
  stop.place.names.join("+") + (stop.branches.length ? `(${stop.branches.map(said).join(" ")})` : "");
const drawn = (part: BusPart | undefined): string => (part?.trunk ?? []).map(said).join(" - ");
const only = (doc: HarnessDoc) => {
  const buses = canBuses(doc);
  expect(buses).toHaveLength(1);
  return buses[0]!;
};

describe("a whole CAN bus", () => {
  it("is not there in a drawing without one", () => {
    expect(canBuses(normalizeDoc({}))).toEqual([]);
    expect(canBuses(star({ A: [{ cav: "1", net: "24V", to: "B", pin: "1" }], B: [{ cav: "1" }] }))).toEqual(
      [],
    );
  });

  it("goes through its splices from end to end, with the nodes hanging from them", () => {
    const { doc, first, second } = spliced();
    const bus = only(doc);
    expect(bus.parts).toHaveLength(1);
    expect(drawn(bus.parts[0])).toBe(`A - ${first}(C) - ${second}(D) - B`);
    expect(busStops(bus.parts[0]!).filter((s) => s.place.kind === "canSplice")).toHaveLength(2);
    expect(bus.names).toEqual({ H: "CAN_H", L: "CAN_L" });
    expect(bus.loose).toEqual([]);
    expect(measureBus(bus.parts[0]!)).toEqual({
      trunkMm: 1000,
      stub: { name: "D", mm: 250 },
      stubUnknown: false,
    });
  });

  it("keeps the trunk the way it was cut when a branch is longer than what is left of it", () => {
    const doc = straight();
    const { name } = splice(doc, "s", "C", ["300 mm", "700 mm"], "9000 mm");
    expect(drawn(only(doc).parts[0])).toBe(`A - ${name}(C) - B`);
  });

  it("reads each wire from the place before to the place after", () => {
    const { doc, first, second } = spliced();
    const legs = busLegs(only(doc).parts[0]!);
    expect(legs.map((l) => `${l.wires.H?.from} ${l.wires.H?.to}`)).toEqual([
      `A.1 ${first}.H`,
      `${first}.H ${second}.H`,
      `${second}.H B.1`,
      `${first}.H C.1`,
      `${second}.H D.1`,
    ]);
    expect(legs.every((l) => l.wires.L?.color === "blue")).toBe(true);
  });

  it("reads left to right as the sheet does", () => {
    const { doc, first, second } = spliced();
    for (const n of doc.nodes) n.x = -n.x;
    expect(drawn(only(doc).parts[0])).toBe(`B - ${second}(D) - ${first}(C) - A`);
  });

  it("has two nodes on one splice", () => {
    const doc = straight();
    const { splice: id, name } = splice(doc, "s", "C", ["300 mm", "700 mm"], "");
    expect(addLineNodes(doc, t, id, [{ connector: "D", pins: { H: "1", L: "2" }, stub: "50 mm" }]).ok).toBe(
      true,
    );
    const [part] = only(doc).parts;
    expect(drawn(part)).toBe(`A - ${name}(C D) - B`);
    expect(measureBus(part!)).toMatchObject({ stub: { name: "D", mm: 50 }, stubUnknown: true });
  });

  it("follows the drawing after an edit", () => {
    const { doc } = spliced();
    only(doc);
    doc.segments.find((s) => s.len === "300 mm")!.len = "";
    expect(measureBus(only(doc).parts[0]!).trunkMm).toBeNull();
  });

  it("says which wire a leg is without", () => {
    const doc = straight();
    for (const owner of ["A", "B"]) doc.tables.find((x) => x.title === owner)!.rows.pop();
    const [leg] = busLegs(only(doc).parts[0]!);
    expect(leg!.wires.H).toBeDefined();
    expect(leg!.wires.L).toBeUndefined();
  });

  it("names the pins that are on the net and not on the bus", () => {
    expect(only(straight()).loose).toEqual(["C.1", "C.2", "D.1", "D.2"]);
  });

  it("goes through the middle connectors of a daisy chain", () => {
    const doc = star({ A: pair(), B: pair(), C: pair() });
    for (const net of doc.nets!) Object.assign(net, { join: "daisy", order: ["A", "C", "B"] });
    for (const net of ["CAN_H", "CAN_L"]) connectNet(doc, net);
    const names = only(doc).parts[0]!.trunk.map((s) => s.place.names[0]);
    expect([names, [...names].reverse()]).toContainEqual(["A", "C", "B"]);
  });

  it("takes the plain splice of H and the one of L as one place", () => {
    const doc = star({ A: pair(), B: pair(), C: pair() });
    for (const net of doc.nets!) net.join = "splice";
    for (const net of ["CAN_H", "CAN_L"]) connectNet(doc, net);
    const [part] = only(doc).parts;
    const joints = busStops(part!).filter((s) => s.place.kind === "splice");
    expect(joints).toHaveLength(1);
    expect(joints[0]!.place.names).toHaveLength(2);
    expect(busLegs(part!).every((l) => l.wires.H && l.wires.L)).toBe(true);
  });

  it("goes on through two connectors plugged into each other", () => {
    const doc = star({
      A: pair("X", "1", "2"),
      X: pair("A", "1", "2"),
      Y: pair("B", "1", "2"),
      B: pair("Y", "1", "2"),
    });
    doc.segments = doc.segments.filter((s) => s.a !== "nX" && s.a !== "nY");
    mateConnectors(doc, "nX", "nY");
    const [part, ...others] = only(doc).parts;
    expect(others).toEqual([]);
    expect(part!.trunk).toHaveLength(4);
    expect(busLegs(part!).filter((l) => l.mated)).toHaveLength(1);
  });

  it("keeps apart two buses of one connector", () => {
    const two = (to: string): PinRow[] => [
      { cav: "1", net: "CAN1_H", to, pin: "1" },
      { cav: "2", net: "CAN1_L", to, pin: "2" },
      { cav: "3", net: "CAN2_H", to, pin: "3" },
      { cav: "4", net: "CAN2_L", to, pin: "4" },
    ];
    expect(canBuses(star({ A: two("B"), B: two("A") })).map((b) => b.names.H)).toEqual(["CAN1_H", "CAN2_H"]);
  });

  it("shows the parts of a bus that is not all wired, and where one closes on itself", () => {
    const apart = star({ A: pair("B", "1", "2"), B: pair(), C: pair("D", "1", "2"), D: pair() });
    expect(only(apart).parts.map((p) => p.trunk.length)).toEqual([2, 2]);
    const ring = star({
      A: pair("B", "1", "2"),
      B: pair("C", "1", "2"),
      C: pair("A", "1", "2"),
    });
    const [part] = only(ring).parts;
    expect(part!.trunk).toHaveLength(3);
    expect(part!.rings).toHaveLength(1);
  });

  it("is found from its splices, its nodes and the branches it runs through", () => {
    const { doc } = spliced();
    const buses = canBuses(doc);
    for (const { id } of [...doc.nodes.filter((n) => n.name), doc.segments[0]!])
      expect(busesAt(buses, id)).toHaveLength(1);
    expect(busesAt(buses, "gone")).toEqual([]);
  });

  it("gives each leg the cable it is in", () => {
    const doc = straight();
    addCableColumn(doc, "Cable");
    const { wires } = canTrunks(doc, "s")[0]!;
    for (const ends of Object.values(wires)) setWireCable(doc, [...ends], "BUS");
    splice(doc, "s", "C", ["300 mm", "700 mm"], "");
    expect(busLegs(only(doc).parts[0]!).map((l) => l.wires.H?.cable)).toEqual(["BUS", "BUS-2", "BUS-3"]);
  });

  it("does not change the drawing", () => {
    const { doc } = spliced();
    const before = JSON.stringify(doc);
    canBuses(doc);
    expect(JSON.stringify(doc)).toBe(before);
  });
});
