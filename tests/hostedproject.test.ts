/** An open project between the server and the screen, without either. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { toState } from "@/collab/state";
import type { Change, CloseReason, Json, Presence, ServerMessage } from "@/collab/types";
import { emptyDoc } from "@/core/doc";
import { settle } from "@/core/settled";
import { Store } from "@/core/store";
import { ApiProblem, type HostedApi } from "@/hosted/api";
import { createPointers } from "@/hosted/pointers";
import { followPointer } from "@/hosted/pointing";
import { SharedProject } from "@/hosted/project";
import { setLocale } from "@/i18n";
import { byClass, closePage, HostedElement, openPage, page, saying, settle as answers } from "./hosteddom";

vi.mock("@/hosted/pointers", () => ({ createPointers: vi.fn() }));
vi.mock("@/hosted/pointing", () => ({ followPointer: vi.fn() }));

const ME = { id: "p1", name: "Ana" };
type Sent = { id: string; base: number; label: string; changes: Change[] };

let sent: Sent[];
let project: SharedProject;
let store: Store;
let frames: (() => void)[];
/** where this window said its pointer is */
let where: Json[];
const link = {
  send: (edit: Sent) => void sent.push(edit),
  where: (place: Json) => void where.push(place),
  hurry: vi.fn(),
  stop: vi.fn(),
};

const joined = (people: Presence[] = []): Extract<ServerMessage, { type: "joined" }> => {
  const doc = emptyDoc();
  settle(doc);
  return {
    type: "joined",
    you: ME,
    project: { id: "x", name: "Car" },
    epoch: "e",
    seq: 0,
    state: [...toState(doc)],
    people,
  };
};
const openProject = (people: Presence[] = [], api: Partial<HostedApi> = {}): void => {
  project = new SharedProject({
    api: api as HostedApi,
    session: "s",
    joined: joined(people),
    link,
    go: vi.fn(),
    reload: vi.fn(),
  });
  store = new Store();
  project.open(store);
};

