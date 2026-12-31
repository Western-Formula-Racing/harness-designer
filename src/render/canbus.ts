/**
 * The picture of a CAN bus: the trunk from left to right, and under each splice
 * or connector what hangs from it. It is a diagram, so nothing in it is to scale.
 *
 * It is drawn in a window of the application and not on the sheet, so its
 * colours are those of the theme, given by class in `app.css`.
 */
import type { BusLeg, BusPart, BusPlace, BusStop } from "@/core/canbus";
import type { CanConductor } from "@/core/cansplice";
import { colorsOf } from "@/core/colors";
import { formatLengthMm } from "@/core/length";
import type { Point } from "@/core/types";
import type { Translate } from "@/i18n";
import { el, ellipsize, text, textWidth } from "./svg";
import { UNKNOWN_WIRE } from "./wires";

/** Half the distance between the H and the L wire. */
const APART = 7;
const BOX_H = 44;
const SPLICE_W = 46;
/** From the middle of one level to the middle of the next. */
const LEVEL = 132;
/** The least there is between two boxes, which is where a leg says its length. */
const GAP = 84;
const MARGIN = 16;
const NAME = 12.5;
const SMALL = 11;
const NAME_MAX = 150;

const SIDES: readonly [CanConductor, number][] = [
  ["H", -APART],
  ["L", APART],
];

const isJoint = (place: BusPlace): boolean => place.kind !== "connector";
const nameOf = (place: BusPlace): string => ellipsize(place.names.join(" + "), NAME, NAME_MAX, true);

function pinsOf(place: BusPlace): string {
  const side = (c: CanConductor): string[] =>
    place.pins[c].length ? [`${c} ${place.pins[c].join(", ")}`] : [];
  return ellipsize([...side("H"), ...side("L")].join("  ·  "), SMALL, NAME_MAX);
}

const boxWidth = (place: BusPlace): number =>
  isJoint(place)
    ? SPLICE_W
    : Math.max(70, 20 + Math.max(textWidth(nameOf(place), NAME, true), textWidth(pinsOf(place), SMALL)));

/**
 * How long a leg is. H and L that are cut to different lengths are two lengths,
 * and each is said to be the one of its own wire.
 */
export function legLength(leg: BusLeg, t: Translate): string {
  if (leg.mated) return t("canBus.mated");
  if (leg.lengthMm !== null) return formatLengthMm(leg.lengthMm) || "0 mm";
  const wires = SIDES.flatMap(([side]) => {
    const wire = leg.wires[side];
    return wire ? [{ side, mm: wire.lengthMm }] : [];
  });
  if (wires.every(({ mm }) => mm === null)) return t("canBus.noLength");
  const text = (mm: number | null): string =>
    mm === null ? t("canBus.noLength") : formatLengthMm(mm) || "0 mm";
  return wires.map(({ side, mm }) => `${side} ${text(mm)}`).join(", ");
}

/** What a leg says beside its wires: how long it is, and the cable it is in. */
function legText(leg: BusLeg, t: Translate): { lines: string[]; unknown: boolean } {
  if (leg.mated) return { lines: [legLength(leg, t)], unknown: false };
  const cables = [...new Set([leg.wires.H?.cable, leg.wires.L?.cable].filter(Boolean))].join(", ");
  return {
    lines: [legLength(leg, t), ...(cables ? [ellipsize(cables, SMALL, NAME_MAX)] : [])],
    unknown: leg.lengthMm === null,
  };
}
const legWidth = (leg: BusLeg | null, t: Translate): number =>
  leg ? Math.max(...legText(leg, t).lines.map((l) => textWidth(l, SMALL))) : 0;

/** A stop with its place on the picture. */
interface Spot {
  stop: BusStop;
  x: number;
  y: number;
  below: Spot[];
}

/** The room a stop takes with all that is under it, to the left and to the right of its middle. */
function room(stop: BusStop, t: Translate): number {
  const own = Math.max(
    boxWidth(stop.place),
    textWidth(nameOf(stop.place), NAME, true),
    // the length of a branch is written to the right of it
    2 * (legWidth(stop.leg, t) + APART + 14),
  );
  const under = stop.branches.reduce((sum, b) => sum + room(b, t), 0) + 20 * (stop.branches.length - 1);
  return Math.max(own, under);
}

