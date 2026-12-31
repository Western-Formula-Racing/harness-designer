/** Where the pointer of this window is, as the others are told. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Viewport } from "@/core/types";
import { followPointer } from "@/hosted/pointing";
import { setViewMode } from "@/ui/viewmode";
import { readPlace, type Place, type Sheet, type SheetView } from "@/hosted/where";
import { HostedElement, asHtml, closePage, openPage, page } from "./hosteddom";

type Listener = (ev: Record<string, unknown>) => void;

/** what listens on the window, and how it asked to */
let listening: { type: string; fn: Listener; how: unknown }[];
let said: (Place | null)[];
let stop: () => void;

beforeEach(() => {
  openPage();
  listening = [];
  said = [];
  stop = () => {};
  vi.stubGlobal("window", {
    innerWidth: 1000,
    innerHeight: 600,
    addEventListener: (type: string, fn: Listener, how: unknown) => listening.push({ type, fn, how }),
    removeEventListener: (type: string, fn: Listener, how: { capture?: boolean } | undefined) => {
      const capture = (one: unknown): boolean => (one as { capture?: boolean } | undefined)?.capture === true;
      listening = listening.filter(
        (one) => one.type !== type || one.fn !== fn || capture(one.how) !== capture(how),
      );
    },
  });
});
afterEach(() => {
  stop();
  setViewMode("board");
  closePage();
});

interface Shown extends SheetView {
  box: { left: number; top: number; width: number; height: number };
  view: Viewport;
  area: ReturnType<typeof vi.fn<SheetView["area"]>>;
}
const shown = (sheet: Sheet, left: number, width: number, view: Viewport = { x: 0, y: 0, k: 1 }): Shown => {
  const one: Shown = {
    sheet,
    canvas: asHtml(new HostedElement("div")),
    box: { left, top: 50, width, height: width && 550 },
    shown: () => one.box.width > 0,
    view,
    area: vi.fn(() => one.box),
    viewport: () => one.view,
  };
  return one;
};

function follow(...sheets: SheetView[]): void {
  stop = followPointer({ sheets, say: (place) => said.push(place) });
}
const fire = (type: string, more: Record<string, unknown>): Record<string, unknown> => {
  const ev = {
    pointerType: "mouse",
    buttons: 0,
    relatedTarget: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...more,
  };
  for (const one of listening.filter((one) => one.type === type)) one.fn(ev);
  return ev;
};
const move = (clientX: number, clientY: number, more: Record<string, unknown> = {}) =>
  fire("pointermove", { clientX, clientY, ...more });
const pass = (ms: number): void => void vi.advanceTimersByTime(ms);
/** What was said since this was last asked, after so many milliseconds. */
const after = (ms: number): (Place | null)[] => {
  pass(ms);
  return said.splice(0);
};
const board = (x: number, y: number): Place => ({ sheet: "board", x, y });
const hide = (hidden: boolean): void => {
  page.hidden = hidden;
  page.document.fire("visibilitychange");
};

describe("a place that arrives", () => {
  it("is taken when it is one, and nothing else of it is", () => {
    expect(readPlace({ sheet: "board", x: 1.5, y: -2 })).toEqual(board(1.5, -2));
    expect(readPlace({ sheet: "schematic", x: 0, y: 1e6, name: "<b>" })).toEqual({
      sheet: "schematic",
      x: 0,
      y: 1e6,
    });
  });

  it("is nowhere when it is anything else", () => {
    const others: unknown[] = [
      null,
      undefined,
      "board",
      7,
      [],
      {},
      { sheet: "tables", x: 1, y: 1 },
      { sheet: ["board"], x: 1, y: 1 },
      { sheet: "board", x: "1", y: 1 },
      { sheet: "board", x: 1 },
      { sheet: "board", x: 1, y: null },
      { sheet: "board", x: NaN, y: 1 },
      { sheet: "board", x: 1, y: Infinity },
      { sheet: "board", x: -1_000_001, y: 1 },
    ];
    for (const one of others) expect(readPlace(one)).toBeNull();
  });
});

