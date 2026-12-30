import { describe, expect, it } from "vitest";
import {
  applyCanPoints,
  busOfSplice,
  fromSource,
  readCanBus,
  turned,
  turnPlan,
  type CanPoint,
} from "@/core/canpoints";
import { canTrunks } from "@/core/cansplice";
import { addCableColumn, cableStates, setWireCable } from "@/core/cables";
import { nodeForTable } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { deleteConnector } from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { t } from "@/i18n";
import { goes, table, type PinRow } from "./nethelpers";

const loose = (h = "CAN_H", l = "CAN_L"): PinRow[] => [
  { cav: "1", net: h },
  { cav: "2", net: l },
];

/**
 * ECU and FW at the ends of a trunk of three branches, with INV and TB leaving it
 * at the two junctions and DBG not on the drawing's bundle yet.
 */
function harness(): HarnessDoc {
  const node = (id: string, x: number, y = 0, kind = "connector") => ({
    id: `n${id}`,
    x,
    y,
    kind,
    name: kind === "connector" ? id : "",
  });
  const seg = (id: string, a: string, b: string, len = "") => ({ id, a: `n${a}`, b: `n${b}`, len });
  return normalizeDoc({
    nodes: [
      node("ECU", 0),
      node("J1", 300, 0, "junction"),
      node("J2", 600, 0, "junction"),
      node("FW", 900),
      node("INV", 300, 200),
      node("TB", 600, 200),
      node("DBG", 900, 400),
    ],
    segments: [
      seg("s1", "ECU", "J1"),
      seg("s2", "J2", "J1"),
      seg("s3", "J2", "FW"),
      seg("si", "J1", "INV"),
      seg("st", "J2", "TB"),
    ],
    tables: [
      table("ECU", [
        { cav: "1", net: "CAN_H", to: "FW", pin: "1" },
        { cav: "2", net: "CAN_L", to: "FW", pin: "2" },
      ]),
      table("FW", [
        { cav: "1", net: "CAN_H", to: "ECU", pin: "1" },
        { cav: "2", net: "CAN_L", to: "ECU", pin: "2" },
      ]),
      table("INV", loose()),
      table("TB", loose()),
      table("DBG", loose()),
    ],
    nets: [
      { name: "CAN_H", color: "yellow", join: "splice" },
      { name: "CAN_L", color: "green", join: "splice" },
    ],
  });
}
const point = (at: string, connector = "", stub = ""): CanPoint => ({
  at,
  nodes: connector ? [{ connector, pins: { H: "1", L: "2" }, stub }] : [],
});
const trunk = (doc: HarnessDoc, segment = "s2") => canTrunks(doc, segment)[0]!;
const apply = (doc: HarnessDoc, points: CanPoint[], total = "", segment = "s2") =>
  applyCanPoints(doc, t, trunk(doc, segment), { points, total });
const cuts = (doc: HarnessDoc) =>
  Object.fromEntries(
    wireRowsWithLength(doc).map((w) => [[w.from, w.to].sort().join(" "), w.lengthMm ?? null]),
  );
const anchorOf = (doc: HarnessDoc, name: string): string => {
  const id = doc.nodes.find((n) => n.name === name)!.id;
  const show = doc.segments.find((s) => s.a === id || s.b === id)!;
  return show.a === id ? show.b : show.a;
};

