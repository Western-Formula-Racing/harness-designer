import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { t as words } from "@/i18n";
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

const view = (made = doc()): FakeElement => {
  const host = new FakeElement("div");
  const app = { t, doc: made, renderer: {}, store: { on: () => {} } } as unknown as AppContext;
  attachTableView(app, host as unknown as HTMLElement).requestRedraw();
  return host;
};

it("says in words which connector has tracking disabled, and only while it has", () => {
  const notes = (made = doc()): string[] =>
    view(made)
      .all()
      .filter((n) => n.classList.contains("tv__off"))
      .map((n) => n.textContent);
  expect(notes()).toHaveLength(1);
  expect(notes()[0]).toContain(words("props.table.autoLinkOff"));
  expect(notes()[0]).toContain(words("menu.autoLinkOn"));
  const tracked = doc();
  delete tracked.tables[0]!.autoLink;
  expect(notes(tracked)).toEqual([]);
});

it("keeps the warning on a row that is also in error", () => {
  const row = view()
    .all()
    .find((n) => n.tag === "tr" && n.classList.contains("is-error"));
  expect(row?.classList.contains("is-needed")).toBe(true);
});
