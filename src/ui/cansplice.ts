/**
 * A CAN splice as one thing on the bus: put on the line, told how far along it is
 * and how long its stub is, and joined to a connector by dragging or by name.
 */
import type { AppContext } from "@/app/context";
import { segmentPath } from "@/core/branchpath";
import { busOfSplice, canBuses, canPins, type CanBus, type CanNode, type CanPoint } from "@/core/canbus";
import { pointOnBus, type CanPlan } from "@/core/canpoints";
import { findNode, findSegment, findTable, isCanSplice, nodeForTable, segmentsOf } from "@/core/doc";
import { projectPolyline } from "@/core/geometry";
import { parseLengthMm } from "@/core/length";
import { findModule } from "@/core/modules";
import type { Point, Selection } from "@/core/types";
import { joinable, nameOf, openPlan, saveBus } from "./canbus";
import { datalist, select } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";

/** What the card of a splice is about: one of the splices of a bus, there or to be made. */
interface Card {
  bus: CanBus;
  index: number;
  point: CanPoint;
  total: string;
  /** the buses it can be put on instead, when it is to be made and nobody pointed at one */
  buses?: readonly CanBus[];
}

const emptyNode = (stub = ""): CanNode => ({ connector: "", pins: { H: "", L: "" }, stub });

/** One entry for each CAN bus that can be spliced where a branch was clicked. */
export function canSpliceItems(app: AppContext, segmentId: string, world: Point): MenuItem[] {
  const segment = findSegment(app.doc, segmentId);
  const path = segment && segmentPath(app.doc, segment);
  if (!path) return [];
  return itemsAt(app, [{ segment: segmentId, share: projectPolyline(path, world) }]);
}

/** The same at a junction of the bundle, which is where a bus is often spliced. */
export const canJunctionItems = (app: AppContext, nodeId: string): MenuItem[] =>
  itemsAt(
    app,
    segmentsOf(app.doc, nodeId).map((s) => ({ segment: s.id, share: s.a === nodeId ? 0 : 1 })),
  );

/** The branches of a junction are of the same bus, which is offered once. */
function itemsAt(app: AppContext, spots: readonly NonNullable<CanPoint["spot"]>[]): MenuItem[] {
  const found = canBuses(app.doc).flatMap((bus) => {
    const place = spots.map((spot) => pointOnBus(app.doc, bus, spot)).find((p) => p !== null);
    return place ? [{ bus, ...place }] : [];
  });
  return found.map((place) => ({
    label: found.length === 1 ? app.t("menu.canSplice") : app.t("menu.canSpliceOf", nameOf(place.bus)),
    run: () => void cardFlow(app, { ...place, total: place.bus.total }),
  }));
}

const atEnd = (bus: CanBus): Card => ({
  bus,
  index: bus.points.length,
  point: { at: "", nodes: [] },
  total: bus.total,
});

/** Puts a splice on a bus with no place pointed at: how far along it is says where it goes. */
export function insertCanSplice(app: AppContext): void {
  const buses = canBuses(app.doc);
  if (buses[0]) void cardFlow(app, { ...atEnd(buses[0]), buses });
  else app.toast.error(app.t("toast.canNone"));
}

function cardOf(app: AppContext, spliceId: string): Card | null {
  const bus = busOfSplice(app.doc, spliceId);
  const index = bus?.points.findIndex((p) => p.splice === spliceId) ?? -1;
  const point = bus?.points[index];
  if (bus && point) return { bus, index, point, total: bus.total };
  app.toast.error(app.t("toast.can.gone"));
  return null;
}

/** Opens the card of a splice that is there. */
export function openCanSplice(app: AppContext, spliceId: string): void {
  const card = cardOf(app, spliceId);
  if (card) void cardFlow(app, card);
}

