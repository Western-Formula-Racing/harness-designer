/** The window that shows a whole CAN bus, and where the menus offer it. */
import {
  busesAt,
  busLegs,
  canBuses,
  measureBus,
  busStops,
  type BusLeg,
  type BusPart,
  type CanBus,
} from "@/core/canbus";
import type { CanConductor } from "@/core/cansplice";
import { formatLengthMm } from "@/core/length";
import { netKey } from "@/core/netgraph";
import { drawBus } from "@/render/canbus";
import { swatch } from "./colorpicker";
import { line, select } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";
import { div, words } from "./moduleWindow";
import { setViewMode, showsBoard } from "./viewmode";
import type { AppContext } from "@/app/context";

const titleOf = (bus: CanBus): string => `${bus.names.H} / ${bus.names.L}`;

const itemsFor = (app: AppContext, buses: readonly CanBus[]): MenuItem[] =>
  buses.map((bus) => ({
    label: app.t("menu.canBus", { name: titleOf(bus) }),
    run: () => openCanBus(app, bus.key),
  }));

/** One entry for each bus that reaches a node, or runs through a branch. */
export const canBusItems = (app: AppContext, id: string): MenuItem[] =>
  itemsFor(app, busesAt(canBuses(app.doc), id));

const onNet = (app: AppContext, net: string): CanBus[] =>
  canBuses(app.doc).filter((bus) => bus.nets.has(netKey(net)));

/** The same for a net, and none for one that is not of a CAN bus. */
export const canBusItemsOfNet = (app: AppContext, net: string): MenuItem[] => itemsFor(app, onNet(app, net));

/** Opens the bus a net is of. */
export function openCanBusOfNet(app: AppContext, net: string): void {
  const [bus] = onNet(app, net);
  if (bus) openCanBus(app, bus.key);
  else app.toast.show(app.t("toast.noCanBus"));
}

/** Opens the window on a bus, or on the first of the drawing. */
export function openCanBus(app: AppContext, key?: string): void {
  const { t } = app;
  const buses = canBuses(app.doc);
  let bus = buses.find((b) => b.key === key) ?? buses[0];
  if (!bus) {
    app.toast.show(t("toast.noCanBus"));
    return;
  }
  let picked = "";
  void openDialog<boolean>({
    title: t("canBus.title"),
    className: "dialog--canbus",
    confirmLabel: t("canBus.close"),
    fillBody: (body, close) => {
      body.classList.add("nets");
      const content = div("canbus");
      const show = (next: CanBus): void => {
        bus = next;
        content.replaceChildren(
          ...render(app, next, (node) => {
            picked = node;
            close();
          }),
        );
      };
      if (buses.length > 1)
        body.append(
          line(
            t("canBus.which"),
            select(
              buses.map((b) => ({ value: b.key, label: titleOf(b) })),
              bus!.key,
              t("canBus.which"),
              (value) => show(buses.find((b) => b.key === value)!),
            ),
          ),
        );
      else body.append(words("p", "canbus__which", titleOf(bus!)));
      body.append(content);
      show(bus!);
      return null;
    },
    confirmValue: () => true,
    cancelValue: () => false,
  }).then(() => {
    if (picked) reveal(app, picked);
  });
}

/** Selects what was clicked, in the middle of the sheet. */
function reveal(app: AppContext, id: string): void {
  const selection = { type: "node", id } as const;
  app.store.select(selection);
  if (!showsBoard()) setViewMode("split");
  requestAnimationFrame(() => {
    const box = app.renderer.entityBBox(selection);
    if (box) app.renderer.centerOn(box);
  });
}

function render(app: AppContext, bus: CanBus, onPick: (node: string) => void): HTMLElement[] {
  const { t } = app;
  const out: HTMLElement[] = [];
  if (bus.parts.length > 1) out.push(words("p", "canbus__warn", t("canBus.parts", { n: bus.parts.length })));
  for (const part of bus.parts) {
    const picture = div(
      "canbus__scroll",
      drawBus(part, t, (place) => onPick(place.nodes[0]!)),
    );
    out.push(words("p", "small", summary(app, part)), picture);
    if (part.rings.length)
      out.push(
        words(
          "p",
          "canbus__warn",
          t("canBus.ring", { list: part.rings.map((leg) => `${leg.a} – ${leg.b}`).join(", ") }),
        ),
      );
  }
  if (bus.loose.length)
    out.push(words("p", "canbus__warn", t("canBus.loose", { list: bus.loose.join(", ") })));
  if (bus.parts.length) out.push(wireTable(app, bus));
  return out;
}

/** What there is on the bus, and how long it is. */
function summary({ t }: AppContext, part: BusPart): string {
  const { trunkMm, stub, stubUnknown } = measureBus(part);
  const text = [
    t("canBus.trunk", { len: trunkMm === null ? t("canBus.unknown") : formatLengthMm(trunkMm) || "0 mm" }),
  ];
  if (stub) text.push(t("canBus.stub", { name: stub.name, len: formatLengthMm(stub.mm) || "0 mm" }));
  if (stubUnknown) text.push(t("canBus.stubUnknown"));
  return text.join(" · ");
}

/** Every leg, with the pins each wire goes between: what is read while crimping. */
function wireTable(app: AppContext, bus: CanBus): HTMLElement {
  const { t } = app;
  const table = document.createElement("table");
  table.className = "canbus__table";
  const head = table.createTHead().insertRow();
  for (const label of [
    t("canBus.from"),
    t("canBus.to"),
    bus.names.H,
    bus.names.L,
    t("table.head.cable"),
    t("canBus.length"),
  ]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = label;
    head.append(th);
  }
  const names = new Map(bus.parts.flatMap(busStops).map(({ place }) => [place.id, place.names.join(" + ")]));
  const body = table.createTBody();
  for (const leg of bus.parts.flatMap(busLegs)) {
    const row = body.insertRow();
    row.insertCell().textContent = names.get(leg.a) ?? leg.a;
    row.insertCell().textContent = names.get(leg.b) ?? leg.b;
    for (const c of ["H", "L"] as const) row.insertCell().append(...wireCell(app, leg, c));
    row.insertCell().textContent = [
      ...new Set([leg.wires.H?.cable, leg.wires.L?.cable].filter(Boolean)),
    ].join(", ");
    row.insertCell().textContent = leg.mated
      ? t("canBus.mated")
      : leg.lengthMm === null
        ? t("canBus.noLength")
        : formatLengthMm(leg.lengthMm) || "0 mm";
  }
  return div("canbus__scroll", table);
}

function wireCell({ t }: AppContext, leg: BusLeg, conductor: CanConductor): Node[] {
  const wire = leg.wires[conductor];
  if (!wire) return [words("span", "canbus__warn", t("canBus.missing", { wire: conductor }))];
  const ends = document.createTextNode(` ${wire.from} → ${wire.to}`);
  return leg.mated ? [ends] : [swatch(wire.color, 18, 10), ends];
}