describe("several splices along a trunk", () => {
  it("cuts them all in, with where they are and how long their stubs are", () => {
    const doc = harness();
    const made = apply(doc, [point("300", "INV", "214"), point("70 cm", "TB", "213")], "1107");
    expect(made).toMatchObject({ ok: true, splices: ["S1", "S2"], made: [] });
    expect(cuts(doc)).toEqual({
      "ECU.1 S1.H": 300,
      "ECU.2 S1.L": 300,
      "S1.H S2.H": 400,
      "S1.L S2.L": 400,
      "FW.1 S2.H": 407,
      "FW.2 S2.L": 407,
      "INV.1 S1.H": 214,
      "INV.2 S1.L": 214,
      "S2.H TB.1": 213,
      "S2.L TB.2": 213,
    });
    // each where the branch of its node leaves the bundle, with no branch cut for it
    expect([anchorOf(doc, "S1"), anchorOf(doc, "S2")]).toEqual(["nJ1", "nJ2"]);
    expect(doc.segments).toHaveLength(7);
    expect(validateDoc(doc, (k) => k).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("reads them back from any leg, and from the far end", () => {
    const doc = harness();
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    const bus = readCanBus(doc, { wires: { H: ["S1.H", "S2.H"], L: ["S1.L", "S2.L"] } })!;
    expect(bus).toMatchObject({
      ends: ["ECU", "FW"],
      total: "1107",
      points: [
        { name: "S1", at: "300", nodes: [{ connector: "INV", pins: { H: "1", L: "2" }, stub: "214" }] },
        { name: "S2", at: "700", nodes: [{ connector: "TB", stub: "213" }] },
      ],
    });
    const back = readCanBus(doc, { wires: { H: ["FW.1", "S2.H"], L: ["FW.2", "S2.L"] } })!;
    expect(back.ends).toEqual(["FW", "ECU"]);
    expect(back.points.map((p) => [p.name, p.at])).toEqual([
      ["S2", "407"],
      ["S1", "807"],
    ]);
  });

  it("is measured from where its net starts, or from the other end", () => {
    const doc = harness();
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    const from = (d: HarnessDoc) => readCanBus(d, fromSource(d, busOfSplice(d, spliceId)!))!;
    const spliceId = doc.nodes.find((n) => n.name === "S1")!.id;
    doc.nets![0]!.from = "FW.1";
    expect(from(doc).ends).toEqual(["FW", "ECU"]);
    doc.nets![0]!.from = "ECU.1";
    expect(from(doc).ends).toEqual(["ECU", "FW"]);
    const other = readCanBus(doc, turned(fromSource(doc, busOfSplice(doc, spliceId)!)))!;
    expect(turnPlan(from(doc))).toEqual({ ...from(doc), points: other.points });
    expect(turnPlan({ points: [point("300")], total: "" })).toBeNull();
    expect(
      turnPlan({ points: [point("", "A"), point("", "B")], total: "" })?.points.map(
        (p) => p.nodes[0]!.connector,
      ),
    ).toEqual(["B", "A"]);
    expect(busOfSplice(doc, "nECU")).toBeNull();
  });

  it("puts one between two that are there, and moves nothing else", () => {
    const doc = harness();
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    const bus = readCanBus(doc, trunk(doc, "s1"))!;
    const [first, last] = bus.points as [CanPoint, CanPoint];
    const done = apply(doc, [first, last, point("500", "DBG", "231")], bus.total, "s1");
    expect(done).toMatchObject({ ok: true, splices: ["S3"] });
    expect(cuts(doc)).toMatchObject({
      "ECU.1 S1.H": 300,
      "S1.H S3.H": 200,
      "S2.H S3.H": 200,
      "FW.2 S2.L": 407,
      "DBG.1 S3.H": 231,
      "INV.1 S1.H": 214,
    });
    // DBG had no branch: it gets one from the splice, on the way between the two others
    const anchor = doc.nodes.find((n) => n.id === anchorOf(doc, "S3"))!;
    expect(anchor.x).toBeCloseTo(450, 0);
    expect(doc.segments.some((s) => s.b === "nDBG" || s.a === "nDBG")).toBe(true);
  });

  it("changes the distances and stubs of splices that are there", () => {
    const doc = harness();
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    const bus = readCanBus(doc, trunk(doc, "s1"))!;
    bus.points[0]!.at = "350";
    bus.points[1]!.nodes[0]!.stub = "";
    expect(apply(doc, bus.points, "1200", "s1")).toMatchObject({ ok: true, splices: [] });
    expect(cuts(doc)).toMatchObject({
      "ECU.1 S1.H": 350,
      "S1.H S2.H": 350,
      "FW.1 S2.H": 500,
      "S2.H TB.1": null,
      "INV.1 S1.H": 214,
    });
  });

  it("keeps the order of the list where nobody has measured, and writes no length", () => {
    const doc = harness();
    expect(apply(doc, [point("", "INV"), point("", "TB", "213")])).toMatchObject({ ok: true });
    expect(goes(doc, "INV")).toEqual(["S1.H", "S1.L"]);
    expect(goes(doc, "FW")).toEqual(["S2.H", "S2.L"]);
    expect(cuts(doc)).toMatchObject({ "ECU.1 S1.H": null, "S1.H S2.H": null, "S2.H TB.1": 213 });
    const plain = harness();
    apply(plain, [point("", "INV")]);
    expect(plain.tables.some((x) => x.head?.includes("Length"))).toBe(false);
  });

  it("makes a connector that is not on the drawing, and a splice with nothing on it", () => {
    const doc = harness();
    const done = apply(doc, [point("100"), point("200", "NEW", "90")], "1000");
    expect(done).toMatchObject({ ok: true, splices: ["S1", "S2"], made: [{}] });
    expect(cuts(doc)).toMatchObject({ "ECU.1 S1.H": 100, "S1.H S2.H": 100, "NEW.1 S2.H": 90 });
  });

  it("cuts the cable with the wires, each piece as long as its leg", () => {
    const doc = harness();
    addCableColumn(doc, "Cable");
    setWireCable(doc, ["ECU.1", "FW.1"], "CAN", "twistedShielded");
    setWireCable(doc, ["ECU.2", "FW.2"], "CAN");
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    const states = cableStates(doc).map((c) => [c.ends?.join(" "), c.lengthMm]);
    expect(states).toHaveLength(5);
    expect(states).toEqual(
      expect.arrayContaining([
        ["ECU S1", 300],
        ["INV S1", 214],
      ]),
    );
    expect(states.map(([, mm]) => mm).sort()).toEqual([213, 214, 300, 400, 407]);
  });

  it("is one undo step, and a splice deleted joins the two legs again", () => {
    const store = new Store();
    store.load(harness());
    const before = JSON.stringify(store.doc);
    store.edit(
      (doc) => void apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107"),
      "x",
    );
    store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    store.redo();
    const splice = store.doc.nodes.find((n) => n.name === "S1")!;
    store.edit((doc) => void deleteConnector(doc, "S1", splice.id), "x");
    expect(cuts(store.doc)).toMatchObject({ "ECU.1 S2.H": 700, "FW.1 S2.H": 407 });
    expect(store.doc.tables.every((x) => nodeForTable(store.doc, x))).toBe(true);
  });
});

describe("a stub that goes to the wrong place", () => {
  const spliced = (setup?: (doc: HarnessDoc) => void): HarnessDoc => {
    const doc = harness();
    setup?.(doc);
    apply(doc, [point("300", "INV", "214"), point("700", "TB", "213")], "1107");
    return doc;
  };
  const send = (doc: HarnessDoc, change: (points: CanPoint[]) => void) => {
    const bus = readCanBus(doc, trunk(doc, "s1"))!;
    change(bus.points);
    return apply(doc, bus.points, bus.total, "s1");
  };

  it("is sent to another connector, with its splice and the trunk left alone", () => {
    const doc = spliced();
    const nodes = doc.nodes.length;
    const done = send(doc, (points) => {
      points[0]!.nodes = [{ connector: "DBG", pins: { H: "1", L: "2" }, stub: "231" }];
    });
    expect(done).toMatchObject({ ok: true, splices: [], moved: ["DBG"], made: [] });
    expect(cuts(doc)).toEqual({
      "ECU.1 S1.H": 300,
      "ECU.2 S1.L": 300,
      "S1.H S2.H": 400,
      "S1.L S2.L": 400,
      "FW.1 S2.H": 407,
      "FW.2 S2.L": 407,
      "DBG.1 S1.H": 231,
      "DBG.2 S1.L": 231,
      "S2.H TB.1": 213,
      "S2.L TB.2": 213,
    });
    expect(goes(doc, "INV")).toEqual(["", ""]);
    expect(doc.tables.find((x) => x.title === "S1")!.rows).toHaveLength(6);
    expect(doc.nodes).toHaveLength(nodes);
  });

  it("can have H and L turned round on the same connector", () => {
    const doc = spliced();
    send(doc, (points) => (points[0]!.nodes[0]!.pins = { H: "2", L: "1" }));
    // the pins say which net they are on, and that is not overruled
    expect(goes(doc, "INV")).toEqual(["S1.H", "S1.L"]);
    const bare = spliced((d) => {
      for (const row of d.tables.find((x) => x.title === "INV")!.rows) row[1] = "";
    });
    for (const row of bare.tables.find((x) => x.title === "INV")!.rows) row[1] = "";
    expect(send(bare, (points) => (points[0]!.nodes[0]!.pins = { H: "2", L: "1" }))).toMatchObject({
      ok: true,
    });
    expect(goes(bare, "INV")).toEqual(["S1.L", "S1.H"]);
  });

  it("takes its cable along and leaves none behind", () => {
    const doc = spliced((d) => {
      addCableColumn(d, "Cable");
      setWireCable(d, ["ECU.1", "FW.1"], "CAN", "twistedShielded");
      setWireCable(d, ["ECU.2", "FW.2"], "CAN");
    });
    const names = () => doc.cables!.map((c) => c.name).sort();
    const had = names();
    const stub = cableStates(doc).find((c) => c.ends?.includes("INV"))!.cable.name;
    send(doc, (points) => (points[0]!.nodes[0]!.connector = "DBG"));
    expect(names()).toEqual(had);
    expect(cableStates(doc).find((c) => c.cable.name === stub)).toMatchObject({ lengthMm: 214 });
    expect(cableStates(doc).find((c) => c.cable.name === stub)!.ends).toContain("DBG");
  });

  it("is given to a splice that had none", () => {
    const doc = harness();
    apply(doc, [point("300")], "1000");
    const done = send(doc, (points) => points[0]!.nodes.push(point("", "INV", "90").nodes[0]!));
    expect(done).toMatchObject({ ok: true, moved: ["INV"] });
    expect(cuts(doc)).toMatchObject({ "INV.1 S1.H": 90, "INV.2 S1.L": 90 });
  });

  it("stays where it is when the new place cannot take it, or none is given", () => {
    const doc = spliced();
    const before = JSON.stringify(doc);
    expect(send(doc, (points) => (points[0]!.nodes[0]!.connector = "TB"))).toMatchObject({
      reason: "occupied",
      pin: "TB.1",
      row: 0,
    });
    expect(send(doc, (points) => (points[0]!.nodes[0]!.connector = ""))).toMatchObject({ reason: "name" });
    expect(send(doc, (points) => (points[0]!.nodes = []))).toMatchObject({ reason: "name" });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe("where a splice is drawn", () => {
  const at = (doc: HarnessDoc, name: string) => {
    const { x, y } = doc.nodes.find((n) => n.name === name)!;
    return [x, y];
  };

  it("is on the bundle, where the branch of its node leaves it", () => {
    const doc = harness();
    apply(doc, [point("300", "INV"), point("700", "TB")], "1107");
    expect([at(doc, "S1"), at(doc, "S2")]).toEqual([
      [300, 0],
      [600, 0],
    ]);
  });

  it("is further along when that junction has a splice already", () => {
    const doc = harness();
    doc.segments.find((s) => s.id === "st")!.a = "nJ1";
    apply(doc, [point("", "INV"), point("", "TB")]);
    expect(at(doc, "S1")).toEqual([300, 0]);
    const [x, y] = at(doc, "S2");
    expect(x).toBeGreaterThan(334);
    expect(x).toBeLessThan(900);
    expect(y).toBe(0);
  });
});

describe("what cannot be done", () => {
  const refused = (points: CanPoint[], total = "1000") => {
    const doc = harness();
    const before = JSON.stringify(doc);
    const done = apply(doc, points, total);
    // nothing of it is done, the points before the one that is wrong included
    expect(JSON.stringify(doc)).toBe(before);
    return done;
  };

  it("says which point it is and leaves the drawing alone", () => {
    const ok = point("100", "INV");
    expect(refused([ok, point("far", "TB")])).toEqual({ ok: false, reason: "length", row: 1 });
    expect(refused([ok, point("200", "TB", "short")])).toEqual({ ok: false, reason: "length", row: 1 });
    expect(refused([ok, point("100", "TB")])).toEqual({ ok: false, reason: "order", row: 1 });
    expect(refused([point("200", "INV"), point(""), point("100", "TB")])).toEqual({
      ok: false,
      reason: "order",
      row: 2,
    });
    expect(refused([ok], "100")).toEqual({ ok: false, reason: "total", row: 1 });
    expect(refused([ok], "x")).toEqual({ ok: false, reason: "length", row: 1 });
    expect(refused([ok, point("200", "INV")])).toEqual({
      ok: false,
      reason: "occupied",
      pin: "INV.1",
      row: 1,
    });
  });

  it("does not put a splice that is there out of its order, or leave one out", () => {
    const doc = harness();
    apply(doc, [point("300", "INV"), point("700", "TB")], "1107");
    const { points } = readCanBus(doc, trunk(doc, "s1"))!;
    const [first, last] = points as [CanPoint, CanPoint];
    expect(apply(doc, [{ ...first, at: "800" }, last], "1107", "s1")).toMatchObject({ reason: "order" });
    expect(apply(doc, [first], "1107", "s1")).toMatchObject({ reason: "gone" });
  });
});
