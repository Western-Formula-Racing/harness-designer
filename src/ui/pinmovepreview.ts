/** What dropping a pin here would move, on its connector and on the one plugged into it. */
import type { PinMovePlan, PinShift } from "@/core/movepin";
import type { Translate } from "@/i18n";

/** Room for a net name of the usual length; a longer one wraps. */
const COLUMN_PX = 170;
const COLUMN_GAP_PX = 28;
/** What the preview has round its columns: its padding and border, and the margin of the screen. */
const FRAME_PX = 36;
/** A list longer than this goes in columns even where one would fit. */
const COLUMN_ROWS = 12;
/** How many pins, or nets, are named where there is no room or time for all. */
const FEW = 6;

interface Layout {
  columns: number;
  /** the most rows a list may have, the one that counts what is left out included */
  rows: number;
}

interface Section {
  heading: string;
  shifts: PinShift[];
}

function nameOf({ name, wires, shields, from }: PinShift, t: Translate): string {
  const parts = shields.map((cable) => t("pindrag.shield", { name: cable }));
  if (name) parts.unshift(wires.length ? `${name} (${wires.join(", ")})` : name);
  return parts.join(" + ") || t("connector.pin", { pin: from });
}

function titleOf([first]: PinShift[], t: Translate): string {
  return first ? t("pindrag.move", { name: nameOf(first, t), from: first.from, to: first.to }) : "";
}

/** The pins that move along with the one that is dragged. */
function sectionsOf({ shifts, mate }: PinMovePlan, t: Translate): Section[] {
  return [
    { heading: t("pindrag.others"), shifts: shifts.slice(1) },
    { heading: t("pindrag.mateMoves", { mate: mate?.name ?? "" }), shifts: mate?.shifts ?? [] },
  ].filter((section) => section.shifts.length);
}

/** What there is to know about a mate that stays, naming at most so many of each. */
function warningsOf({ mate }: PinMovePlan, t: Translate, most: number): string[] {
  if (!mate?.missing.length) return [];
  const listed = (items: string[]): string =>
    items.slice(0, most).join(", ") + (items.length > most ? "…" : "");
  const { filled = [], clashes = [] } = mate.stays ?? {};
  const nets = filled.map(({ connector, pin, net }) => `${connector}.${pin} ${net}`);
  return [
    t("pindrag.mateStays", { mate: mate.name, pins: listed(mate.missing) }),
    ...(nets.length ? [t("pindrag.mateFills", { nets: listed(nets) })] : []),
    ...(clashes.length ? [t("pindrag.mateClashes", { mate: mate.name, pins: listed(clashes) })] : []),
  ];
}

export function drawMovePreview(
  host: HTMLElement,
  plan: PinMovePlan,
  t: Translate,
  { columns, rows }: Layout = { columns: 1, rows: Infinity },
): void {
  const add = (parent: HTMLElement, tag: string, className: string, text = ""): HTMLElement => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  };

  host.replaceChildren();
  host.classList.toggle("is-wide", columns > 1);
  const title = titleOf(plan.shifts, t);
  if (title) add(host, "div", "pindrag__title", title);
  for (const { heading, shifts } of sectionsOf(plan, t)) {
    add(host, "div", "pindrag__heading", heading);
    const list = add(host, "ul", "pindrag__list");
    const used = Math.min(shifts.length, columns);
    if (used > 1) {
      list.style.columnCount = String(used);
      list.style.columnGap = `${COLUMN_GAP_PX}px`;
      list.style.width = `${used * (COLUMN_PX + COLUMN_GAP_PX) - COLUMN_GAP_PX}px`;
    }
    const row = (shift: PinShift): void => {
      const item = add(list, "li", "pindrag__row");
      add(item, "span", "pindrag__name", nameOf(shift, t));
      add(item, "span", "pindrag__pins", `${shift.from} → ${shift.to}`);
    };
    // the middle is what is left out: the target and the last pin that moves are at the ends
    const hidden = shifts.length > rows ? shifts.length - rows + 1 : 0;
    const before = hidden ? Math.max(0, rows - 2) : shifts.length;
    shifts.slice(0, before).forEach(row);
    if (hidden) add(list, "li", "pindrag__more", t("pindrag.more", { n: hidden }));
    shifts.slice(before + hidden).forEach(row);
  }
  const warnings = warningsOf(plan, t, rows === Infinity ? Infinity : FEW);
  if (warnings.length) {
    const box = add(host, "div", "pindrag__warning");
    for (const text of warnings) add(box, "div", "", text);
  }
}

export const columnsThatFit = (screen: number): number =>
  Math.max(1, Math.floor((screen - FRAME_PX + COLUMN_GAP_PX) / (COLUMN_PX + COLUMN_GAP_PX)));

/**
 * Draws everything that moves, in as many columns as it takes. Nobody can scroll
 * while dragging, so rows are left out only when no number of columns will do.
 */
export function fitMovePreview(
  host: HTMLElement,
  plan: PinMovePlan,
  t: Translate,
  most: number,
  fits: () => boolean,
): void {
  const longest = Math.max(1, ...sectionsOf(plan, t).map(({ shifts }) => shifts.length));
  for (let columns = Math.min(most, Math.ceil(longest / COLUMN_ROWS)); columns <= most; columns++) {
    drawMovePreview(host, plan, t, { columns, rows: Infinity });
    if (fits()) return;
  }
  let [rows, tooMany] = [1, longest + 1];
  while (tooMany - rows > 1) {
    const middle = Math.floor((rows + tooMany) / 2);
    drawMovePreview(host, plan, t, { columns: most, rows: middle });
    if (fits()) rows = middle;
    else tooMany = middle;
  }
  drawMovePreview(host, plan, t, { columns: most, rows });
}

/** The same for a screen reader, which reads a long list out in full: it is given the number of pins. */
export function spokenMove(plan: PinMovePlan, t: Translate): string {
  const sections = sectionsOf(plan, t).map(({ heading, shifts }) => {
    const pins = shifts.map((shift) => `${nameOf(shift, t)} ${shift.from} → ${shift.to}`);
    return `${heading}: ${pins.length > FEW ? t("pindrag.pins", { n: pins.length }) : pins.join(", ")}`;
  });
  return [titleOf(plan.shifts, t), ...sections, ...warningsOf(plan, t, FEW)].filter(Boolean).join(". ");
}
