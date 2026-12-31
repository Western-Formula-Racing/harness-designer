/** The pointers of the others, over the drawing. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Json, Presence } from "@/collab/types";
import type { Viewport } from "@/core/types";
import { createPointers, type Pointers } from "@/hosted/pointers";
import type { Sheet, SheetView } from "@/hosted/where";
import { setLocale } from "@/i18n";
import { setViewMode, showsBoard, showsSchematic } from "@/ui/viewmode";
import { HostedElement, asHtml, byClass, closePage, openPage, page } from "./hosteddom";

const HOSTILE = '<img src=x onerror="alert(1)">';

/** what waits for the next frame */
let waiting = new Map<number, (now: number) => void>();
let asked = 0;
let now = 0;
let calm = false;
const views: Record<Sheet, Viewport> = { board: { x: 0, y: 0, k: 1 }, schematic: { x: 0, y: 0, k: 1 } };
let made: Pointers;

/** Lets this much time go by, in frames of this length. */
function run(ms: number, each = 16): void {
  for (const end = now + ms; now < end;) {
    now = Math.min(now + each, end);
    const due = [...waiting.values()];
    waiting.clear();
    for (const draw of due) draw(now);
  }
}

function sheet(name: Sheet): SheetView {
  const canvas = new HostedElement("div");
  canvas.className = `canvas canvas--${name}`;
  for (const part of ["canvas__svg", "canvas__tag", "canvas__zoom"]) {
    const el = new HostedElement("div");
    el.className = part;
    canvas.append(el);
  }
  page.body.append(canvas);
  return {
    sheet: name,
    canvas: asHtml(canvas),
    shown: name === "board" ? showsBoard : showsSchematic,
    area: () => {
      throw new Error("the layout is not to be measured");
    },
    viewport: () => views[name],
  };
}