/** The connectors that what a stub was let go of over stands for. */
function connectorsOf(app: AppContext, over: Selection): string[] {
  const { doc } = app;
  const table = over.type === "table" ? findTable(doc, over.id) : undefined;
  const nodes =
    over.type === "module"
      ? (findModule(doc, over.id)?.sockets.map((s) => findNode(doc, s.node ?? "")) ?? [])
      : [over.type === "node" ? findNode(doc, over.id) : table && nodeForTable(doc, table)];
  return nodes.flatMap((n) => (n?.kind === "connector" && !isCanSplice(n) && n.name.trim()) || []);
}

/**
 * Joins a splice to what its handle was let go of over, in place of what it went
 * to, with the stub as long as it was. When it cannot be told which pins that
 * takes, the card asks.
 */
export function joinCanSplice(app: AppContext, spliceId: string, over: Selection): void {
  const table = over.type === "table" ? findTable(app.doc, over.id) : undefined;
  if (over.id === spliceId || (table && nodeForTable(app.doc, table)?.id === spliceId)) {
    openCanSplice(app, spliceId);
    return;
  }
  const names = connectorsOf(app, over);
  if (!names.length) {
    app.toast.error(app.t("toast.canJoin.where"));
    return;
  }
  const card = cardOf(app, spliceId);
  if (!card) return;
  const { bus, point } = card;
  const on = new Set([...bus.ends, ...bus.points.flatMap((p) => p.nodes.map((n) => n.connector))]);
  const others = names.filter((name) => !on.has(name));
  if (!others.length) {
    app.toast.error(app.t("toast.canJoin.on", { name: names[0]! }));
    return;
  }
  const [was, ...rest] = point.nodes;
  const nodes = others.map((connector): CanNode => {
    const { H = "", L = "" } = canPins(app.doc, connector);
    return { connector, pins: { H, L }, stub: was?.stub ?? point.stub ?? "" };
  });
  const ready = nodes.filter(({ pins }) => pins.H && pins.L);
  const joined: Card = { ...card, point: { ...point, nodes: [(ready[0] ?? nodes[0])!, ...rest] } };
  // a module with two connectors that would do is a choice, and not one to make for somebody
  if (ready.length !== 1 || !finish(app, joined)) void cardFlow(app, joined);
}

/** The whole bus with what the card says, or without its splice. */
const planOf = ({ bus, index, point, total }: Card, keep = true): CanPlan => ({
  total,
  points: [
    ...bus.points.slice(0, index),
    ...(keep ? [point] : []),
    ...bus.points.slice(index + (point.splice ? 1 : 0)),
  ],
});

/** Does what the card says, and leaves the splice selected so that its handle is there to be dragged. */
function finish(app: AppContext, card: Card): boolean {
  const result = saveBus(app, card.bus, planOf(card));
  if (!result.ok) return false;
  const { splice, nodes } = card.point;
  const made = result.splices[0];
  const id = splice ?? app.doc.nodes.find((n) => isCanSplice(n) && n.name.trim() === made)?.id;
  if (id) app.store.select({ type: "node", id });
  const name = nodes[0]?.connector;
  app.toast.show(name ? app.t("toast.canJoin.done", { name }) : app.t("toast.canJoin.next"));
  return true;
}

type Answer = { then: "save" | "remove" | "all"; card: Card } | { then: "bus"; bus: CanBus };

async function cardFlow(app: AppContext, start: Card): Promise<void> {
  let card = start;
  for (;;) {
    const answer = await form(app, card);
    if (!answer) return;
    if (answer.then === "bus") {
      card = { ...atEnd(answer.bus), point: card.point, buses: card.buses ?? [] };
      continue;
    }
    card = answer.card;
    if (answer.then === "all") {
      openPlan(app, card.bus, planOf(card), card.index);
      return;
    }
    if (answer.then === "remove") {
      if (saveBus(app, card.bus, planOf(card, false)).ok) app.toast.show(app.t("toast.canJoin.removed"));
      return;
    }
    if (finish(app, card)) return;
  }
}

