import { describe, expect, it, vi } from "vitest";
import type { AppContext, ConfirmOptions } from "@/app/context";
import { findNode, segmentsOf } from "@/core/doc";
import { connectNet } from "@/core/netconnect";
import { junctionSite } from "@/core/spliceplace";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { connectViaSplice } from "@/core/rewire";
import { t } from "@/i18n";
import { en } from "@/i18n/en";
import { it as italian } from "@/i18n/it";
import { connectNetFlow } from "@/ui/nets";
import { spliceSection } from "@/ui/splicepreview";
import { askWireDetails } from "@/ui/wireto";
import { star } from "./nethelpers";

const pin = { cav: "1", net: "N" };
const net = (join = "splice") => ({ nets: [{ name: "N", color: "red", join }] });

/** Three pins on two connectors, with one branch between them and no junction. */
function oneBranch(len: string): HarnessDoc {
  const doc = star({ A: [pin, { cav: "2", net: "N" }], B: [pin] }, net());
  doc.nodes = doc.nodes.filter((n) => n.id !== "J");
  doc.segments = [{ id: "s", a: "nA", b: "nB", len, refs: "" }];
  return doc;
}

function open(doc: HarnessDoc, confirm: (options: ConfirmOptions) => boolean) {
  const store = new Store();
  store.doc = doc;
  // what an edit works out by itself is settled first, so that undo is compared with it
  store.edit(() => undefined);
  const asked = vi.fn((options: ConfirmOptions) => Promise.resolve(confirm(options)));
  const app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    dialogs: { confirm: asked },
    toast: { show: vi.fn(), error: vi.fn() },
    schematic: { fitView: vi.fn() },
    focusNet: vi.fn(),
  } as unknown as AppContext;
  const changed = vi.fn();
  store.on("doc", changed);
  return { store, app, asked, changed, before: JSON.stringify(store.doc), position: store.historyPosition };
}

const rowsAsked = async (doc: HarnessDoc): Promise<string[][]> => {
  const { app, asked } = open(doc, () => false);
  await connectNetFlow(app, "N");
  return asked.mock.calls[0]![0].section!.rows.slice(1);
};
const estimate = (len: string): string => t("splicePreview.estimate", { len });
const unknown = t("splicePreview.unknown");