describe("the place", () => {
  it("is the one in the drawing, however that is zoomed and scrolled", () => {
    const one = shown("board", 100, 800, { x: 30, y: -20, k: 2 });
    follow(one);
    move(330, 230);
    expect(after(0)).toEqual([board(100, 100)]);
    one.view = { x: -400, y: 0, k: 0.5 };
    move(331, 230);
    expect(after(100)).toEqual([board(1262, 360)]);
  });

  it("is short, and exact to well under a pixel at every zoom", () => {
    // the least and the most that the two drawings can be zoomed
    for (const k of [0.08, 0.15, 1 / 3, 3, 4]) {
      const view = { x: 12.3456789, y: -7.7654321, k };
      follow(shown("board", 100.4, 800, view));
      move(333.3, 222.2);
      const [place] = after(0);
      expect(Math.abs(place!.x * k + view.x + 100.4 - 333.3)).toBeLessThan(0.05);
      expect(Math.abs(place!.y * k + view.y + 50 - 222.2)).toBeLessThan(0.05);
      expect(JSON.stringify(place).length).toBeLessThan(50);
      stop();
    }
  });

  it("is on the sheet that is under it, also with both on the screen", () => {
    follow(shown("board", 0, 500), shown("schematic", 500, 500, { x: 10, y: 0, k: 1 }));
    move(499, 60);
    expect(after(0)).toEqual([board(499, 10)]);
    move(500, 60);
    expect(after(100)).toEqual([{ sheet: "schematic", x: -10, y: 10 }]);
  });

  it("is never on a sheet without a size, which is not shown", () => {
    const [one, other] = [shown("board", 0, 0), shown("schematic", 0, 1000)];
    follow(one, other);
    one.box = { left: 0, top: 0, width: 0, height: 0 };
    move(0, 50);
    expect(after(0)).toEqual([{ sheet: "schematic", x: 0, y: 0 }]);
    other.box = one.box;
    move(0, 0);
    expect(after(100)).toEqual([null]);
  });

  it("is nowhere over a panel or a dialog, which cover the sheet, and stays under a menu", () => {
    follow(shown("board", 0, 1000));
    /** something in a window of this class, as `closest` finds it */
    const inside = (own: string) => ({
      closest: (classes: string) => (classes.split(", ").includes(own) ? {} : null),
    });
    move(100, 150);
    expect(after(0)).toEqual([board(100, 100)]);
    for (const [i, own] of [".panel", ".backdrop"].entries()) {
      move(200 + i, 150, { target: inside(own) });
      expect(after(100)).toEqual([null]);
      move(300 + i, 150, { target: inside(".menu") });
      expect(after(100)).toEqual([board(300 + i, 100)]);
    }
  });

  it("is nowhere beside the sheets", () => {
    follow(shown("board", 100, 800));
    for (const [x, y] of [
      [99, 300],
      [900, 300],
      [300, 49],
    ] as const) {
      move(300, 300);
      expect(after(100)).toEqual([board(200, 250)]);
      move(x, y);
      expect(after(100)).toEqual([null]);
    }
  });

  it("is told of a mouse and a pen, not of a finger", () => {
    follow(shown("board", 0, 1000));
    move(100, 100, { pointerType: "touch" });
    expect(after(100)).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    move(100, 100, { pointerType: "pen" });
    expect(after(100)).toEqual([board(100, 50)]);
    // a finger that is lifted does not take the mouse with it
    fire("pointerout", { pointerType: "touch" });
    expect(after(100)).toEqual([]);
  });
});

