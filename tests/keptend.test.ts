import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { connectViaSplice, moveWireEnd } from "@/core/rewire";
import { buildSchematic, portOffset } from "@/core/schematic";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import type { SchematicRenderer } from "@/render/schematic";
import { attachSchematicInteraction, type SchematicInteractionOptions } from "@/ui/schematic";
import { askWireDetails } from "@/ui/wireto";
import { goes, star, type PinRow } from "./nethelpers";

/** SB.1 goes to ECU.12, which only SB says; `ecu` is what the pin has written at its own end. */
const harness = (...ecu: PinRow[]): HarnessDoc =>
  star({
    ECU: [...ecu, { cav: "13" }],
    SA: [ecu.some((row) => row.to === "SA") ? { cav: "1", to: "ECU", pin: "12" } : { cav: "1" }],
    SB: [{ cav: "1", to: "ECU", pin: "12", color: "Red" }, { cav: "2" }],
    SC: [{ cav: "1" }],
  });
const TO_SA: PinRow = { cav: "12", to: "SA", pin: "1" };
const REFUSED = { ok: false, reason: "occupied", at: "ECU.12", other: "SA.1" };

afterEach(() => vi.unstubAllGlobals());

/** Drags one end of a wire in the schematic onto a pin of a box, and returns what is said about it. */
function dropEnd(
  store: Store,
  [kept, end]: [string, string],
  [box, pin]: [string, number],
  askDetails?: SchematicInteractionOptions["askDetails"],
): ReturnType<typeof vi.fn> {
  const model = buildSchematic(store.doc);
  const wire = model.wires.find(
    (w) => [w.fromLabel, w.toLabel].includes(end) && [w.fromLabel, w.toLabel].includes(kept),
  )!;
  const moving = wire.fromLabel === end ? 0 : 1;
  class FakeElement {
    closest = (selector: string): unknown =>
      selector.includes('"end"')
        ? { getAttribute: (name: string) => (name === "data-wire" ? wire.id : String(moving)) }
        : null;
  }
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("window", { addEventListener: () => undefined });
  vi.stubGlobal("document", { addEventListener: () => undefined });
  const handlers: Record<string, (ev: object) => void> = {};
  const notify = vi.fn();
  attachSchematicInteraction({
    store,
    schematic: {
      model: () => model,
      screenToWorld: (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX, y: ev.clientY }),
      requestRedraw: () => undefined,
    } as unknown as SchematicRenderer,
    svg: {
      addEventListener: (type: string, handler: (ev: object) => void) => (handlers[type] = handler),
      setPointerCapture: () => undefined,
      hasPointerCapture: () => false,
    } as unknown as SVGSVGElement,
    onFocusChange: () => undefined,
    notify,
    ...(askDetails ? { askDetails } : {}),
  });
  const spot = model.byName.get(box)!;
  const pointer = (clientX: number, clientY: number): object => ({
    pointerId: 1,
    button: 0,
    target: new FakeElement(),
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    clientX,
    clientY,
  });
  const free = pointer(spot.x + spot.w / 2, spot.y + portOffset(spot, pin));
  handlers["pointerdown"]!(pointer(-500, -500));
  handlers["pointermove"]!(free);
  handlers["pointerup"]!(free);
  return notify;
}