beforeEach(() => {
  setLocale("en");
  openPage();
  waiting = new Map();
  asked = 0;
  now = 1000;
  calm = false;
  setViewMode("split");
  views.board = { x: 0, y: 0, k: 1 };
  views.schematic = { x: 0, y: 0, k: 1 };
  vi.stubGlobal("requestAnimationFrame", (draw: (now: number) => void) => {
    waiting.set(++asked, draw);
    return asked;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => waiting.delete(id));
  vi.stubGlobal("window", {
    matchMedia: () => ({
      get matches() {
        return calm;
      },
    }),
  });
  made = createPointers({ sheets: [sheet("board"), sheet("schematic")], session: "mine" });
});

afterEach(() => {
  made.destroy();
  expect(waiting.size).toBe(0);
  expect(byClass("pointers")).toHaveLength(0);
  setViewMode("board");
  closePage();
  setLocale("it");
});

const at = (x: number, y: number, on: Sheet = "board"): Json => ({ sheet: on, x, y });
const open = (session: string, where: Json, name = "Sara", color = 0): Presence => ({
  session,
  person: { id: "sara", name },
  color,
  where,
});
const canvas = (name: Sheet): HostedElement => byClass(`canvas--${name}`)[0]!;
const pointers = (on: Sheet = "board"): HostedElement[] => byClass("pointer", canvas(on));
/** where the tip of the only pointer is on the screen */
function tip(on: Sheet = "board"): [number, number] {
  const all = pointers(on);
  expect(all).toHaveLength(1);
  const [, x, y] = /^translate\((\S+)px, (\S+)px\)$/.exec(String(all[0]!.style["transform"]))!;
  return [Number(x), Number(y)];
}

it("lies over the drawing and under the labels, on both sheets", () => {
  for (const name of ["board", "schematic"] as const) {
    expect(canvas(name).children.map((el) => el.className)).toEqual([
      "canvas__svg",
      "pointers",
      "canvas__tag",
      "canvas__zoom",
    ]);
  }
  expect(byClass("pointers").map((el) => el.attrs["aria-hidden"])).toEqual(["true", "true"]);
});

it("shows every window but this one, also of the same person", () => {
  made.setPeople([open("mine", at(1, 1)), open("a", at(2, 2)), open("b", at(3, 3))]);
  expect(pointers().map((el) => el.dataset["session"])).toEqual(["a", "b"]);
});

it("keeps a name as text, and finds one for somebody who has none", () => {
  made.setPeople([open("a", at(0, 0), HOSTILE), open("b", at(0, 0), " ")]);
  const names = byClass("pointer__name");
  expect(names.map((el) => el.textContent)).toEqual([HOSTILE, "Someone"]);
  expect(names[0]!.children).toHaveLength(0);
});

it("shows nobody at a place that is none", () => {
  const rubbish: Json[] = [
    null,
    "board",
    7,
    [],
    {},
    { sheet: "tables", x: 1, y: 1 },
    { sheet: "board", x: "1", y: 1 },
    { sheet: "board", x: 1 },
    { sheet: "board", x: 1e300, y: 1 },
    { sheet: "constructor", x: 1, y: 1 },
  ];
  made.setPeople(rubbish.map((where, i) => open(String(i), where)));
  expect(byClass("pointer")).toHaveLength(0);
  expect(asked).toBe(0);
});

it("moves the one it has, and shows a new name and colour", () => {
  made.setPeople([open("a", at(0, 0), "Sara", 3)]);
  const [element] = pointers();
  expect(element!.className).toBe("pointer pointer--3");
  made.setPeople([open("a", at(9, 9), "Ada", 5)]);
  expect(pointers()).toEqual([element]);
  expect(element!.className).toBe("pointer pointer--5");
  expect(element!.textContent).toBe("Ada");
});

it("does without a colour it does not know", () => {
  const strange = [-1, 8, 1.5, NaN, "0 x" as unknown as number];
  made.setPeople(strange.map((color, i) => open(String(i), at(0, 0), "Sara", color)));
  expect(pointers().map((el) => el.className)).toEqual(strange.map(() => "pointer"));
});

it("is there at once when it appears, and then on its way to every next place", () => {
  views.board = { x: 10, y: 20, k: 2 };
  made.setPeople([open("a", at(100, 50))]);
  expect(tip()).toEqual([210, 120]);
  run(100);
  made.setPeople([open("a", at(200, 50))]);
  expect(tip()).toEqual([210, 120]);
  let before = 210;
  for (let i = 0; i < 6; i++) {
    run(16);
    const [x, y] = tip();
    expect(x).toBeGreaterThan(before);
    expect(x).toBeLessThan(410);
    expect(y).toBe(120);
    before = x;
  }
  run(2000);
  expect(tip()).toEqual([410, 120]);
});

it("is as fast whatever the frame rate", () => {
  const after = (each: number): number => {
    made.clear();
    made.setPeople([open("a", at(0, 0))]);
    run(each, each);
    made.setPeople([open("a", at(1000, 0))]);
    run(96, each);
    return tip()[0];
  };
  const slow = after(32);
  expect(slow).toBeGreaterThan(500);
  expect(after(8)).toBeCloseTo(slow, 6);
});

it("jumps for whoever wants no movement", () => {
  calm = true;
  made.setPeople([open("a", at(0, 0))]);
  made.setPeople([open("a", at(300, 0))]);
  run(16);
  expect(tip()).toEqual([300, 0]);
});

it("stays with the drawing while that is zoomed and scrolled", () => {
  made.setPeople([open("a", at(100, 50))]);
  run(48);
  views.board = { x: -30, y: 5, k: 3 };
  run(16);
  expect(tip()).toEqual([270, 155]);

  // on its way it is as far along in the drawing after zooming, in a frame that takes no time
  made.setPeople([open("a", at(200, 50))]);
  run(16);
  const along = (tip()[0] + 30) / 3;
  views.board = { x: 0, y: 0, k: 1 };
  now -= 16;
  run(16);
  expect(tip()[0]).toBeCloseTo(along, 6);
});

it("writes nothing while nothing moves", () => {
  made.setPeople([open("a", at(100, 50))]);
  made.setPeople([open("a", at(130, 50))]);
  run(2000);
  const style = pointers()[0]!.style;
  const write = vi.fn();
  Object.defineProperty(style, "transform", { set: write });
  run(100);
  expect(write).not.toHaveBeenCalled();
  views.board = { x: 1, y: 0, k: 1 };
  run(16);
  expect(write).toHaveBeenCalledExactlyOnceWith("translate(131px, 50px)");
});

it("goes over to the other sheet at once", () => {
  views.schematic = { x: 5, y: 5, k: 1 };
  made.setPeople([open("a", at(100, 100))]);
  const [element] = pointers();
  run(48);
  made.setPeople([open("a", at(400, 300, "schematic"))]);
  expect(pointers("board")).toHaveLength(0);
  expect(pointers("schematic")).toEqual([element]);
  expect(tip("schematic")).toEqual([405, 305]);
});

it("fades when it is nowhere or gone, and then nothing runs", () => {
  made.setPeople([open("a", at(1, 1)), open("b", at(2, 2)), open("c", at(3, 3))]);
  run(48);
  made.setPeople([open("a", null), open("c", at(3, 3))]);
  expect(pointers().map((el) => el.classes().includes("is-leaving"))).toEqual([true, true, false]);
  // hearing the same again does not make it last longer
  run(80);
  made.setPeople([open("a", null), open("c", at(3, 3))]);
  run(80);
  expect(pointers().map((el) => el.dataset["session"])).toEqual(["c"]);
  expect(waiting.size).toBe(1);
  made.setPeople([]);
  run(200);
  expect(pointers()).toHaveLength(0);
  expect(waiting.size).toBe(0);
});

it("comes back while it fades, where it is now", () => {
  made.setPeople([open("a", at(1, 1))]);
  const [element] = pointers();
  run(48);
  made.setPeople([open("a", null)]);
  run(80);
  made.setPeople([open("a", at(500, 1))]);
  expect(pointers()).toEqual([element]);
  expect(element!.className).toBe("pointer pointer--0");
  expect(tip()).toEqual([500, 1]);
  run(1000);
  expect(pointers()).toEqual([element]);
});

it("runs no frames while nobody is shown", () => {
  made.setPeople([]);
  made.setPeople([open("mine", at(1, 1)), open("a", null)]);
  expect(asked).toBe(0);
  made.setPeople([open("a", at(1, 1))]);
  made.setPeople([open("a", at(2, 2))]);
  expect(waiting.size).toBe(1);
});

it("is empty at once when the connection is lost, and fills again", () => {
  made.setPeople([open("a", at(1, 1))]);
  run(48);
  made.clear();
  expect(pointers()).toHaveLength(0);
  expect(waiting.size).toBe(0);
  // what was known before is not known any more
  made.show(true);
  expect(pointers()).toHaveLength(0);
  made.setPeople([open("a", at(70, 1))]);
  expect(tip()).toEqual([70, 1]);
  expect(waiting.size).toBe(1);
});

it("can be hidden, and then shows those last heard of", () => {
  made.setPeople([open("a", at(1, 1))]);
  made.show(false);
  expect(pointers()).toHaveLength(0);
  expect(waiting.size).toBe(0);
  made.setPeople([open("a", at(8, 8)), open("b", null)]);
  expect(pointers()).toHaveLength(0);
  expect(waiting.size).toBe(0);
  made.show(true);
  expect(tip()).toEqual([8, 8]);
  expect(waiting.size).toBe(1);
});

it("leaves nothing behind, and does not come back", () => {
  made.setPeople([open("a", at(1, 1)), open("b", at(1, 1, "schematic"))]);
  made.destroy();
  made.setPeople([open("a", at(2, 2))]);
  expect(byClass("pointer")).toHaveLength(0);
  expect(canvas("board").children.map((el) => el.className)).not.toContain("pointers");
  expect(waiting.size).toBe(0);
});

it("does nothing for a drawing that is not on the screen, and is right when that is shown again", () => {
  made.setPeople([open("a", at(10, 10))]);
  run(50);
  setViewMode("tables");
  expect(waiting.size).toBe(0);
  made.setPeople([open("a", at(500, 60))]);
  expect(waiting.size).toBe(0);
  views.board = { x: 7, y: 0, k: 2 };
  setViewMode("board");
  expect(tip()).toEqual([1007, 120]);
  expect(waiting.size).toBe(1);
  // gone meanwhile: there is nothing to fade
  setViewMode("schematic");
  made.setPeople([]);
  expect(pointers()).toHaveLength(0);
  expect(waiting.size).toBe(0);
});

it("does not come back with a pointer that was fading when the view changed", () => {
  made.setPeople([open("a", at(10, 10))]);
  made.setPeople([]);
  run(16);
  expect(pointers()).toHaveLength(1);
  setViewMode("schematic");
  expect(pointers()).toHaveLength(0);
});
