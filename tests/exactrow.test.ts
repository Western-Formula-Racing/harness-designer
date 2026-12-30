import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { autoLinkRow } from "@/core/autolink";
import { connectNet } from "@/core/netconnect";
import { connectEnds, detailsConflict } from "@/core/rewire";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { pinsOf } from "@/core/wiretargets";
import { t } from "@/i18n";
import type { MenuItem } from "@/ui/menu";
import { openWirePinMenu } from "@/ui/wireto";
import { at, goes, star } from "./nethelpers";

const opened = vi.hoisted(() => ({ items: [] as MenuItem[] }));
vi.mock("@/ui/menu", async (original) => ({
  ...(await original<object>()),
  openMenu: (_x: number, _y: number, items: MenuItem[]) => {
    opened.items = items;
  },
}));

const DASH = { cav: "1", to: "-" };
const EMPTY = { cav: "1" };
const TO_C = { cav: "1", to: "C", pin: "1" };
const C = [{ cav: "1", to: "A", pin: "1" }];

describe("a wire made in a chosen row", () => {
  it("is written there, and not over the dash of the row before", () => {
    const doc = star({ A: [DASH, EMPTY], B: [{ cav: "1" }] });
    expect(connectEnds(doc, "A.1", "B.1", undefined, { tableId: "tA", row: 1 })).toEqual({ ok: true });
    expect([goes(doc, "A"), goes(doc, "B")]).toEqual([["-", "B.1"], ["A.1"]]);
  });

  it("takes a dash when that is the row that was chosen", () => {
    const doc = star({ A: [DASH, EMPTY], B: [{ cav: "1" }] });
    connectEnds(doc, "A.1", "B.1", undefined, { tableId: "tA", row: 0 });
    expect(goes(doc, "A")).toEqual(["B.1", ""]);
  });

  it("is refused where there is another wire, or no such row", () => {
    const doc = star({ A: [TO_C, EMPTY], B: [{ cav: "1" }], C });
    const before = JSON.stringify(doc);
    const to = (tableId: string, row: number) => connectEnds(doc, "A.1", "B.1", undefined, { tableId, row });
    expect(to("tA", 0)).toEqual({ ok: false, reason: "occupied", other: "C.1" });
    expect(to("tA", 5)).toEqual({ ok: false, reason: "no-end" });
    expect(to("tB", 0)).toEqual({ ok: false, reason: "no-end" });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("is refused when another row of the pin has that very wire", () => {
    const doc = star({ A: [TO_C, EMPTY], C });
    const row = { tableId: "tA", row: 1 };
    expect(connectEnds(doc, "A.1", "C.1", undefined, row)).toEqual({
      ok: false,
      reason: "occupied",
      other: "A.1",
    });
  });

  it("is compared by the details of that row", () => {
    const doc = star({
      A: [
        { cav: "1", to: "C", pin: "1", color: "Red" },
        { cav: "1", color: "Blue" },
      ],
      B: [{ cav: "1", color: "Green" }],
      C,
    });
    const op = { kind: "new", from: "A.1" } as const;
    expect(detailsConflict(doc, op, "B.1", { tableId: "tA", row: 1 })?.differences[0]?.start).toBe("Blue");
    expect(detailsConflict(doc, op, "B.1", { tableId: "tA", row: 0 })?.differences[0]?.start).toBe("Red");
  });

  it("is the row whose list the pin was picked from", async () => {
    const store = new Store();
    store.doc = star({ A: [DASH, EMPTY], B: [{ cav: "1" }] });
    const app = {
      t,
      store,
      get doc() {
        return store.doc;
      },
      toast: { show: vi.fn(), error: vi.fn() },
    } as unknown as AppContext;
    openWirePinMenu(app, { tableId: "tA", row: 1, at: { x: 0, y: 0 }, type: vi.fn() }, "B");
    const pin = opened.items.find((i) => "find" in i && i.find === "1");
    if (pin && "run" in pin) pin.run();
    await vi.waitFor(() => expect(goes(store.doc, "A")).toEqual(["-", "B.1"]));
  });
});

describe("the row a wire takes when none was chosen", () => {
  // C goes to A only when A has a wire to it: one written at one end alone takes the pin as well
  const both = (rows: { cav: string; to?: string }[]): HarnessDoc =>
    star({ A: rows, B: [{ cav: "1" }], C: rows.includes(TO_C) ? C : [EMPTY] });

  it.each([
    ["an empty row before a dash", [DASH, EMPTY], ["-", "B.1"]],
    ["the empty row next to a wire", [TO_C, DASH, EMPTY], ["C.1", "-", "B.1"]],
    ["a dash that is all the pin has", [DASH], ["B.1"]],
  ])("is %s, at either end", (_name, rows, expected) => {
    const near = both(rows);
    expect(connectEnds(near, "A.1", "B.1").ok).toBe(true);
    expect([goes(near, "A"), goes(near, "B")]).toEqual([expected, ["A.1"]]);
    const far = both(rows);
    expect(connectEnds(far, "B.1", "A.1").ok).toBe(true);
    expect([goes(far, "A"), goes(far, "B")]).toEqual([expected, ["A.1"]]);
  });

  it.each([
    ["before", [DASH, TO_C]],
    ["after", [TO_C, DASH]],
  ])("is not a dash %s a wire: the pin is taken, at either end", (_name, rows) => {
    const doc = both(rows);
    const before = JSON.stringify(doc);
    const taken = { ok: false, reason: "occupied", other: "C.1" };
    expect(connectEnds(doc, "A.1", "B.1")).toEqual(taken);
    expect(connectEnds(doc, "B.1", "A.1")).toEqual(taken);
    expect(pinsOf(doc, "A")).toEqual([{ cavity: "1", net: "", to: "C.1" }]);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("does not lose the dash to a destination typed at the other end", () => {
    const doc = star({ A: [TO_C, DASH], B: [{ cav: "1", to: "A", pin: "1" }], C });
    expect(autoLinkRow(doc, "tB", 0)).toMatchObject({ status: "conflict", conflictWith: "C.1" });
    expect(goes(doc, "A")).toEqual(["C.1", "-"]);
  });

  it("gets a row of its own beside the dash when a net is wired", () => {
    const doc = star({
      A: [
        { cav: "1", net: "X", to: "C", pin: "1" },
        { cav: "1", net: "X", to: "-" },
      ],
      B: [{ cav: "1", net: "X" }],
      C: [{ cav: "1", net: "X", to: "A", pin: "1" }],
    });
    doc.nets![0]!.join = "daisy";
    connectNet(doc, "X");
    expect(goes(doc, "A")).toContain("-");
    for (const name of ["A", "B", "C"]) {
      goes(doc, name).forEach((to, row) => {
        if (to === "" || to === "-") return;
        const back = `${name}.${at(doc, name, row, "Cavity")}`;
        expect(goes(doc, to.split(".")[0]!)).toContain(back);
      });
    }
    expect(goes(doc, "B")).not.toEqual([""]);
  });
});