describe("moving a wire that only the end it leaves has written", () => {
  it.each([
    ["the other wire and a dash", [TO_SA, { cav: "12", to: "-" }]],
    ["the other wire alone", [TO_SA]],
  ])("is refused when the pin that stays has %s", (_name, rows) => {
    const doc = harness(...rows);
    const before = JSON.stringify(doc);
    expect(moveWireEnd(doc, ["ECU.12", "SB.1"], 1, "SB.2")).toEqual(REFUSED);
    expect(moveWireEnd(doc, ["SB.1", "ECU.12"], 0, "SC.1")).toEqual(REFUSED);
    const op = { kind: "move", ends: ["ECU.12", "SB.1"], moving: 1 } as const;
    expect(connectViaSplice(doc, op, "SC.1")).toEqual(REFUSED);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it.each([
    ["an empty row beside the other wire", [TO_SA, { cav: "12" }], ["SA.1", "SB.2", ""]],
    ["nothing written", [{ cav: "12" }], ["SB.2", ""]],
    ["only a dash", [{ cav: "12", to: "-" }], ["SB.2", ""]],
  ])("goes ahead when the pin that stays has %s", (_name, rows, expected) => {
    const doc = harness(...rows);
    expect(moveWireEnd(doc, ["ECU.12", "SB.1"], 1, "SB.2")).toEqual({ ok: true });
    expect(goes(doc, "ECU")).toEqual(expected);
    expect(goes(doc, "SB")).toEqual(["", "ECU.12"]);
  });

  it("can be joined through a splice when the pin that stays has room", () => {
    const doc = harness(TO_SA, { cav: "12" });
    const op = { kind: "move", ends: ["ECU.12", "SB.1"], moving: 1 } as const;
    expect(connectViaSplice(doc, op, "SC.1")).toMatchObject({ ok: true, splice: { name: "S1" } });
    expect(goes(doc, "ECU")).toEqual(["SA.1", "S1", ""]);
    expect([goes(doc, "SB"), goes(doc, "SC")]).toEqual([["", ""], ["S1"]]);
  });

  it("moves the end a wire has at a splice, and the one it has at a pin", () => {
    const doc = harness({ cav: "12", to: "S1" });
    expect(moveWireEnd(doc, ["ECU.12", "S1"], 1, "SC.1")).toEqual({ ok: true });
    expect([goes(doc, "ECU")[0], goes(doc, "SC")[0]]).toEqual(["SC.1", "ECU.12"]);
    const other = harness({ cav: "12", to: "S1" });
    expect(moveWireEnd(other, ["ECU.12", "S1"], 0, "SC.1")).toEqual({ ok: true });
    expect([goes(other, "ECU")[0], goes(other, "SC")[0]]).toEqual(["", "S1"]);
  });

  it("says which pin is taken when dropped in the schematic, and leaves nothing to undo", () => {
    const store = new Store();
    store.doc = harness(TO_SA, { cav: "12", to: "-" });
    store.edit(() => undefined);
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;

    const notify = dropEnd(store, ["ECU.12", "SB.1"], ["SB", 1]);

    expect(notify.mock.calls).toEqual([
      [t("toast.rewire.occupied", { to: "ECU.12", other: "SA.1" }), "error"],
    ]);
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.historyPosition).toBe(position);
  });
});

describe("a wire dropped where the details differ", () => {
  const setUp = (): Store => {
    const doc = star({
      A: [{ cav: "1", to: "B", pin: "1", color: "Red" }],
      B: [{ cav: "1", to: "A", pin: "1", color: "Red" }],
      C: [{ cav: "1", color: "Blue" }],
    });
    doc.nodes = doc.nodes.filter((n) => n.id !== "J");
    doc.segments = [
      { id: "1", a: "nA", b: "nC", len: "500 mm", refs: "" },
      { id: "2", a: "nB", b: "nC", len: "200 mm", refs: "" },
    ];
    const store = new Store();
    store.doc = doc;
    store.edit(() => undefined);
    return store;
  };
  const settled = (): Promise<void> => new Promise((done) => setTimeout(done));

  it.each(["splice", null] as const)("is told where the splice would go, and answered %s", async (answer) => {
    const store = setUp();
    const before = JSON.stringify(store.doc);
    const position = store.historyPosition;
    const ask = vi.fn(() => Promise.resolve(answer));
    dropEnd(store, ["A.1", "B.1"], ["C", 0], ask);
    expect(JSON.stringify(store.doc)).toBe(before);
    await settled();

    const splice = {
      name: "S1",
      at: "branch",
      ends: ["A", "C"],
      split: { len: "500 mm", pieces: ["250 mm", "250 mm"] },
      stub: "0 mm",
    };
    expect(ask.mock.calls).toEqual([[expect.anything(), splice]]);
    expect(goes(store.doc, "A")).toEqual([answer ? "S1" : "B.1"]);
    if (answer) store.undo();
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.historyPosition).toBe(position);
  });

  it.each(["splice", null] as const)(
    "does nothing to a drawing changed meanwhile, answered %s",
    async (answer) => {
      const store = setUp();
      const error = vi.fn();
      const choose = (): Promise<typeof answer> => {
        store.edit((doc) => void (doc.segments[0]!.len = "900 mm"));
        return Promise.resolve(answer);
      };
      const app = {
        t,
        get doc() {
          return store.doc;
        },
        dialogs: { choose },
        toast: { error },
      } as unknown as AppContext;
      dropEnd(store, ["A.1", "B.1"], ["C", 0], (conflict, splice) => askWireDetails(app, conflict, splice));
      await settled();
      expect(goes(store.doc, "A")).toEqual(["B.1"]);
      // cancelled, there is nothing to say
      expect(error.mock.calls).toEqual(answer ? [[t("toast.drawingChanged")]] : []);
    },
  );
});