beforeEach(() => {
  openPage();
  setLocale("en");
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  sent = [];
  where = [];
  openProject();
});
afterEach(() => {
  // while there is still a page: the bars of the projects are drawn again
  setLocale("it");
  closePage();
  vi.unstubAllGlobals();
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

/* ---------------- the pointers of the others ---------------- */

const at = (x: number): Json => ({ sheet: "board", x, y: 5 });
const here = (session: string, name: string, place: Json = null): Presence => ({
  session,
  person: name === ME.name ? ME : { id: name, name },
  color: 2,
  where: place,
});
const inBar = (name: string): HostedElement[] => byClass(name, project.bar as unknown as HostedElement);

/** The editor has started. Gives what the pointers were told and what follows the pointer of this window. */
function attach() {
  const pointers = { setPeople: vi.fn(), clear: vi.fn(), show: vi.fn(), destroy: vi.fn() };
  vi.mocked(createPointers).mockReset().mockReturnValue(pointers);
  const stopped = vi.fn();
  vi.mocked(followPointer).mockReset().mockReturnValue(stopped);
  const parts: Record<string, HostedElement> = {};
  for (const name of ["#views", "#svg", "#schematicSvg", ".canvas--board", ".canvas--schematic"]) {
    parts[name] = new HostedElement("div");
    page.body.append(parts[name]);
  }
  Object.assign(document, { querySelector: (name: string) => parts[name] ?? null });
  const schematic = { viewport: { x: 1, y: 2, k: 3 } };
  project.attach({ store, schematic } as unknown as AppContext);
  const options = vi.mocked(createPointers).mock.calls[0]![0];
  const follow = vi.mocked(followPointer).mock.calls[0]![0];
  return { pointers, parts, schematic, options, follow, stopped };
}

it("lays the pointers over both drawings, each with its own scroll and zoom", () => {
  const { options, follow, parts, schematic } = attach();
  expect(options.session).toBe("s");
  expect(follow.sheets).toBe(options.sheets);
  const [board, schem] = options.sheets;
  expect([board!.sheet, schem!.sheet]).toEqual(["board", "schematic"]);
  expect([board!.canvas, schem!.canvas]).toEqual([parts[".canvas--board"], parts[".canvas--schematic"]]);
  Object.assign(parts["#svg"]!, { getBoundingClientRect: () => ({ left: 7 }) });
  Object.assign(parts["#schematicSvg"]!, { getBoundingClientRect: () => ({ left: 8 }) });
  expect([board!.area().left, schem!.area().left]).toEqual([7, 8]);
  // both are replaced as they change, so they have to be asked for each time
  store.setView({ x: 4, y: 5, k: 6 });
  schematic.viewport = { x: 9, y: 9, k: 1 };
  expect([board!.viewport(), schem!.viewport()]).toEqual([
    { x: 4, y: 5, k: 6 },
    { x: 9, y: 9, k: 1 },
  ]);
  follow.say({ sheet: "schematic", x: 1, y: 2 });
  follow.say(null);
  expect(where).toEqual([{ sheet: "schematic", x: 1, y: 2 }, null]);
});

it("shows who was there before the editor had started", () => {
  const first = [here("s", "Ana"), here("b", "Ben", at(1))];
  openProject(first);
  expect(attach().pointers.setPeople.mock.lastCall).toEqual([first]);
  openProject(first);
  const second = [here("s", "Ana"), here("b", "Ben", at(2))];
  project.events.people({ type: "people", people: second });
  expect(attach().pointers.setPeople.mock.lastCall).toEqual([second]);
});

it("tells the pointers all that the bar is told, and only the bar draws what is new", () => {
  const { pointers } = attach();
  const people = [here("s", "Ana"), here("b", "Ben", at(1))];
  project.events.people({ type: "people", people });
  expect(pointers.setPeople).toHaveBeenLastCalledWith(people);
  const [, ben] = inBar("avatar");
  expect(ben!.textContent).toBe("B");
  const moved = [here("s", "Ana"), here("b", "Ben", at(2))];
  project.events.people({ type: "people", people: moved });
  expect(pointers.setPeople).toHaveBeenLastCalledWith(moved);
  expect(inBar("avatar")[1]).toBe(ben);
  const back = [here("s", "Ana")];
  project.events.joined(joined(back));
  expect(pointers.setPeople).toHaveBeenLastCalledWith(back);
  expect(inBar("avatar")).toHaveLength(1);
});

it("takes the pointers away whenever nothing is heard any more, and brings them back", async () => {
  const people = [here("b", "Ben", at(1))];
  const signedOut = (): Promise<never> => Promise.reject(new ApiProblem("signed-out"));
  const ways: (() => void)[] = [
    () => project.events.down(),
    () => project.events.down("unavailable"),
    ...(["signed-out", "deleted", "protocol"] as CloseReason[]).map((why) => () => project.events.ended(why)),
    () => project.events.broke(new Error("no")),
    // found out by asking for something else, with no word from the connection
    () => inBar("btn--icon")[1]!.click(),
  ];
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const way of ways) {
    openProject([], { versions: signedOut });
    const { pointers } = attach();
    project.events.people({ type: "people", people });
    expect(pointers.clear).not.toHaveBeenCalled();
    way();
    await answers();
    expect(pointers.clear).toHaveBeenCalled();
    // the bar goes on saying who was here
    expect(inBar("avatar")).toHaveLength(1);
    pointers.clear.mockClear();
    project.events.joined(joined(people));
    expect(pointers.setPeople).toHaveBeenLastCalledWith(people);
    expect(pointers.clear).not.toHaveBeenCalled();
  }
});

it("goes on listening to the mouse while the connection may come back, and only then", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  openProject();
  const { stopped } = attach();
  project.events.down();
  expect(stopped).not.toHaveBeenCalled();
  project.events.ended("signed-out");
  expect(stopped).toHaveBeenCalled();
  openProject();
  const other = attach();
  project.events.broke(new Error("no"));
  expect(other.stopped).toHaveBeenCalled();
});

it("shows nobody when the connection was lost while the editor was starting", () => {
  openProject([here("b", "Ben", at(1))]);
  project.events.down();
  expect(attach().pointers.setPeople.mock.calls).toEqual([[[]]]);
});

it("hides the pointers of the others at once when asked to, and remembers it in this browser", async () => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  });
  const press = async (): Promise<void> => {
    inBar("livebar__people")[0]!.click();
    byClass("switch")[0]!.click();
    saying("OK").click();
    await answers();
  };
  openProject([here("s", "Ana")]);
  // the bar is there before the drawing is
  const first = attach().pointers;
  expect(first.show.mock.calls).toEqual([[true]]);
  await press();
  expect(first.show).toHaveBeenLastCalledWith(false);
  expect([...kept]).toEqual([["harness.pointers", "off"]]);

  openProject([here("s", "Ana")]);
  const second = attach().pointers;
  expect(second.show.mock.calls).toEqual([[false]]);
  await press();
  expect(second.show).toHaveBeenLastCalledWith(true);
  openProject();
  expect(attach().pointers.show.mock.calls).toEqual([[true]]);
});
