/** Messages at the bottom of the page: how one goes away before its time. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createToasts } from "@/ui/toast";
import { FakeElement, fakeDocument } from "./fakedom";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", fakeDocument);
  vi.stubGlobal("window", { setTimeout, clearTimeout });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = () => {
  const host = new FakeElement("div");
  const said = (): string[] => host.children.map((el) => el.textContent);
  return { said, toast: createToasts(host as unknown as HTMLElement) };
};

it("takes a message away as soon as what it is about is gone, and only that one", () => {
  const { said, toast } = open();
  const drawing = new AbortController();
  toast.show("12 lengths moved", { duration: 15000, signal: drawing.signal });
  toast.show("Saved", { duration: 20000 });
  drawing.abort();
  expect(said()).toEqual(["Saved"]);
  vi.advanceTimersByTime(15000);
  expect(said()).toEqual(["Saved"]);
  vi.advanceTimersByTime(5000);
  expect(said()).toEqual([]);
});

it("still takes it away when its time is up, and does not show one that comes too late", () => {
  const { said, toast } = open();
  const drawing = new AbortController();
  toast.show("12 lengths moved", { duration: 15000, signal: drawing.signal });
  vi.advanceTimersByTime(15000);
  expect(said()).toEqual([]);
  drawing.abort();
  toast.show("12 lengths moved", { signal: drawing.signal });
  expect(said()).toEqual([]);
});
