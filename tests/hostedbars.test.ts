/** The bar of an open project, the notices and the pause. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Presence } from "@/collab/types";
import { createLiveBar } from "@/hosted/livebar";
import type { SaveState } from "@/hosted/livebar";
import { createNotices } from "@/hosted/notices";
import { createPaused } from "@/hosted/paused";
import type { PauseReason } from "@/hosted/paused";
import { setLocale } from "@/i18n";
import { HostedElement, asHtml, byClass, closePage, openPage, page, saying, settle } from "./hosteddom";

const HOSTILE = '<img src=x onerror="alert(1)">';
const sara = { id: "sara", name: "Sara" };

beforeEach(() => {
  setLocale("en");
  openPage();
  pointersOn = true;
});
/** what was put on the page, which goes on listening until it is taken away */
let made: { destroy(): void }[] = [];
const keep = <T extends { destroy(): void }>(one: T): T => {
  made.push(one);
  return one;
};

afterEach(() => {
  for (const one of made) one.destroy();
  made = [];
  expect(page.body.children.every((el) => el.className === "")).toBe(true);
  closePage();
  setLocale("it");
});

const here = (id: string, name = id, session = id, color = 0): Presence => ({
  session,
  person: { id, name },
  color,
  where: null,
});
/** whether the pointers of the others are wanted, as the project keeps it */
let pointersOn = true;
const bar = (state: SaveState, people: Presence[] = [here("me")]) => {
  const made = keep(
    createLiveBar({
      name: "Dash",
      state,
      people,
      me: "me",
      back: vi.fn(),
      versions: vi.fn(),
      pointersShown: () => pointersOn,
      showPointers: (on) => void (pointersOn = on),
    }),
  );
  page.body.append(made.element as unknown as HostedElement);
  return made;
};
const stateText = (): string => byClass("livebar__state")[0]!.textContent;
/** the marks on a wide screen */
const marks = (): HostedElement[] =>
  byClass("avatar").filter((el) => !el.classes().includes("livebar__rest"));

it("says Saved for that one state alone", () => {
  const others: SaveState[] = ["saving", "lost", "signed-out", "cannot-save"];
  const made = bar("lost");
  expect(stateText()).toBe("Connection lost. Editing is paused.");
  for (const state of others) {
    made.setState(state);
    expect(page.body.textContent).not.toContain("Saved");
  }
  made.setState("saved");
  expect(stateText()).toBe("Saved");
});

it("reads out trouble and the end of it, not every edit", () => {
  const made = bar("saved");
  const said = (): string => byClass("sr-only")[0]!.textContent;
  made.setState("saving");
  made.setState("saved");
  expect(said()).toBe("");
  made.setState("lost");
  expect(said()).toContain("Connection lost");
  made.setState("saved");
  expect(said()).toBe("Saved");
});

it("shows a person once, oneself first, and folds more than five", async () => {
  const people = [
    here("sara", HOSTILE, "1", 3),
    here("me", "Marco"),
    here("sara", HOSTILE, "2", 3),
    ...["c", "d", "e", "f", "g"].map((id) => here(id)),
  ];
  bar("saved", people);
  expect(marks().map((el) => el.textContent)).toEqual(["M", "IO", "C", "D", "E", "+2"]);
  expect(marks()[1]!.classes()).toContain("avatar--3");
  expect(marks()[1]!.dataset["tip"]).toBe(`${HOSTILE}\nHas this project open · Open in 2 windows`);
  expect(marks()[5]!.dataset["tip"]).toBe("+2\nf, g");
  // on a phone two are shown
  expect(byClass("livebar__rest")[0]!.textContent).toBe("+5");
  const button = byClass("livebar__people")[0]!;
  expect(button.attrs["aria-label"]).toContain(`Here now: Marco (you), ${HOSTILE}, c`);
  button.click();
  expect(byClass("people__name").map((el) => el.textContent)).toHaveLength(7);
  saying("OK").click();
  await settle();
});

it("does without a colour it does not know", () => {
  bar("saved", [here("me", "Marco", "1", 99)]);
  expect(marks()[0]!.className).toBe("avatar");
});

