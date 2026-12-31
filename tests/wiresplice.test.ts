import { beforeEach, describe, expect, it } from "vitest";
import type { AppContext } from "@/app/context";
import { addCable, addCableColumn, cableStates, setWireCable } from "@/core/cables";
import { allLines, busOfSplice, splicedLines, type CanPoint } from "@/core/canbus";
import { applyCanPoints } from "@/core/canpoints";
import { canBeOnLine, putOnLine } from "@/core/cansplice";
import { LINE_SPLICE } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { deleteConnector } from "@/core/rewire";
import { wireRowsWithLength } from "@/core/routing";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { t } from "@/i18n";
import { joinSplice, spliceItems } from "@/ui/cansplice";
import type { MenuItem } from "@/ui/menu";
import { table, type PinRow } from "./nethelpers";

const node = (id: string, x: number, y = 0, more = {}) => ({
  ...{ id: `n${id}`, x, y, kind: "connector", name: id },
  ...more,
});
const seg = (id: string, a: string, b: string) => ({ id, a: `n${a}`, b: `n${b}`, len: "" });
const names = (item: MenuItem): string => ("label" in item ? (item.label ?? "") : "");

/** PDM feeds PUMP with 24 V over one branch, and FAN1 and FAN2 wait for it. `pdm` is its other pins. */
function harness(pdm: PinRow[] = []): HarnessDoc {
  return normalizeDoc({
    nodes: [node("PDM", 0), node("PUMP", 1000), node("FAN1", 300, 300), node("FAN2", 700, 300)],
    segments: [seg("s", "PDM", "PUMP")],
    tables: [
      table("PDM", [{ cav: "3", net: "24V", color: "red", to: "PUMP", pin: "1" }, ...pdm]),
      table("PUMP", [
        { cav: "1", net: "24V", color: "red", to: "PDM", pin: "3" },
        { cav: "2", net: "GND", to: pdm.length ? "PDM" : "", pin: pdm.length ? "4" : "" },
      ]),
      table("FAN1", [
        { cav: "A", net: "24V" },
        { cav: "B", net: "24V" },
      ]),
      table("FAN2", [{ cav: "A", net: "24V" }]),
    ],
    nets: [{ name: "24V", from: "PDM.3" }, { name: "GND" }],
  });
}
const line = (doc: HarnessDoc) => allLines(doc)[0]!;
const point = (at: string, connector = "", stub = ""): CanPoint => ({
  at,
  nodes: connector ? [{ connector, pins: { "1": "A" }, stub }] : [],
});
const put = (doc: HarnessDoc, points: CanPoint[], total = "1400") =>
  applyCanPoints(doc, t, line(doc), { points, total });
const cuts = (doc: HarnessDoc): Record<string, number | null> =>
  Object.fromEntries(
    wireRowsWithLength(doc).map((w) => [[w.from, w.to].sort().join(" "), w.lengthMm ?? null]),
  );

describe("splices on a wire that is no CAN bus", () => {
  it("are as many as asked for, each with its distance and its stub", () => {
    const doc = harness();
    expect(line(doc)).toMatchObject({ net: "24V", ends: ["PDM", "PUMP"], points: [] });
    expect(put(doc, [point("200", "FAN1", "120"), point("900", "FAN2", "80")])).toMatchObject({
      ...{ ok: true, splices: ["S1", "S2"] },
    });
    expect(cuts(doc)).toEqual({
      ...{ "PDM.3 S1.1": 200, "S1.1 S2.1": 700, "PUMP.1 S2.1": 500 },
      ...{ "FAN1.A S1.1": 120, "FAN2.A S2.1": 80 },
    });
    expect(doc.nodes.filter((n) => n.style === LINE_SPLICE)).toHaveLength(2);
    const again = splicedLines(normalizeDoc(JSON.parse(JSON.stringify(doc))));
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ total: "1400", points: [{ at: "200" }, { at: "900" }] });
    expect(validateDoc(doc, t).filter((i) => i.severity === "error" && i.rule !== "segment-length")).toEqual(
      [],
    );
  });

  it("go away again and leave the wire as it was", () => {
    const doc = harness();
    put(doc, [point("200", "FAN1", "120")]);
    deleteConnector(doc, "S1", doc.nodes.find((n) => n.name === "S1")!.id);
    expect(cuts(doc)).toEqual({ "PDM.3 PUMP.1": 1400 });
  });

  it("have a name in the tag, as there may be many lines", () => {
    const store = new Store();
    const doc = harness();
    put(doc, [point("200", "FAN1", "120")]);
    store.load(doc);
    expect(store.doc.tables.find((x) => x.title === "S1")!.tag).toBe("S1 200 mm → FAN1 120 mm");
  });

  it("leave a cable whole when its other wires go on, and cut one that is only that wire", () => {
    const both = (cable: string[]): HarnessDoc => {
      const doc = harness([{ cav: "4", net: "GND", to: "PUMP", pin: "2" }]);
      addCable(doc, "W1");
      addCableColumn(doc, "Cable");
      for (const pin of cable) setWireCable(doc, [`PDM.${pin}`, pin === "3" ? "PUMP.1" : "PUMP.2"], "W1");
      const target = allLines(doc).find((l) => l.net === "24V")!;
      expect(applyCanPoints(doc, t, target, { points: [point("200", "FAN1", "9")], total: "1400" }).ok).toBe(
        true,
      );
      return doc;
    };
    const pair = both(["3", "4"]);
    expect(pair.cables!.map((c) => c.name)).toEqual(["W1"]);
    expect(cableStates(pair)[0]!.wires).toHaveLength(3);
    expect(both(["3"]).cables!.map((c) => c.name)).toEqual(["W1", "W1-2", "W1-3"]);
  });
});

