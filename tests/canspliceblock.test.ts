import { beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { canBuses, isWaiting } from "@/core/canbus";
import { applyCanPoints, pointOnBus } from "@/core/canpoints";
import { moveNode } from "@/core/graphedit";
import { normalizeDoc } from "@/core/normalize";
import { Store } from "@/core/store";
import type { HarnessDoc, Selection } from "@/core/types";
import { t } from "@/i18n";
import { canJunctionItems, canSpliceItems, joinCanSplice } from "@/ui/cansplice";
import { table } from "./nethelpers";

const can = (to = "") => [
  { cav: "1", net: "CAN_H", to, pin: to && "1" },
  { cav: "2", net: "CAN_L", to, pin: to && "2" },
];

/** ECU and FW with the bus on two branches between them, INV beside it, and LAMP with no CAN pins. */
function harness(): HarnessDoc {
  const node = (id: string, x: number, y = 0, kind = "connector") => ({
    ...{ id: `n${id}`, x, y, kind },
    name: kind === "connector" ? id : "",
  });
  return normalizeDoc({
    nodes: [
      node("ECU", 0),
      node("J", 400, 0, "junction"),
      node("FW", 1000),
      node("INV", 500, 300),
      node("LAMP", 400, 300),
    ],
    segments: [
      { id: "s1", a: "nECU", b: "nJ", len: "" },
      { id: "s2", a: "nFW", b: "nJ", len: "" },
      { id: "sl", a: "nJ", b: "nLAMP", len: "" },
    ],
    tables: [
      table("ECU", can("FW")),
      table("FW", can("ECU")),
      table("INV", can()),
      table("LAMP", [{ cav: "1", net: "LIGHT" }]),
    ],
    nets: [{ name: "CAN_H" }, { name: "CAN_L" }],
  });
}
const busOf = (doc: HarnessDoc) => canBuses(doc)[0]!;
const spliceOf = (doc: HarnessDoc) => doc.nodes.find((n) => n.style === "cansplice")!;

describe("a splice where the bus is pointed at", () => {
  it("is as far along as that is, when the length of the bus is known", () => {
    const doc = harness();
    applyCanPoints(doc, t, busOf(doc), { points: [], total: "2000" });
    // s2 is drawn from the far end: a quarter of it from FW is 850 of 1000
    expect(pointOnBus(doc, busOf(doc), { segment: "s2", share: 0.25 })).toMatchObject({
      ...{ index: 0, point: { at: "1700", nodes: [] } },
    });
    expect(pointOnBus(doc, busOf(doc), { segment: "sl", share: 0.5 })).toBeNull();
  });

  it("comes before the splices past it, and is never at the same distance as one", () => {
    const doc = harness();
    applyCanPoints(doc, t, busOf(doc), { points: [{ at: "1000", nodes: [] }], total: "2000" });
    const cut = doc.segments.find((s) => s.a === "nFW")!;
    expect(pointOnBus(doc, busOf(doc), { segment: "s1", share: 0.5 })).toMatchObject({
      ...{ index: 0, point: { at: "400" } },
    });
    expect(pointOnBus(doc, busOf(doc), { segment: cut.id, share: 0.9999 })).toMatchObject({
      ...{ index: 1, point: { at: "1001" } },
    });
  });

  it("is drawn there when no distance is known, and at the distance when one is", () => {
    const placed = (at: string, total: string): number => {
      const doc = harness();
      const spot = { segment: "s1", share: 0.5 };
      expect(applyCanPoints(doc, t, busOf(doc), { points: [{ at, nodes: [], spot }], total }).ok).toBe(true);
      return spliceOf(doc).x;
    };
    expect(placed("", "")).toBeCloseTo(200);
    expect(placed("1600", "2000")).toBeCloseTo(800);
  });
});

it("keeps the stub length written before it goes anywhere, through a save, until it does", () => {
  const doc = harness();
  const put = (at: string, stub: string) =>
    applyCanPoints(doc, t, busOf(doc), {
      total: "2000",
      points: [{ ...busOf(doc).points[0], at, nodes: [], stub }],
    });
  expect(put("500", "0,2 m")).toMatchObject({ ok: true });
  const again = normalizeDoc(JSON.parse(JSON.stringify(doc)));
  expect(busOf(again).points[0]).toMatchObject({ stub: "200", nodes: [] });
  expect(put("500", "long")).toMatchObject({ ok: false, reason: "length" });
  put("500", "");
  expect(spliceOf(doc)).not.toHaveProperty("stub");
});

it("takes the bundle along when it is dragged", () => {
  const doc = harness();
  applyCanPoints(doc, t, busOf(doc), { points: [{ at: "500", nodes: [] }], total: "2000" });
  const splice = spliceOf(doc);
  const shown = doc.segments.find((s) => s.a === splice.id || s.b === splice.id)!;
  const under = doc.nodes.find((n) => n.id === (shown.a === splice.id ? shown.b : shown.a))!;
  moveNode(doc, splice.id, { x: splice.x + 30, y: 60 });
  expect([under.x, under.y]).toEqual([splice.x, splice.y]);
});

describe("letting go of the handle of a splice", () => {
  let store: Store;
  let said: string[];
  let app: AppContext;
  const tag = (): string => store.doc.tables.find((x) => x.tag !== undefined)!.tag!;
  const drop = (over: Selection): void => joinCanSplice(app, spliceOf(store.doc).id, over);

  beforeEach(() => {
    const doc = harness();
    applyCanPoints(doc, t, busOf(doc), { points: [{ at: "500", nodes: [], stub: "215" }], total: "2000" });
    store = new Store();
    store.load(doc);
    said = [];
    app = {
      ...{ store, t, refreshProps: () => {}, renderer: { entityBBox: () => null } },
      get doc() {
        return store.doc;
      },
      toast: { show: (text: string) => said.push(text), error: (text: string) => said.push(`! ${text}`) },
    } as unknown as AppContext;
  });

  it("joins it to the connector, with its pins and the stub as written, in one undo step", () => {
    expect(tag()).toBe("500 mm → ? 215 mm");
    expect(isWaiting(tag())).toBe(true);
    drop({ type: "node", id: "nINV" });
    expect(tag()).toBe("500 mm → INV 215 mm");
    expect(isWaiting(tag())).toBe(false);
    expect(busOf(store.doc).points[0]!.nodes[0]!.pins).toEqual({ H: "1", L: "2" });
    expect(store.selection).toEqual({ type: "node", id: spliceOf(store.doc).id });
    store.undo();
    expect(tag()).toBe("500 mm → ? 215 mm");
  });

  it("takes the table of a connector for the connector", () => {
    drop({ type: "table", id: store.doc.tables.find((x) => x.title === "INV")!.id });
    expect(tag()).toBe("500 mm → INV 215 mm");
  });

  it("says why when there is nothing there to join, or it is on the bus already", () => {
    const before = JSON.stringify(store.doc);
    drop({ type: "node", id: "nJ" });
    drop({ type: "node", id: "nFW" });
    expect(said).toEqual([`! ${t("toast.canJoin.where")}`, `! ${t("toast.canJoin.on", { name: "FW" })}`]);
    expect(JSON.stringify(store.doc)).toBe(before);
  });

  it("is offered on the branches of the bus, and not on another", () => {
    expect(canSpliceItems(app, "s2", { x: 700, y: 0 })).toHaveLength(1);
    expect(canSpliceItems(app, "sl", { x: 400, y: 100 })).toHaveLength(0);
    expect(canJunctionItems(app, "nJ")).toHaveLength(1);
    expect(canJunctionItems(app, "nLAMP")).toHaveLength(0);
  });
});