it("leaves the marks alone while the others only move their pointers", () => {
  const people = [here("me", "Marco"), here("sara", "Sara", "1", 3), here("sara", "Sara", "2", 3)];
  const made = bar("saved", people);
  const before = marks();
  const moved = (list: Presence[], x: number): Presence[] =>
    list.map((one) => ({ ...one, where: { sheet: "board", x, y: 0 } }));
  for (let x = 0; x < 10; x++) made.setPeople(moved(people, x));
  expect(marks()).toHaveLength(2);
  marks().forEach((mark, i) => expect(mark).toBe(before[i]));

  const looks = (): unknown[] =>
    marks().map((el) => [el.textContent, el.classes().at(-1), el.dataset["tip"]]);
  const told = "Has this project open";
  const steps: [Presence[], unknown[]][] = [
    // a window less, another name, another colour, somebody else, nobody but oneself
    [people.slice(0, 2), ["S", "avatar--3", `Sara\n${told}`]],
    [
      [people[0]!, here("sara", "Ada", "1", 3)],
      ["A", "avatar--3", `Ada\n${told}`],
    ],
    [
      [people[0]!, here("sara", "Ada", "1", 4)],
      ["A", "avatar--4", `Ada\n${told}`],
    ],
    [
      [people[0]!, here("tom", "Ada", "3", 4)],
      ["A", "avatar--4", `Ada\n${told}`],
    ],
  ];
  for (const [next, look] of steps) {
    const [, old] = marks();
    made.setPeople(moved(next, 1));
    expect(looks()[1]).toEqual(look);
    expect(marks()[1]).not.toBe(old);
  }
  made.setPeople(people.slice(0, 1));
  expect(marks()).toHaveLength(1);
});

it("has a switch for the pointers of the others, which works at once and says how it is", async () => {
  bar("saved");
  const open = (): HostedElement => {
    byClass("livebar__people")[0]!.click();
    return byClass("switch")[0]!;
  };
  const says = (el: HostedElement): unknown[] => [el.attrs["aria-pressed"], el.classes().includes("is-on")];
  const first = open();
  // a button, so that the space bar and Enter press it instead of closing the window
  expect([first.tag, first.textContent]).toEqual(["button", "Show other people's pointers"]);
  expect(says(first)).toEqual(["true", true]);
  first.click();
  expect([pointersOn, ...says(first)]).toEqual([false, "false", false]);
  saying("OK").click();
  await settle();
  const again = open();
  expect(says(again)).toEqual(["false", false]);
  again.click();
  expect([pointersOn, ...says(again)]).toEqual([true, "true", true]);
  saying("OK").click();
  await settle();
});

const notices = () => keep(createNotices(asHtml(page.body), "me"));
const texts = (): string[] => byClass("notice__text").map((el) => el.textContent);

it("says who changed what, and keeps what was typed", () => {
  const made = notices();
  made.notApplied({ by: sara, what: "changed", places: ["C1.3"], typed: "5V to C2.1" });
  expect(texts()).toEqual(["Not applied. Sara changed C1.3."]);
  expect(byClass("notice__field")[0]!.value).toBe("5V to C2.1");
});

it("finds words for everybody, oneself in another window and nobody", () => {
  const made = notices();
  for (const by of [sara, { id: "me", name: "Marco" }, null]) {
    for (const what of ["changed", "gone", "moved", "clash"] as const) {
      made.notApplied({ by, what, places: ["C1.3"] });
    }
    made.undoFailed(by);
    made.redoFailed(by);
    made.deleted(by, vi.fn());
  }
  expect(new Set(texts()).size).toBe(21);
  for (const text of texts()) expect(text).not.toMatch(/live\.|[{}]/);
  expect(texts()).toContain("Undo was not possible. Sara changed this since.");
  // what an undo runs into can also have been done in this very window
  expect(texts()).toContain("Undo was not possible. You have changed this again since.");
  expect(texts()).toContain("Redo was not possible. You have changed this again since.");
  expect(texts().filter((text) => text.includes("another window"))).toHaveLength(5);
});