function form(app: AppContext, card: Card): Promise<Answer | null> {
  const { t } = app;
  const { bus, point, buses = [] } = card;
  const [first, ...rest] = point.nodes;
  const node: CanNode = first ? { ...first, pins: { ...first.pins } } : emptyNode(point.stub);
  const draft = { at: point.at, total: card.total };
  let other: CanBus | undefined;

  const written = (): Card => {
    const connector = node.connector.trim();
    const pins = { H: node.pins.H.trim(), L: node.pins.L.trim() };
    const nodes = [...(connector ? [{ ...node, connector, pins }] : []), ...rest];
    return { ...card, total: draft.total, point: { ...point, at: draft.at, nodes, stub: node.stub } };
  };
  const answer = (then: "save" | "remove" | "all") => (): Answer =>
    other ? { then: "bus", bus: other } : { then, card: written() };

  return openDialog<Answer | (() => Answer) | null>({
    title: t("dialog.canSplice.title", nameOf(bus)),
    confirmLabel: t("dialog.canPoints.confirm"),
    cancelLabel: t("dialog.cancel"),
    className: "dialog--cansplice",
    extra: [
      ...(point.splice ? [{ label: t("dialog.canSplice.remove"), value: answer("remove") }] : []),
      { label: t("dialog.canSplice.all"), value: answer("all") },
    ],
    fillBody: (body, submit) => {
      const field = (label: string, value: string, change: (value: string) => void): HTMLInputElement => {
        const row = document.createElement("label");
        row.className = "cansplice__field nets";
        const input = document.createElement("input");
        input.type = "text";
        input.autocomplete = "off";
        input.value = value;
        input.addEventListener("input", () => change(input.value));
        row.append(label, input);
        body.append(row);
        return input;
      };
      if (buses.length > 1) {
        const pick = select(
          buses.map((b, i) => ({ value: String(i), label: b.ends.join(" – ") })),
          String(buses.indexOf(bus)),
          t("cmd.can"),
          (value) => {
            other = buses[Number(value)];
            submit();
          },
        );
        const choice = document.createElement("div");
        choice.className = "nets";
        choice.append(pick);
        body.append(choice);
      }
      const at = field(t("dialog.canSplice.at", { name: bus.ends[0] }), draft.at, (v) => (draft.at = v));
      field(t("dialog.canSplice.stub"), node.stub, (v) => (node.stub = v));
      const to = field(t("dialog.canSplice.to"), node.connector, (v) => (node.connector = v));
      to.setAttribute("list", "can-splice-connectors");
      to.placeholder = t("dialog.canSplice.later");
      const pins = {
        H: field(t("dialog.canPoints.high"), node.pins.H, (v) => (node.pins.H = v)),
        L: field(t("dialog.canPoints.low"), node.pins.L, (v) => (node.pins.L = v)),
      };
      const making = document.createElement("p");
      making.className = "small canbus__new";
      const drawn = new Set(app.doc.nodes.map((n) => n.name.trim()));
      const tell = (): void => {
        const name = node.connector.trim();
        making.hidden = !name || drawn.has(name);
        making.textContent = making.hidden ? "" : t("dialog.canPoints.new", { list: name });
      };
      const was = { connector: node.connector, pins: { ...node.pins } };
      to.addEventListener("input", tell);
      to.addEventListener("change", () => {
        const name = to.value.trim();
        // pins of the connector that was here say nothing about another one
        const free = name === was.connector ? was.pins : canPins(app.doc, name);
        for (const c of ["H", "L"] as const) pins[c].value = node.pins[c] = free[c] ?? "";
      });
      // how long the bus is matters once: when nobody has said, or the splice would be past its end
      const [far, whole] = [parseLengthMm(draft.at), parseLengthMm(draft.total)];
      if (whole === null || (far !== null && far >= whole))
        field(t("dialog.canPoints.total", nameOf(bus)), draft.total, (v) => (draft.total = v));
      tell();
      body.append(making, datalist("can-splice-connectors", joinable(app)));
      return at;
    },
    confirmValue: answer("save"),
    cancelValue: () => null,
  }).then((given) => (typeof given === "function" ? given() : given));
}