describe("how often", () => {
  it("at once, then every 100 ms, and where the movement ended", () => {
    const one = shown("board", 0, 1000);
    follow(one);
    const at: number[] = [];
    // 1000 moves in a second
    for (let ms = 0; ms < 1000; ms++) {
      move(ms / 2, 100);
      // the first is due now, and the others with the clock
      if (ms === 0) pass(0);
      else pass(1);
      for (const place of said.splice(0)) {
        expect(place).toEqual(board(ms / 2, 50));
        at.push(ms);
      }
    }
    expect(at).toEqual([0, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
    expect(after(100)).toEqual([board(499.5, 50)]);
    // the page is measured to say something, not for every move
    expect(one.area).toHaveBeenCalledTimes(11);
    expect(after(5000)).toEqual([]);
  });

  it("waits for what is left of the 100 ms, and no longer", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    expect(after(60)).toEqual([board(100, 50)]);
    move(110, 100);
    move(120, 100);
    expect(after(39)).toEqual([]);
    expect(after(1)).toEqual([board(120, 50)]);
    pass(100);
    move(130, 100);
    expect(after(0)).toEqual([board(130, 50)]);
  });

  it("does not say the same place twice in a row", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    expect(after(100)).toEqual([board(100, 50)]);
    move(150, 100);
    move(100, 100);
    expect(after(200)).toEqual([]);
    move(100, 10);
    expect(after(100)).toEqual([null]);
    move(200, 10);
    expect(after(200)).toEqual([]);
  });

  it("says nothing before there was a place", () => {
    follow(shown("board", 100, 800));
    move(10, 100);
    pass(100);
    fire("pointerout", {});
    hide(true);
    hide(false);
    move(20, 100);
    expect(after(60_000)).toEqual([]);
  });
});

describe("a drawing that moves under the mouse", () => {
  it("is looked at after the wheel has zoomed it", () => {
    const one = shown("board", 0, 1000);
    follow(one);
    move(100, 150);
    expect(after(1000)).toEqual([board(100, 100)]);
    fire("wheel", { clientX: 100, clientY: 150, pointerType: undefined });
    one.view = { x: 0, y: 0, k: 2 };
    expect(after(0)).toEqual([board(50, 50)]);
    // quickly turned: the last one counts here too
    for (const k of [2.5, 4]) {
      fire("wheel", { clientX: 100, clientY: 150, pointerType: undefined });
      one.view = { x: 0, y: 0, k };
      pass(10);
    }
    expect(after(100)).toEqual([board(25, 25)]);
  });

  it("is looked at after a drag has moved it", () => {
    const one = shown("board", 0, 1000);
    follow(one);
    move(100, 150);
    expect(after(1000)).toEqual([board(100, 100)]);
    move(140, 150, { buttons: 1 });
    one.view = { x: 40, y: 0, k: 1 };
    expect(after(1000)).toEqual([]);
  });

  it("is a sign of somebody who is there", () => {
    follow(shown("board", 0, 1000));
    fire("wheel", { clientX: 100, clientY: 150, pointerType: undefined });
    expect(after(9_999)).toEqual([board(100, 100)]);
    fire("wheel", { clientX: 100, clientY: 150, pointerType: undefined });
    expect(after(9_999)).toEqual([]);
    expect(after(1)).toEqual([null]);
    fire("wheel", { clientX: 100, clientY: 150, pointerType: undefined });
    expect(after(10_000)).toEqual([board(100, 100), null]);
  });
});

