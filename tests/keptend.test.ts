import { afterEach, describe, expect, it, vi } from "vitest";
import { connectViaSplice, moveWireEnd } from "@/core/rewire";
import { buildSchematic, portOffset } from "@/core/schematic";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import type { SchematicRenderer } from "@/render/schematic";
import { attachSchematicInteraction } from "@/ui/schematic";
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
    expect(connectViaSplice(doc, op, "SC.1")).toMatchObject({ ok: true, splice: "S1" });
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

    const model = buildSchematic(store.doc);
    const wire = model.wires.find((w) => [w.fromLabel, w.toLabel].sort().join() === "ECU.12,SB.1")!;
    const moving = wire.fromLabel === "SB.1" ? 0 : 1;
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
    });
    const spot = model.byName.get("SB")!;
    const pointer = (clientX: number, clientY: number): object => ({
      pointerId: 1,
      button: 0,
      target: new FakeElement(),
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
      clientX,
      clientY,
    });
    const free = pointer(spot.x + spot.w / 2, spot.y + portOffset(spot, 1));
    handlers["pointerdown"]!(pointer(-500, -500));
    handlers["pointermove"]!(free);
    handlers["pointerup"]!(free);

    expect(notify.mock.calls).toEqual([
      [t("toast.rewire.occupied", { to: "ECU.12", other: "SA.1" }), "error"],
    ]);
    expect(JSON.stringify(store.doc)).toBe(before);
    expect(store.historyPosition).toBe(position);
  });
});
