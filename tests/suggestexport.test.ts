import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { Renderer } from "@/render/renderer";
import { tableWidth } from "@/render/tables";
import { FakeElement, fakeDocument } from "./fakedom";
import { star } from "./nethelpers";

beforeEach(() => {
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => vi.unstubAllGlobals());

const markup = (node: FakeElement): string =>
  `<${node.tag} ${JSON.stringify(node.attrs)}>${node.children.length ? node.children.map(markup).join("") : node.textContent}</>`;

/** A renderer over a sheet that is never shown, and a drawing whose suggestion is wider than its columns. */
const sheet = () => {
  const store = new Store();
  store.load(
    star({
      A: [{ cav: "1", net: "X" }],
      A_CONNECTOR_WITH_A_VERY_LONG_NAME: [{ cav: "1", net: "X" }],
    }),
  );
  const world = new FakeElement("g");
  Object.defineProperty(world, "innerHTML", { get: () => world.children.map(markup).join("") });
  const svg = Object.assign(new FakeElement("svg"), {
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 800, height: 600 }),
  });
  const renderer = new Renderer({
    store,
    t: (key) => key,
    svg: svg as unknown as SVGSVGElement,
    world: world as unknown as SVGGElement,
  });
  const width = (doc: HarnessDoc = store.doc): number => tableWidth(doc.tables[0]!);
  return { renderer, width };
};

describe("an export with suggestions on the sheet", () => {
  it("is the same whether or not the sheet was drawn before, and leaves no room for them", () => {
    const fresh = sheet();
    const plain = fresh.width();
    const first = fresh.renderer.renderToString();

    const shown = sheet();
    shown.renderer.redrawNow();
    const wide = shown.width();
    expect(wide).toBeGreaterThan(plain);
    expect(shown.renderer.renderToString()).toBe(first);
    // and the screen has its room back
    expect(shown.width()).toBe(wide);
  });
});
