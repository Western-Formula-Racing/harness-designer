import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { drawTable } from "@/render/tables";
import { attachTableView } from "@/ui/tableview";
import { FakeElement, fakeDocument } from "./fakedom";
import { star } from "./nethelpers";

vi.mock("@/ui/viewmode", async (original) => ({
  ...(await original<typeof import("@/ui/viewmode")>()),
  showsTables: () => true,
}));
vi.mock("@/render/tableDiagnostics", () => ({
  tableDiagnostics: () => ({
    wireErrors: new Map([["tA", new Set([0])]]),
    offers: new Map(),
    marksFor: () => ({ needs: new Map([[0, { net: "GND", by: "M1" }]]) }),
  }),
}));

const t = (key: string): string => key;

beforeEach(() => {
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", { addEventListener: () => {} });
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => (draw(), 0));
});
afterEach(() => vi.unstubAllGlobals());

const doc = () => {
  const made = star({ A: [{ cav: "1" }], B: [{ cav: "1" }] });
  made.tables[0]!.autoLink = false;
  return made;
};

it("puts the tracking hint of the sheet where the pointer can reach it", () => {
  const made = doc();
  const sheet = new FakeElement("svg");
  drawTable(made.tables[0]!, made.meta, t, sheet as unknown as Element);
  const nodes = sheet.all();
  const hint = nodes.findIndex((n) => n.attrs["data-tip"] === "props.table.autoLinkOff");
  const title = nodes.findIndex((n) => n.attrs["data-row"] === "-2");
  // the title's hit area covers the whole width, so only what comes after it is pointed at
  expect(hint).toBeGreaterThan(title);
  expect(nodes[hint]!.attrs).toMatchObject({ "data-ent": "table", "data-row": "-2" });
});

const view = (): FakeElement => {
  const host = new FakeElement("div");
  const app = { t, doc: doc(), renderer: {}, store: { on: () => {} } } as unknown as AppContext;
  attachTableView(app, host as unknown as HTMLElement).requestRedraw();
  return host;
};

it("marks a connector with tracking disabled in the table view", () => {
  const hints = view()
    .all()
    .filter((n) => n.dataset["tip"] === "props.table.autoLinkOff");
  expect(hints.map((n) => n.textContent)).toEqual(["⊘"]);
});

it("keeps the warning on a row that is also in error", () => {
  const row = view()
    .all()
    .find((n) => n.tag === "tr" && n.classList.contains("is-error"));
  expect(row?.classList.contains("is-needed")).toBe(true);
});