function hang(stop: BusStop, x: number, y: number, t: Translate): Spot {
  const widths = stop.branches.map((b) => room(b, t));
  let left = x - (widths.reduce((sum, w) => sum + w, 0) + 20 * (widths.length - 1)) / 2;
  const below = stop.branches.map((branch, i) => {
    const spot = hang(branch, left + widths[i]! / 2, y + LEVEL, t);
    left += widths[i]! + 20;
    return spot;
  });
  return { stop, x, y, below };
}

function layOut(part: BusPart, t: Translate): { spots: Spot[]; width: number; height: number } {
  const spots: Spot[] = [];
  const y = MARGIN + 18 + BOX_H / 2;
  let right = MARGIN;
  for (const [i, stop] of part.trunk.entries()) {
    const half = boxWidth(stop.place) / 2;
    const before = spots.at(-1);
    // the trunk stop itself has its label between the boxes, and only its branches need room under it
    const under = stop.branches.length ? room({ ...stop, leg: null }, t) / 2 : half;
    const gap = Math.max(GAP, legWidth(stop.leg, t) + 24);
    const x = before
      ? Math.max(before.x + boxWidth(before.stop.place) / 2 + gap + half, right + 20 + under)
      : MARGIN + Math.max(half, under);
    spots.push(hang(stop, x, y, t));
    right = x + (i === 0 || stop.branches.length ? Math.max(under, half) : half);
  }
  const all = spots.flatMap(function each(s): Spot[] {
    return [s, ...s.below.flatMap(each)];
  });
  return {
    spots,
    width: right + MARGIN,
    height: Math.max(...all.map((s) => s.y)) + BOX_H / 2 + 22 + MARGIN,
  };
}

function drawLine(points: readonly Point[], leg: BusLeg, conductor: CanConductor, into: Element): void {
  const d = points.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join("");
  const wire = leg.wires[conductor];
  if (!wire) {
    el("path", { d, class: "canbus__missing" }, into);
    return;
  }
  if (leg.mated) {
    el("path", { d, class: "canbus__mated" }, into);
    return;
  }
  const colors = colorsOf(wire.color) ?? [UNKNOWN_WIRE];
  // edged, or a white wire is not there on a white window nor a black one on a dark window
  el("path", { d, class: "canbus__edge" }, into);
  el("path", { d, class: "canbus__wire", stroke: colors[0]! }, into);
  if (colors[1]) el("path", { d, class: "canbus__stripe", stroke: colors[1] }, into);
}

function drawLegText(leg: BusLeg, x: number, y: number, anchor: string, t: Translate, into: Element): void {
  const { lines, unknown } = legText(leg, t);
  const missing = SIDES.filter(([c]) => !leg.wires[c]).map(([c]) => c);
  const above = anchor === "middle";
  lines.forEach((line, i) =>
    text(
      x,
      above ? y + (i ? APART + 17 : -APART - 9) : y + i * 14,
      line,
      {
        "font-size": SMALL,
        "text-anchor": anchor,
        class: unknown && !i ? "canbus__unknown" : "canbus__small",
      },
      into,
    ),
  );
  if (missing.length)
    text(
      x,
      above ? y + APART + 17 + (lines.length - 1) * 14 : y + lines.length * 14,
      t("canBus.missing", { wire: missing.join(", ") }),
      { "font-size": SMALL, "text-anchor": anchor, class: "canbus__fault" },
      into,
    );
}

/** The two wires down to a stop, from the one it hangs from. */
function drawBranch(from: Spot, to: Spot, t: Translate, into: Element): void {
  const leg = to.stop.leg!;
  const top = isJoint(from.stop.place) ? null : from.y + BOX_H / 2;
  const turn = to.y - LEVEL / 2 - 12;
  const side = Math.sign(Math.round(to.x - from.x));
  const joined = isJoint(to.stop.place);
  for (const [c, off] of SIDES) {
    // at a splice each wire starts from its own joint, the H one passing over the L wire of the trunk
    const start = { x: from.x + off, y: top ?? from.y + off };
    const end = { x: to.x + off, y: joined ? to.y + off : to.y };
    const across = turn - off * side;
    const points = side
      ? [start, { x: start.x, y: across }, { x: to.x + off, y: across }, end]
      : [start, end];
    drawLine(points, leg, c, into);
  }
  drawLegText(leg, to.x + APART + 10, turn + APART + 18, "start", t, into);
}