it("counts the places that do not fit, and does without any", () => {
  const made = notices();
  made.notApplied({ by: { id: "x", name: HOSTILE }, what: "gone", places: ["1", "2", "3", "4", "5", "6"] });
  made.notApplied({ by: null, what: "changed", places: [] });
  expect(texts()).toEqual([
    `Not applied. ${HOSTILE} deleted 1, 2, 3, 4 and 2 more.`,
    "Not applied. Meanwhile this was changed: this.",
  ]);
});

it("leaves notices until they are sent away, and shows the same one once", async () => {
  const made = notices();
  made.undoFailed(sara);
  made.redoFailed(sara);
  made.undoFailed(sara);
  await vi.advanceTimersByTimeAsync(24 * 3600_000);
  expect(texts()).toHaveLength(2);
  expect(byClass("notices__list")[0]!.attrs["aria-live"]).toBe("polite");
  byClass("notice__close")[0]!.focus();
  const ev = byClass("notice")[0]!.fire("keydown", { key: "Escape" });
  expect(ev["stopPropagation"]).toHaveBeenCalled();
  expect(texts()).toEqual(["Undo was not possible. Sara changed this since."]);
  expect(document.activeElement).toBe(byClass("notice__close")[0]);
});

it("leads out of a deleted project", () => {
  const back = vi.fn();
  notices().deleted(sara, back);
  saying("Back to Projects").click();
  expect(back).toHaveBeenCalledOnce();
  expect(texts()).toEqual([]);
});

const pause = () => {
  const views = new HostedElement("div");
  page.body.append(views);
  const options = { reload: vi.fn(), back: vi.fn(), download: vi.fn() };
  return { views, options, paused: keep(createPaused({ views: asHtml(views), ...options })) };
};
const line = (): HostedElement => byClass("pausedline")[0]!;

it("says why nothing can be changed, above the drawing, for as long as that is so", () => {
  const { views, paused } = pause();
  expect(page.body.children).toEqual([line(), views]);
  expect(line().hidden).toBe(true);
  const reasons: PauseReason[] = ["lost", "signed-out", "cannot-save", "deleted", "outdated", "broken"];
  const said = reasons.map((reason) => {
    paused.set(reason);
    expect(line().hidden).toBe(false);
    return byClass("pausedline__text")[0]!.textContent;
  });
  expect(new Set(said).size).toBe(reasons.length);
  paused.set(null);
  expect(line().hidden).toBe(true);
});

it("offers the drawing as a file before a way on that would lose changes", () => {
  const { paused, options } = pause();
  paused.set("signed-out");
  expect(() => saying("Download a copy")).toThrow();
  paused.set("signed-out", 2);
  expect(line().textContent).toContain("Your last 2 changes are not saved yet.");
  saying("Download a copy").click();
  saying("Sign in again").click();
  expect(options.download).toHaveBeenCalledOnce();
  expect(options.reload).toHaveBeenCalledOnce();
});

it("opens no menu and no editor while paused, and lets the sheet be moved", () => {
  const { views, paused } = pause();
  const press = (timeStamp: number, more = {}): boolean => {
    const ev = views.fire("pointerdown", { button: 0, clientX: 5, clientY: 5, timeStamp, ...more });
    return (ev["stopPropagation"] as ReturnType<typeof vi.fn>).mock.calls.length > 0;
  };
  const menu = (target?: HostedElement): boolean => {
    const ev = views.fire("contextmenu", target ? { target } : {});
    return (ev["stopPropagation"] as ReturnType<typeof vi.fn>).mock.calls.length > 0;
  };
  expect([press(1000), press(1100), menu()]).toEqual([false, false, false]);
  paused.set("lost");
  expect([press(2000), press(2100), menu()]).toEqual([false, true, true]);
  expect(line().classes()).toContain("is-reminding");
  // two presses in different places are not a double click
  expect([press(3000), press(3100, { clientX: 50 })]).toEqual([false, false]);
  // what was being typed can still be marked and copied
  expect(menu(new HostedElement("input"))).toBe(false);
  paused.set(null);
  expect([press(4000), press(4100), menu()]).toEqual([false, false, false]);
});