describe("nowhere", () => {
  it("at once when the pointer leaves the window, and what was still to be said is not", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    pass(20);
    move(100, 60);
    fire("pointerout", { clientX: 100, clientY: 55 });
    expect(said.splice(0)).toEqual([board(100, 50), null]);
    expect(vi.getTimerCount()).toBe(0);
    pass(30);
    // back at the same point, and still not more often than every 100 ms
    move(100, 60);
    expect(after(69)).toEqual([]);
    expect(after(1)).toEqual([board(100, 10)]);
  });

  it("when another view is chosen under a mouse that stands still", () => {
    const [sheet, other] = [shown("board", 0, 1000), shown("schematic", 0, 0)];
    follow(sheet, other);
    move(100, 150);
    expect(after(0)).toEqual([board(100, 100)]);
    [sheet.box.width, other.box] = [0, { ...sheet.box }];
    setViewMode("schematic");
    expect(after(0)).toEqual([{ sheet: "schematic", x: 100, y: 100 }]);
    other.box.width = 0;
    setViewMode("tables");
    expect(after(0)).toEqual([null]);
    // the mouse that nobody sees any more does not come back by itself
    sheet.box.width = 1000;
    setViewMode("board");
    expect(after(20_000)).toEqual([]);
  });

  it("not when it only goes from one thing to another", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    pass(20);
    fire("pointerout", { relatedTarget: new HostedElement("g") });
    expect(after(100)).toEqual([board(100, 50)]);
  });

  it("when it is dragged out of the window, also with a sheet that goes on there", () => {
    const one = shown("board", -100, 2000);
    one.box = { left: -100, top: -100, width: 2000, height: 2000 };
    follow(one);
    for (const [x, y] of [
      [-1, 300],
      [1000, 300],
      [300, -1],
      [300, 600],
    ] as const) {
      move(999, 599, { buttons: 1 });
      expect(after(100)).toEqual([board(1099, 699)]);
      move(x, y, { buttons: 1 });
      expect(after(100)).toEqual([null]);
    }
  });

  it("at once when nobody can see the page, until the mouse moves on it again", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    pass(20);
    move(200, 100);
    hide(true);
    expect(said.splice(0)).toEqual([board(100, 50), null]);
    expect(vi.getTimerCount()).toBe(0);
    hide(false);
    expect(after(1000)).toEqual([]);
    move(200, 100);
    expect(after(0)).toEqual([board(200, 50)]);
  });

  it("10 s after the last movement, with nothing running after that", () => {
    follow(shown("board", 0, 1000));
    expect(vi.getTimerCount()).toBe(0);
    move(100, 100);
    pass(50);
    move(200, 100);
    expect(after(9_999)).toEqual([board(100, 50), board(200, 50)]);
    expect(after(1)).toEqual([null]);
    expect(vi.getTimerCount()).toBe(0);
    // some browsers report a move when only the page has changed
    move(200, 100);
    expect(vi.getTimerCount()).toBe(0);
    move(201, 100);
    expect(after(100)).toEqual([board(201, 50)]);
    move(201, 100);
    expect(after(9_900)).toEqual([null]);
  });
});

describe("listening", () => {
  it("hears everything first and is in the way of nothing", () => {
    follow(shown("board", 0, 1000));
    expect(new Set(listening.map(({ type }) => type))).toEqual(
      new Set(["pointermove", "pointerout", "wheel"]),
    );
    for (const { how } of listening) expect(how).toEqual({ capture: true, passive: true });
    for (const ev of [
      move(100, 100),
      fire("wheel", { clientX: 1, clientY: 100 }),
      fire("pointerout", { clientX: 0, clientY: 0 }),
    ]) {
      expect(ev["preventDefault"]).not.toHaveBeenCalled();
      expect(ev["stopPropagation"]).not.toHaveBeenCalled();
      expect(ev["stopImmediatePropagation"]).not.toHaveBeenCalled();
    }
  });

  it("ends when it is stopped, without another word", () => {
    follow(shown("board", 0, 1000));
    move(100, 100);
    pass(20);
    move(200, 100);
    stop();
    expect(listening).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    hide(true);
    expect(after(60_000)).toEqual([board(100, 50)]);
  });

  it("can be stopped by what is told", () => {
    stop = followPointer({
      sheets: [shown("board", 0, 1000)],
      say: (place) => {
        said.push(place);
        stop();
      },
    });
    move(100, 100);
    expect(after(60_000)).toEqual([board(100, 50)]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