describe("the question before a net gets a new splice", () => {
  it("names the junction it goes on, and splits nothing", async () => {
    const { app, asked } = open(star({ A: [pin], B: [pin], C: [pin] }, net()), () => false);
    await connectNetFlow(app, "N");
    expect(asked.mock.calls[0]![0].section).toEqual({
      body: t("splicePreview.junction", { name: "S1", list: "A, B, C" }),
      rows: [
        [t("splicePreview.branchHead"), t("splicePreview.length")],
        [t("splicePreview.stub", { name: "S1" }), t("splicePreview.stubLength", { len: "0 mm" })],
      ],
    });
  });

  it("names the connector it goes on when the bundle runs on through one", async () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net());
    doc.nodes = doc.nodes.filter((n) => n.id !== "J");
    doc.segments = [
      { id: "1", a: "nA", b: "nB", len: "100 mm", refs: "" },
      { id: "2", a: "nB", b: "nC", len: "100 mm", refs: "" },
    ];
    const { app, asked } = open(doc, () => false);
    await connectNetFlow(app, "N");
    expect(asked.mock.calls[0]![0].section!.body).toBe(t("splicePreview.named", { name: "S1", list: "B" }));
  });

  it("has a sentence for a junction with nothing named round it", () => {
    const doc = star({ A: [pin], B: [pin] }, net());
    for (const n of doc.nodes) n.name = "";
    const site = junctionSite(doc, findNode(doc, "J")!);
    expect(spliceSection(t, [{ name: "S1", ...site }]).body).toBe(
      t("splicePreview.junctionAlone", { name: "S1" }),
    );
  });

  it("has a sentence for pin tables with no connector on the sheet", async () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net());
    doc.nodes = [];
    doc.segments = [];
    for (const table of doc.tables) delete table.node;
    const { app, asked } = open(doc, () => false);
    await connectNetFlow(app, "N");
    expect(asked.mock.calls[0]![0].section!.body).toBe(t("splicePreview.nowhereAlone", { name: "S1" }));
  });

  it("follows a branch past junctions with no name to what it leads to", () => {
    const doc = star({ A: [pin], B: [pin], C: [pin], D: [{ cav: "1" }] }, net());
    doc.nodes.push({ id: "K", x: 900, y: 0, kind: "junction", name: "", style: "plug", refs: "" });
    doc.segments.find((s) => s.id === "sD")!.b = "K";
    doc.segments.push({ id: "k", a: "J", b: "K", len: "", refs: "" });
    expect(connectNet(doc, "N").splices[0]!.ends).toEqual(["A", "B", "C", "D"]);
  });

  it("shows a branch of 1000 mm and its two halves, apart from the line of the splice", async () => {
    expect(await rowsAsked(oneBranch("1000 mm"))).toEqual([
      [t("splicePreview.now", { a: "A", b: "B" }), "1000 mm"],
      [t("splicePreview.piece", { a: "A", b: "S1" }), estimate("500 mm")],
      [t("splicePreview.piece", { a: "S1", b: "B" }), estimate("500 mm")],
      [t("splicePreview.stub", { name: "S1" }), t("splicePreview.stubLength", { len: "0 mm" })],
    ]);
  });

  it.each([
    ["1,5 m", "1,5 m", estimate("0,75 m")],
    ["7 ft", "7 ft", estimate("3.5 ft")],
    ["25", "25 mm", estimate("12.5 mm")],
    ["", unknown, unknown],
    ["to be defined", "to be defined", unknown],
  ])("shows a branch written “%s”", async (len, now, piece) => {
    expect((await rowsAsked(oneBranch(len))).slice(0, 3).map((row) => row[1])).toEqual([now, piece, piece]);
  });

  it("says so when there is no branch to put it in", async () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net());
    doc.segments = [];
    const { app, asked } = open(doc, () => false);
    await connectNetFlow(app, "N");
    expect(asked.mock.calls[0]![0].section).toMatchObject({
      body: t("splicePreview.nowhere", { name: "S1", list: "A" }),
      rows: [expect.anything()],
    });
  });

  it("changes nothing when cancelled", async () => {
    const p = open(oneBranch("1000 mm"), () => false);
    await connectNetFlow(p.app, "N");
    expect(p.asked).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(p.store.doc)).toBe(p.before);
    expect(p.store.historyPosition).toBe(p.position);
    // autosave follows this event
    expect(p.changed).not.toHaveBeenCalled();
  });

  it("does what it showed when accepted, and one undo takes it back", async () => {
    const p = open(oneBranch("1000 mm"), () => true);
    await connectNetFlow(p.app, "N");
    const { doc } = p.store;
    const splice = doc.nodes.find((n) => n.style === "splice")!;
    const stub = segmentsOf(doc, splice.id)[0]!;
    const name = (id: string): string => doc.nodes.find((n) => n.id === id)!.name || splice.name;
    const pieces = doc.segments.filter((s) => s !== stub);
    expect(p.asked.mock.calls[0]![0].section!.rows.slice(2)).toEqual([
      ...pieces.map((s) => [t("splicePreview.piece", { a: name(s.a), b: name(s.b) }), estimate(s.len)]),
      [t("splicePreview.stub", { name: splice.name }), t("splicePreview.stubLength", { len: stub.len })],
    ]);
    p.store.undo();
    expect(JSON.stringify(p.store.doc)).toBe(p.before);
    expect(p.store.canUndo).toBe(false);
  });

  it.each([
    ["1000 mm", t("toast.netSplit", { list: "1000 mm" })],
    ["to be defined", t("toast.branchSplit", { len: "to be defined" })],
    ["", ""],
  ])("says afterwards what to do about the lengths of a branch written “%s”", async (len, note) => {
    const p = open(oneBranch(len), () => true);
    await connectNetFlow(p.app, "N");
    const said = [t("toast.netWired", { net: "N", n: 3 }), t("toast.netSplice", { list: "S1" }), note];
    expect(vi.mocked(p.app.toast.show).mock.calls[0]![0]).toBe(said.filter(Boolean).join(" "));
  });

  it("asks again when the drawing changed while it was open", async () => {
    const p = open(oneBranch("1000 mm"), () => {
      if (p.asked.mock.calls.length === 1) p.store.edit((doc) => void (doc.segments[0]!.len = "600 mm"));
      return true;
    });
    await connectNetFlow(p.app, "N");
    expect(p.asked).toHaveBeenCalledTimes(2);
    expect(p.asked.mock.calls[1]![0].section!.rows[2]![1]).toBe(estimate("300 mm"));
    expect(p.store.doc.segments.map((s) => s.len)).toEqual(["300 mm", "300 mm", "0 mm"]);
  });

  it("is not asked when no splice is placed", async () => {
    for (const doc of [
      star({ A: [pin], B: [pin] }, net()),
      star({ A: [pin], B: [pin], C: [pin] }, net("daisy")),
      star({ A: [pin], B: [pin], C: [pin] }, net("separate")),
    ]) {
      const p = open(doc, () => false);
      await connectNetFlow(p.app, "N");
      expect(p.asked).not.toHaveBeenCalled();
      expect(p.store.canUndo).toBe(true);
    }
  });
});