describe("a plain splice", () => {
  /** SPL joins the 24 V of PDM, PUMP and FAN1, on a branch of its own at a junction. */
  const plain = (to = "SPL"): HarnessDoc => {
    const doc = harness();
    const raw = JSON.parse(JSON.stringify(doc)) as HarnessDoc;
    raw.nodes.push(
      ...([
        node("J", 500, 0, { kind: "junction", name: "" }),
        node("SPL", 500, 60, { style: "splice" }),
      ] as never[]),
    );
    raw.segments = [
      seg("s1", "PDM", "J"),
      seg("s2", "J", "PUMP"),
      seg("s3", "J", "SPL"),
      seg("s4", "J", "FAN1"),
    ] as never;
    for (const title of ["PDM", "PUMP", "FAN1"]) {
      const row = raw.tables.find((x) => x.title === title)!.rows[0]!;
      const head = raw.tables.find((x) => x.title === title)!.head!;
      row[head.findIndex((h) => /^to$/i.test(h))] = title === "FAN1" ? to : "SPL";
      row[head.findIndex((h) => /^pin$/i.test(h))] = "";
    }
    return normalizeDoc(raw);
  };
  const splice = (doc: HarnessDoc) => doc.nodes.find((n) => n.name === "SPL")!;

  it("goes on the line with the same wires, from where the net starts", () => {
    const doc = plain();
    const before = Object.keys(cuts(doc));
    expect(before).toHaveLength(3);
    expect(putOnLine(doc, t, splice(doc).id)).toBe(true);
    expect(
      Object.keys(cuts(doc))
        .map((w) => w.replace("SPL.1", "SPL"))
        .sort(),
    ).toEqual(before.sort());
    const bus = busOfSplice(doc, splice(doc).id)!;
    expect(bus).toMatchObject({ ends: ["PDM", "PUMP"], points: [{ nodes: [{ connector: "FAN1" }] }] });
    const [p] = bus.points;
    const told = [{ ...p!, at: "200", nodes: [{ ...p!.nodes[0]!, stub: "1200" }] }];
    expect(applyCanPoints(doc, t, bus, { points: told, total: "1400" }).ok).toBe(true);
    expect(cuts(doc)).toEqual({ "PDM.3 SPL.1": 200, "PUMP.1 SPL.1": 1200, "FAN1.A SPL.1": 1200 });
  });

  it("stays plain when it has too few wires, or one that says where it goes on to", () => {
    const annotated = plain("SPL → W1");
    expect(canBeOnLine(annotated, splice(annotated))).toBe(false);
    const doc = plain();
    deleteConnector(doc, "FAN1");
    deleteConnector(doc, "PUMP");
    expect(canBeOnLine(doc, splice(doc))).toBe(false);
    const before = JSON.stringify(doc);
    expect(putOnLine(doc, t, splice(doc).id)).toBe(false);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("is put under a junction of its own when the bundle runs through it", () => {
    const doc = plain();
    const id = splice(doc).id;
    doc.segments = doc.segments.filter((s) => s.id !== "s3");
    for (const s of doc.segments) {
      if (s.a === "nJ") s.a = id;
      if (s.b === "nJ") s.b = id;
    }
    doc.nodes = doc.nodes.filter((n) => n.id !== "nJ");
    putOnLine(doc, t, id);
    expect(doc.segments.filter((s) => s.a === id || s.b === id)).toMatchObject([{ len: "0 mm" }]);
    expect(busOfSplice(doc, id)!.points).toHaveLength(1);
  });

  describe("with its handle dragged", () => {
    let store: Store;
    let app: AppContext;
    let said: string[];
    beforeEach(() => {
      store = new Store();
      store.load(plain());
      said = [];
      const say = (text: string): void => void said.push(text);
      app = {
        ...{ store, t, refreshProps: () => {}, renderer: { entityBBox: () => null, net: null } },
        get doc() {
          return store.doc;
        },
        toast: { show: say, error: say },
      } as unknown as AppContext;
    });

    it("gets one more connector, keeps the others, and is one undo step", () => {
      const before = JSON.stringify(store.doc);
      const id = splice(store.doc).id;
      joinSplice(app, id, { type: "node", id: "nFAN2" });
      const nodes = (): string[] => busOfSplice(store.doc, id)!.points[0]!.nodes.map((n) => n.connector);
      expect(nodes()).toEqual(["FAN1", "FAN2"]);
      // the other free pin of a connector that is on it already
      joinSplice(app, id, { type: "node", id: "nFAN1" });
      expect(nodes()).toEqual(["FAN1", "FAN2", "FAN1"]);
      joinSplice(app, id, { type: "node", id: "nPUMP" });
      expect(said.at(-1)).toBe(t("toast.canJoin.on", { name: "PUMP" }));
      store.undo();
      store.undo();
      expect(JSON.stringify(store.doc)).toBe(before);
    });
  });
});

it("offers one entry for the wires of a branch, beside that of its CAN bus", () => {
  const store = new Store();
  store.load(harness());
  const app = { store, t, doc: store.doc, renderer: { net: null } } as unknown as AppContext;
  expect(spliceItems(app, "s", { x: 500, y: 0 }).map(names)).toEqual([t("menu.wireSplice")]);
});
