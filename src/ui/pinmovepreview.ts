/** What dropping a pin here would move, on its connector and on the one plugged into it. */
import type { PinMovePlan, PinShift } from "@/core/movepin";
import type { Translate } from "@/i18n";

/** The preview cannot be scrolled, so a longer list leaves out its middle. */
const MAX_ROWS = 8;
const MAX_LISTED = 6;

export function drawMovePreview(host: HTMLElement, plan: PinMovePlan, t: Translate): void {
  const add = (parent: HTMLElement, tag: string, className: string, text = ""): HTMLElement => {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  const nameOf = ({ name, shields, from }: PinShift): string =>
    name ||
    shields.map((cable) => t("pindrag.shield", { name: cable })).join(" + ") ||
    t("connector.pin", { pin: from });
  const listed = (items: string[]): string =>
    items.slice(0, MAX_LISTED).join(", ") + (items.length > MAX_LISTED ? "…" : "");

  const list = (heading: string, shifts: PinShift[]): void => {
    add(host, "div", "pindrag__heading", heading);
    const rows = add(host, "ul", "pindrag__list");
    const row = (shift: PinShift): void => {
      const item = add(rows, "li", "pindrag__row");
      add(item, "span", "pindrag__name", nameOf(shift));
      add(item, "span", "pindrag__pins", `${shift.from} → ${shift.to}`);
    };
    const hidden = shifts.length > MAX_ROWS ? shifts.length - MAX_ROWS + 1 : 0;
    const before = hidden ? MAX_ROWS - 2 : shifts.length;
    shifts.slice(0, before).forEach(row);
    if (hidden) {
      add(rows, "li", "pindrag__more", t("pindrag.more", { n: hidden }));
      shifts.slice(before + hidden).forEach(row);
    }
  };

  host.replaceChildren();
  const [first, ...others] = plan.shifts;
  if (first) {
    const { from, to } = first;
    add(host, "div", "pindrag__title", t("pindrag.move", { name: nameOf(first), from, to }));
  }
  if (others.length) list(t("pindrag.others"), others);
  const { mate } = plan;
  if (mate?.missing.length) {
    const warning = add(host, "div", "pindrag__warning");
    add(warning, "div", "", t("pindrag.mateStays", { mate: mate.name, pins: listed(mate.missing) }));
    const { filled = [], clashes = [] } = mate.stays ?? {};
    const nets = listed(filled.map(({ connector, pin, net }) => `${connector}.${pin} ${net}`));
    if (nets) add(warning, "div", "", t("pindrag.mateFills", { nets }));
    if (clashes.length)
      add(warning, "div", "", t("pindrag.mateClashes", { mate: mate.name, pins: listed(clashes) }));
  } else if (mate?.shifts.length) list(t("pindrag.mateMoves", { mate: mate.name }), mate.shifts);
}