describe("the question before a net is wired afresh", () => {
  it("is the only one, with the splice in it when there is a new one", async () => {
    const doc = star({ A: [pin], B: [pin], C: [pin] }, net("daisy"));
    connectNet(doc, "N");
    doc.nets![0]!.join = "splice";
    const p = open(doc, () => true);
    await connectNetFlow(p.app, "N", true);
    expect(p.asked).toHaveBeenCalledTimes(1);
    expect(p.asked.mock.calls[0]![0]).toMatchObject({
      title: t("dialog.rewireNet.title", { net: "N" }),
      section: { body: t("splicePreview.junction", { name: "S1", list: "A, B, C" }) },
    });

    // the splice there is now is used again, so there is no place to show
    await connectNetFlow(p.app, "N", true);
    expect(p.asked).toHaveBeenCalledTimes(2);
    expect(p.asked.mock.calls[1]![0].section).toBeUndefined();
  });
});

describe("the question about two cavities that differ", () => {
  it("shows where the splice would go only when it offers one", async () => {
    const choose = vi.fn<(options: object) => Promise<null>>().mockResolvedValue(null);
    const app = { t, dialogs: { choose } } as unknown as AppContext;
    const conflict = { start: "A.1", target: "B.1", differences: [] };
    const splice = { name: "S1", at: "junction" as const, ends: ["A", "B"], stub: "0 mm" };
    await askWireDetails(app, conflict, splice);
    await askWireDetails(app, conflict);
    expect(choose.mock.calls[0]![0]).toMatchObject({
      section: {
        body: `${t("dialog.wireDetails.spliceIf")}\n${t("splicePreview.junction", { name: "S1", list: "A, B" })}`,
      },
      choices: [{ value: "start" }, { value: "target" }, { value: "splice" }],
    });
    expect(choose.mock.calls[1]![0]).not.toHaveProperty("section");
  });
});

describe("a wire joined at a splice from a pin table with no connector on the sheet", () => {
  it("does not say that the other connector is not there either", () => {
    const doc = star({ A: [{ cav: "1" }], B: [{ cav: "1" }] });
    doc.nodes = doc.nodes.filter((n) => n.id !== "nA");
    doc.segments = doc.segments.filter((s) => s.a !== "nA");
    delete doc.tables.find((x) => x.title === "A")!.node;
    const { splice } = connectViaSplice(doc, { kind: "new", from: "A.1" }, "B.1");
    expect(splice).toEqual({ name: "S1", at: "nowhere", ends: [] });
    expect(spliceSection(t, [splice!]).body).toBe(t("splicePreview.nowhereAlone", { name: "S1" }));
    expect(en["splicePreview.nowhereAlone"]).toContain("not all the connectors it joins are there");
    expect(italian["splicePreview.nowhereAlone"]).toContain("non tutti i connettori che unisce ci sono");
  });
});
