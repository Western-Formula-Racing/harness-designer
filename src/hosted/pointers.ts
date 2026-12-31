/** The pointers of the others, over the drawing. */
import type { Presence } from "@/collab/types";
import { onViewModeChange } from "@/ui/viewmode";
import { make } from "./parts";
import { readPlace, type Place, type Sheet, type SheetView } from "./where";
import { nameOf } from "./words";

/** How far behind a pointer is, in ms. The next place comes 100 to 200 ms after the last. */
const LAG = 70;
/** As long as the transition in the style sheet, in ms. */
const FADE = 150;
/** Closer than this on the screen, in pixels, it has arrived. */
const ARRIVED = 0.1;

const SVG = "http://www.w3.org/2000/svg";
/** The tip is at 0, 0. */
const ARROW = "M0 0V16l4.2-3.7 2.8 6.4 2.9-1.3-2.8-6.1h4.2Z";

export interface PointersOptions {
  sheets: readonly SheetView[];
  /** this window, whose own pointer is not shown */
  session: string;
}

export interface Pointers {
  /** everybody who is here, each time anybody moved */
  setPeople(people: readonly Presence[]): void;
  /** nobody is known to be anywhere: the connection is lost */
  clear(): void;
  /** whether they are wanted on this screen */
  show(on: boolean): void;
  destroy(): void;
}

interface Layer {
  view: SheetView;
  element: HTMLElement;
}

interface Pointer {
  element: HTMLElement;
  name: HTMLElement;
  layer: Layer;
  /** Where it is drawn, in the drawing: on the screen it would fall behind while somebody zooms. */
  x: number;
  y: number;
  target: Place;
  /** as it was last written, as the browser gives back a rounded one */
  transform: string;
  /** for how many ms it has been fading, or null when it is not */
  fading: number | null;
}

/** Right after the drawing, so that the labels in the corners stay above it. */
function layOver(view: SheetView): Layer {
  const element = make("div", "pointers");
  element.setAttribute("aria-hidden", "true");
  const above = view.canvas.querySelector(".canvas__svg")?.nextElementSibling;
  if (above) above.before(element);
  else view.canvas.append(element);
  return { view, element };
}

function arrow(): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "pointer__arrow");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", ARROW);
  svg.append(path);
  return svg;
}

function build(session: string, layer: Layer, target: Place): Pointer {
  const element = make("div");
  element.dataset["session"] = session;
  const name = make("span", "pointer__name");
  element.append(arrow(), name);
  return { element, name, layer, x: target.x, y: target.y, target, transform: "", fading: null };
}

function describe({ element, name }: Pointer, { person, color }: Presence): void {
  const known = Number.isInteger(color) && color >= 0 && color < 8;
  const look = known ? `pointer pointer--${color}` : "pointer";
  if (element.className !== look) element.className = look;
  const text = nameOf(person);
  if (name.textContent !== text) name.textContent = text;
}

/** Brings it nearer to its target by this share of the way, and to where that is on the screen now. */
function move(pointer: Pointer, share: number): void {
  const { x, y, k } = pointer.layer.view.viewport();
  const { target } = pointer;
  const nearer = (from: number, to: number): number =>
    Math.abs(to - from) * k < ARRIVED ? to : from + (to - from) * share;
  pointer.x = nearer(pointer.x, target.x);
  pointer.y = nearer(pointer.y, target.y);
  const transform = `translate(${pointer.x * k + x}px, ${pointer.y * k + y}px)`;
  if (transform === pointer.transform) return;
  pointer.transform = transform;
  pointer.element.style.transform = transform;
}

export function createPointers({ sheets, session: own }: PointersOptions): Pointers {
  const layers = new Map<Sheet, Layer>(sheets.map((view) => [view.sheet, layOver(view)]));
  const shown = new Map<string, Pointer>();
  const still =
    typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  let people: readonly Presence[] = [];
  let wanted = true;
  let frame: number | null = null;
  /** when the last frame was, or null before the first */
  let last: number | null = null;

  function put(presence: Presence, layer: Layer, target: Place): void {
    const known = shown.get(presence.session);
    const pointer = known ?? build(presence.session, layer, target);
    describe(pointer, presence);
    pointer.target = target;
    if (known?.layer === layer && known.fading === null) return;
    // flying in from where it was last would show it at places it never was
    pointer.fading = null;
    pointer.layer = layer;
    layer.element.append(pointer.element);
    shown.set(presence.session, pointer);
    move(pointer, 1);
  }

  function setPeople(next: readonly Presence[]): void {
    people = next;
    if (!wanted) return;
    const placed = new Set<string>();
    for (const presence of people) {
      const place = presence.session === own ? null : readPlace(presence.where);
      const layer = place && layers.get(place.sheet);
      if (!layer) continue;
      placed.add(presence.session);
      put(presence, layer, place);
    }
    for (const [session, pointer] of shown) {
      if (placed.has(session) || pointer.fading !== null) continue;
      if (!pointer.layer.view.shown()) {
        takeOut(session);
        continue;
      }
      pointer.fading = 0;
      pointer.element.classList.add("is-leaving");
    }
    keepGoing();
  }

  function takeOut(session: string): void {
    shown.get(session)?.element.remove();
    shown.delete(session);
  }

  function empty(): void {
    for (const session of shown.keys()) takeOut(session);
    keepGoing();
  }

  /** Neither sheet says when it is zoomed or scrolled, so each frame looks, for as long as there is a pointer to see. */
  function keepGoing(): void {
    if ([...shown.values()].some(({ layer }) => layer.view.shown())) {
      frame ??= requestAnimationFrame(step);
      return;
    }
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    last = null;
  }

  function step(now: number): void {
    frame = null;
    const passed = last === null ? 0 : now - last;
    last = now;
    const share = still?.matches ? 1 : 1 - Math.exp(-passed / LAG);
    for (const [session, pointer] of shown) {
      if (!pointer.layer.view.shown()) continue;
      if (pointer.fading !== null) pointer.fading += passed;
      if (pointer.fading !== null && pointer.fading >= FADE) takeOut(session);
      else move(pointer, share);
    }
    keepGoing();
  }

  /** Those on a sheet that was not shown are where they were when it went away. */
  const offView = onViewModeChange(() => {
    for (const [session, pointer] of shown) {
      if (pointer.fading === null) move(pointer, 1);
      else takeOut(session);
    }
    keepGoing();
  });

  return {
    setPeople,
    clear: () => {
      people = [];
      empty();
    },
    show: (on) => {
      wanted = on;
      if (on) setPeople(people);
      else empty();
    },
    destroy: () => {
      wanted = false;
      offView();
      empty();
      for (const { element } of layers.values()) element.remove();
    },
  };
}
