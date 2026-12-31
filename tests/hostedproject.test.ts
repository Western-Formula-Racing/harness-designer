/** An open project between the server and the screen, without either. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toState } from "@/collab/state";
import type { Change, ServerMessage } from "@/collab/types";
import { emptyDoc } from "@/core/doc";
import { settle } from "@/core/settled";
import { Store } from "@/core/store";
import type { HostedApi } from "@/hosted/api";
import { SharedProject } from "@/hosted/project";
import { setLocale } from "@/i18n";
import { byClass, closePage, HostedElement, openPage, page } from "./hosteddom";

const ME = { id: "p1", name: "Ana" };
type Sent = { id: string; base: number; label: string; changes: Change[] };

let sent: Sent[];
let project: SharedProject;
let store: Store;
let frames: (() => void)[];

beforeEach(() => {
  setLocale("en");
  openPage();
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  sent = [];
  const doc = emptyDoc();
  settle(doc);
  project = new SharedProject({
    api: {} as HostedApi,
    session: "s",
    joined: {
      type: "joined",
      you: ME,
      project: { id: "x", name: "Car" },
      epoch: "e",
      seq: 0,
      state: [...toState(doc)],
      people: [],
    },
    link: { send: (edit) => void sent.push(edit), hurry: vi.fn(), stop: vi.fn() },
    go: vi.fn(),
    reload: vi.fn(),
  });
  store = new Store();
  project.open(store);
});
afterEach(() => {
  closePage();
  vi.unstubAllGlobals();
  setLocale("it");
});

const draw = (): void => {
  for (const run of frames.splice(0)) run();
};
const title = (text: string): boolean => store.edit((doc) => void (doc.meta.title = text));
const accept = (seq: number): Extract<ServerMessage, { type: "edit" }> => ({
  type: "edit",
  edit: { ...structuredClone(sent.at(-1)!), seq, by: ME, at: 0 },
});
const notices = (): string[] => byClass("notice__text").map((el) => el.textContent);

it("takes the same thing again after the server refused it, however often", () => {
  for (const text of ["a", "b", "c"]) {
    expect(title(text)).toBe(true);
    project.events.refused({ type: "refused", id: sent.at(-1)!.id, why: "invalid" });
    expect(store.doc.meta.title).toBe("");
    draw();
  }
  expect(title("d")).toBe(true);
  project.events.edit(accept(1));
  expect(store.doc.meta.title).toBe("d");
  expect(byClass("livebar__state")[0]?.textContent ?? "Saved").toContain("Saved");
});

it("does not take what was decided on before the refused edit was taken off the screen", () => {
  title("a");
  const letGo = store.hold();
  project.events.refused({ type: "refused", id: sent[0]!.id, why: "invalid" });
  draw();
  expect(title("b")).toBe(false);
  expect(notices()).toHaveLength(2);
  letGo();
});

/** Leaves a field of a panel, which writes what is in it as it is left. */
function leave(text: string, write: () => void): void {
  const field = Object.assign(new HostedElement("input"), { type: "text", value: text });
  page.document.fire("change", { target: field });
  write();
  vi.advanceTimersByTime(1);
}
const kept = (): string[] => byClass("notice__field").map((el) => el.value);

it("keeps what was typed in a panel when it is not taken", () => {
  const letGo = store.hold();
  project.events.edit({
    type: "edit",
    edit: {
      seq: 1,
      id: "theirs",
      by: { id: "p2", name: "Ben" },
      at: 0,
      label: "title",
      changes: [{ key: "meta/title", value: "theirs" }],
    },
  });
  draw();
  leave("mine", () => expect(title("mine")).toBe(false));
  expect([notices(), kept()]).toEqual([[expect.stringContaining("Ben changed")], ["mine"]]);
  // what is refused later has nothing to do with it
  expect(title("mine again")).toBe(false);
  expect(kept()).toEqual(["mine"]);
  letGo();
});

it("keeps what was typed in a panel while editing is paused, and says why nothing can be saved", () => {
  project.events.down("unavailable");
  leave("mine", () => expect(title("mine")).toBe(false));
  expect([notices(), kept()]).toEqual([["Not applied. Editing is paused."], ["mine"]]);
  expect(project.bar.textContent).toContain("The server cannot save right now");
  project.events.down();
  expect(project.bar.textContent).toContain("Connection lost");
});
