import { afterEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { Store } from "@/core/store";
import { validateDoc } from "@/core/validate";
import { renderTopbar } from "@/ui/topbar";
import { FakeElement, fakeDocument } from "./fakedom";
import { star } from "./nethelpers";

vi.mock("@/core/validate", () => ({ validateDoc: vi.fn(() => []) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("leaves the problem count alone when only what is looked at or picked changes", () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", { addEventListener: () => {}, setTimeout, clearTimeout });
  const store = new Store();
  const app = {
    store,
    t: (key: string) => key,
    file: { supported: false, onChange: () => () => {} },
    team: { available: false, updates: 0, onChange: () => () => {} },
  } as unknown as AppContext;
  renderTopbar(app, new FakeElement("div") as unknown as HTMLElement);
  const checks = (act: () => void): number => {
    vi.mocked(validateDoc).mockClear();
    act();
    vi.advanceTimersByTime(1000);
    return vi.mocked(validateDoc).mock.calls.length;
  };
  const doc = star({ A: [{ cav: "1" }] });

  expect(checks(() => store.load(doc))).toBeGreaterThan(0);
  expect(checks(() => store.setView({ ...store.view, x: 5 }))).toBe(0);
  expect(checks(() => store.select({ type: "node", id: "nA" }))).toBe(0);
  expect(checks(() => store.setTool("branch"))).toBe(0);
  expect(checks(() => store.edit((d) => void (d.meta.title = "x")))).toBe(1);
  expect(checks(() => store.undo())).toBe(1);
  expect(checks(() => store.redo())).toBe(1);
});