function drawPlace(
  { stop, x, y, below }: Spot,
  onTrunk: boolean,
  t: Translate,
  into: Element,
  onPick: ((place: BusPlace) => void) | undefined,
): void {
  const { place } = stop;
  const joint = isJoint(place);
  const w = boxWidth(place);
  const name = place.names.join(" + ");
  const pick = place.nodes.length ? onPick : undefined;
  const g = el(
    "g",
    {
      class: `canbus__place canbus__place--${joint ? "splice" : "connector"}${pick ? " is-live" : ""}`,
      "data-place": place.id,
      ...(pick ? { tabindex: 0, role: "button", "aria-label": t("canBus.show", { name }) } : {}),
    },
    into,
  );
  if (pick) {
    g.dataset["tip"] = t("canBus.show", { name });
    g.addEventListener("click", () => pick(place));
    g.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      pick(place);
    });
  }
  el(
    "rect",
    {
      x: x - w / 2,
      y: y - BOX_H / 2,
      width: w,
      height: BOX_H,
      rx: joint ? BOX_H / 2 : 8,
      class: "canbus__box",
    },
    g,
  );
  if (!joint) {
    const pins = pinsOf(place);
    text(x, y + (pins ? -3 : 4), nameOf(place), nameStyle, g);
    if (pins) text(x, y + 13, pins, { ...smallStyle }, g);
    return;
  }
  for (const [, off] of SIDES) {
    // H and L are two joints, side by side where something hangs from them
    const dx = below.length || !onTrunk ? off : 0;
    el("circle", { cx: x + dx, cy: y + off, r: 4, class: "canbus__joint" }, g);
  }
  // under one at the end of a branch, above any other, clear of the wires either way
  text(
    x,
    onTrunk ? y - BOX_H / 2 - 7 : below.length ? y + 4 : y + BOX_H / 2 + 15,
    nameOf(place),
    {
      ...nameStyle,
      ...(!onTrunk && below.length ? { x: x - w / 2 - 6, "text-anchor": "end" } : {}),
    },
    g,
  );
}
const nameStyle = { "font-size": NAME, "font-weight": 600, "text-anchor": "middle", class: "canbus__name" };
const smallStyle = { "font-size": SMALL, "text-anchor": "middle", class: "canbus__small" };

/** Draws one part of a bus. `onPick` is told which place was clicked. */
export function drawBus(part: BusPart, t: Translate, onPick?: (place: BusPlace) => void): SVGSVGElement {
  const { spots, width, height } = layOut(part, t);
  const svg = el("svg", { viewBox: `0 0 ${width} ${height}`, class: "canbus__picture" });
  svg.style.width = `${Math.round(width)}px`;
  // smaller than this it cannot be read, and is scrolled instead
  svg.style.minWidth = `${Math.round(width * 0.7)}px`;
  // the wires go under the boxes, so that they are seen to end at them
  const wires = el("g", {}, svg);
  const boxes = el("g", {}, svg);
  for (const [i, spot] of spots.entries()) {
    const before = spots[i - 1];
    const { leg } = spot.stop;
    if (!before || !leg) continue;
    for (const [c, off] of SIDES)
      drawLine(
        [
          { x: before.x, y: spot.y + off },
          { x: spot.x, y: spot.y + off },
        ],
        leg,
        c,
        wires,
      );
    const from = before.x + boxWidth(before.stop.place) / 2;
    const to = spot.x - boxWidth(spot.stop.place) / 2;
    drawLegText(leg, (from + to) / 2, spot.y, "middle", t, wires);
  }
  const down = (spot: Spot, onTrunk: boolean): void => {
    for (const next of spot.below) {
      drawBranch(spot, next, t, wires);
      down(next, false);
    }
    drawPlace(spot, onTrunk, t, boxes, onPick);
  };
  for (const spot of spots) down(spot, true);
  return svg;
}
