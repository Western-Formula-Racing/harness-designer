import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import { Store } from "@/core/store";
import type { Table } from "@/core/types";
import { setLocale, t } from "@/i18n";
import { drawFace } from "@/render/connectorface";
import { Renderer } from "@/render/renderer";
import { textWidth } from "@/render/svg";
import { attachTableView } from "@/ui/tableview";
import { FakeElement, fakeDocument } from "./fakedom";
import { star } from "./nethelpers";

vi.mock("@/ui/viewmode", async (original) => ({
  ...(await original<typeof import("@/ui/viewmode")>()),
  showsTables: () => true,
}));

beforeEach(() => {
  vi.stubGlobal("document", { ...fakeDocument, documentElement: {} });
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => (draw(), 0));
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  setLocale("it");
  vi.unstubAllGlobals();
});

const LABEL = { it: "Lato fili", en: "Wire side" };
const BIG = connectorTypes().reduce((a, b) => (b.labels.length > a.labels.length ? b : a)).id;

const drawing = (connector: Table["connector"]) => {
  const doc = star({ A: [{ cav: "1" }] });
  doc.tables[0]!.connector = connector;
  return doc;
};

/** The label by itself: the part number after it is another span. */
const labels = (root: FakeElement): FakeElement[] =>
  root.all().filter((n) => n.tag === "tspan" && n.textContent === t("connector.wireSide"));

describe.each(["it", "en"] as const)("the side a connector is seen from, in %s", (locale) => {
  beforeEach(() => setLocale(locale));

  it.each([
    { type: "dtm-2s", open: true },
    { type: "dtm-2s", only: true },
    { type: BIG, open: true },
    { type: BIG, only: true },
  ])("is on the sheet and in what is exported from it: %o", (connector) => {
    const store = new Store();
    store.load(drawing(connector));
    const world = new FakeElement("g");
    Object.defineProperty(world, "innerHTML", {
      get: () =>
        labels(world)
          .map((n) => n.textContent)
          .join(),
    });
    const svg = Object.assign(new FakeElement("svg"), {
      getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600 }),
    });
    const renderer = new Renderer({
      store,
      t,
      svg: svg as unknown as SVGSVGElement,
      world: world as unknown as SVGGElement,
    });
    renderer.redrawNow();
    expect(labels(world).map((n) => n.textContent)).toEqual([LABEL[locale]]);
    expect(renderer.renderToString()).toContain(LABEL[locale]);
  });

  it("is in the table view", () => {
    const host = new FakeElement("div");
    const doc = drawing({ type: "dtm-2s" });
    const app = { t, doc, renderer: {}, store: { on: () => {} } } as unknown as AppContext;
    attachTableView(app, host as unknown as HTMLElement).requestRedraw();
    expect(labels(host).map((n) => n.textContent)).toEqual([LABEL[locale]]);
  });

  it("is made smaller, and not cut, in a table narrower than it", () => {
    const g = new FakeElement("g");
    const width = 40;
    drawFace(drawing({ type: "dtm-2s", open: true }).tables[0]!, width, 0, t, g as unknown as Element);
    const [label] = labels(g);
    expect(textWidth(LABEL[locale], Number(label!.attrs["font-size"]), true)).toBeLessThanOrEqual(width);
  });
});

it("has a label under the picture, clear of every pin", () => {
  const g = new FakeElement("g");
  drawFace(drawing({ type: "dtm-2s", open: true }).tables[0]!, 200, 0, t, g as unknown as Element);
  const pins = g.all().filter((n) => n.attrs["data-pin"]);
  expect(pins.map((n) => n.attrs["data-pin"])).toEqual(connectorType("dtm-2s")!.labels);
  const lowest = Math.max(
    ...pins.flatMap((p) => p.all().map((n) => Number(n.attrs["cy"] ?? 0) + Number(n.attrs["r"] ?? 0))),
  );
  const caption = g.all().find((n) => n.children.some((c) => c.tag === "tspan"))!;
  expect(Number(caption.attrs["y"]) - 9).toBeGreaterThan(lowest);
});
