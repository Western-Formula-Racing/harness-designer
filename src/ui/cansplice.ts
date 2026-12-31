/**
 * A splice as one thing on a line, which is a CAN bus or any other wire: put on
 * it, told how far along it is and how long its stubs are, and joined to
 * connectors by dragging or by name.
 */
import type { AppContext } from "@/app/context";
import { segmentPath } from "@/core/branchpath";
import {
  allLines,
  busOfSplice,
  conductorsOf,
  eachOf,
  freePins,
  isPair,
  type CanBus,
  type CanNode,
  type CanPoint,
} from "@/core/canbus";
import { pointOnBus, type CanPlan } from "@/core/canpoints";
import { canBeOnLine, putOnLine } from "@/core/cansplice";
import {
  cloneDoc,
  findNode,
  findSegment,
  findTable,
  isLineSplice,
  isSpliceNode,
  nodeForTable,
  segmentsOf,
} from "@/core/doc";
import { projectPolyline } from "@/core/geometry";
import { parseLengthMm } from "@/core/length";
import { findModule } from "@/core/modules";
import type { HarnessDoc, Point, Selection } from "@/core/types";
import {
  emptyNode,
  joinable,
  lineLabel,
  nameOf,
  namedNodes,
  nodeFields,
  nodeHeads,
  openPlan,
  saveBus,
  type FieldMaker,
} from "./canbus";
import { datalist, iconButton, select, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";

/** What the card of a splice is about: one of the splices of a line, there or to be made. */
interface Card {
  bus: CanBus;
  index: number;
  point: CanPoint;
  total: string;
  /** the lines it can be put on instead, when it is to be made */
  choices?: readonly Card[];
  /** makes the line of a plain splice, which is on none until it is saved */
  first?: (doc: HarnessDoc) => void;
}

type Spot = NonNullable<CanPoint["spot"]>;

/** Entries for putting a splice where a branch was clicked: on its CAN bus, or on any wire in it. */
export function spliceItems(app: AppContext, segmentId: string, world: Point): MenuItem[] {
  const segment = findSegment(app.doc, segmentId);
  const path = segment && segmentPath(app.doc, segment);
  return path ? itemsAt(app, [{ segment: segmentId, share: projectPolyline(path, world) }]) : [];
}

/** The same at a junction of the bundle, which is where a line is often spliced. */
export const junctionSpliceItems = (app: AppContext, nodeId: string): MenuItem[] =>
  itemsAt(
    app,
    segmentsOf(app.doc, nodeId).map((s) => ({ segment: s.id, share: s.a === nodeId ? 0 : 1 })),
  );

/** The branches of a junction are of the same line, which is offered once. */
function itemsAt(app: AppContext, spots: readonly Spot[]): MenuItem[] {
  const lines = spots.flatMap((spot) => allLines(app.doc, spot.segment));
  const cards = [...new Map(lines.map((bus) => [lineLabel(bus), bus])).values()].flatMap((bus): Card[] => {
    const place = spots.map((spot) => pointOnBus(app.doc, bus, spot)).find((p) => p !== null);
    return place ? [{ bus, ...place, total: bus.total }] : [];
  });
  const buses = cards.filter(({ bus }) => isPair(bus));
  const wires = cards.filter(({ bus }) => !isPair(bus));
  // the net that is lit is the one somebody is working on
  const lit = wires.find(({ bus }) => bus.net && bus.net === app.renderer.net?.name) ?? wires[0];
  return [
    ...buses.map((card) => ({
      label: buses.length === 1 ? app.t("menu.canSplice") : app.t("menu.canSpliceOf", nameOf(card.bus)),
      run: () => void cardFlow(app, card),
    })),
    ...(lit
      ? [{ label: app.t("menu.wireSplice"), run: () => void cardFlow(app, { ...lit, choices: wires }) }]
      : []),
  ];
}

/** Puts a splice on a line with no place pointed at: how far along it is says where it goes. */
export function insertSplice(app: AppContext): void {
  const choices = allLines(app.doc).map((bus): Card => ({
    bus,
    index: bus.points.length,
    point: { at: "", nodes: [] },
    total: bus.total,
  }));
  if (choices[0]) void cardFlow(app, { ...choices[0], choices });
  else app.toast.error(app.t("toast.canNone"));
}

/** The card of a splice that is there. A plain one is read as it would be on its line. */
function cardOf(app: AppContext, spliceId: string): Card | null {
  const plain = canBeOnLine(app.doc, findNode(app.doc, spliceId));
  const first = (doc: HarnessDoc): void => void putOnLine(doc, app.t, spliceId);
  let doc = app.doc;
  if (plain) first((doc = cloneDoc(doc)));
  const bus = busOfSplice(doc, spliceId);
  const index = bus?.points.findIndex((p) => p.splice === spliceId) ?? -1;
  const point = bus?.points[index];
  if (bus && point) return { bus, index, point, total: bus.total, ...(plain ? { first } : {}) };
  app.toast.error(app.t("toast.can.gone"));
  return null;
}

/** Whether a node is a splice with a card to open: one on a line, or a plain one that can be. */
export const hasSpliceCard = (doc: HarnessDoc, nodeId: string): boolean => {
  const node = findNode(doc, nodeId);
  return isLineSplice(node) || canBeOnLine(doc, node);
};

/** Opens the card of a splice that is there. */
export function openSplice(app: AppContext, spliceId: string): void {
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
  return nodes.flatMap((n) => (n?.kind === "connector" && !isSpliceNode(n) && n.name.trim()) || []);
}

/**
 * Joins a splice to what its handle was let go of over. On a CAN bus that takes
 * the place of what it went to, with the stub as long as it was, since a bus has
 * one node at a splice; on any other wire it is one more. When it cannot be told
 * which pins that takes, the card asks.
 */
export function joinSplice(app: AppContext, spliceId: string, over: Selection): void {
  const table = over.type === "table" ? findTable(app.doc, over.id) : undefined;
  if (over.id === spliceId || (table && nodeForTable(app.doc, table)?.id === spliceId)) {
    openSplice(app, spliceId);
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
  const conductors = conductorsOf(bus.pins[0]);
  const stub = (isPair(bus) ? point.nodes[0]?.stub : undefined) ?? point.stub ?? "";
  const nodes = names.flatMap((connector): CanNode[] => {
    const free = freePins(app.doc, connector, bus);
    // a wire can go to two pins of one connector, and a bus goes to a device once
    if (on.has(connector) && (isPair(bus) || !conductorsOf(free).length)) return [];
    return [{ connector, pins: eachOf(conductors, (c) => free[c] ?? ""), stub }];
  });
  if (!nodes.length) {
    app.toast.error(app.t("toast.canJoin.on", { name: names[0]! }));
    return;
  }
  const ready = nodes.filter(({ pins }) => Object.values(pins).every(Boolean));
  const added = (ready[0] ?? nodes[0])!;
  const kept = isPair(bus) ? point.nodes.slice(1) : point.nodes;
  const all = isPair(bus) ? [added, ...kept] : [...kept, added];
  const joined: Card = { ...card, point: { ...point, nodes: all } };
  // a module with two connectors that would do is a choice, and not one to make for somebody
  if (ready.length !== 1 || !finish(app, joined, added.connector)) void cardFlow(app, joined);
}

/** The whole line with what the card says, or without its splice. */
const planOf = ({ bus, index, point, total }: Card, keep = true): CanPlan => ({
  total,
  points: [
    ...bus.points.slice(0, index),
    ...(keep ? [point] : []),
    ...bus.points.slice(index + (point.splice ? 1 : 0)),
  ],
});

/** Does what the card says, and leaves the splice selected so that its handle is there to be dragged. */
function finish(app: AppContext, card: Card, joined?: string): boolean {
  const result = saveBus(app, card.bus, planOf(card), card.first);
  if (!result.ok) return false;
  const { splice, nodes } = card.point;
  const made = result.splices[0];
  const id = splice ?? app.doc.nodes.find((n) => isLineSplice(n) && n.name.trim() === made)?.id;
  if (id) app.store.select({ type: "node", id });
  const name = joined ?? nodes.map((n) => n.connector).join(", ");
  app.toast.show(name ? app.t("toast.canJoin.done", { name }) : app.t("toast.canJoin.next"));
  return true;
}

type Answer = { then: "save" | "remove" | "all"; card: Card } | { then: "line"; card: Card };

async function cardFlow(app: AppContext, start: Card): Promise<void> {
  let card = start;
  for (;;) {
    const answer = await form(app, card);
    if (!answer) return;
    card = answer.card;
    if (answer.then === "line") continue;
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
  const { bus, point, choices = [] } = card;
  const nodes = point.nodes.length ? point.nodes.map((n) => ({ ...n })) : [emptyNode(bus, point.stub)];
  const draft = { at: point.at, total: card.total };
  let other: Card | undefined;

  const answer = (then: "save" | "remove" | "all") => (): Answer =>
    other
      ? { then: "line", card: other }
      : {
          then,
          card: {
            ...card,
            total: draft.total,
            point: { ...point, at: draft.at, nodes: namedNodes(nodes), stub: nodes[0]?.stub ?? "" },
          },
        };

  // one that is on no line yet is put on it by saving, and until then there is nothing else to do with it
  const more = [
    ...(point.splice ? [{ label: t("dialog.canSplice.remove"), value: answer("remove") }] : []),
    { label: t("dialog.canSplice.all"), value: answer("all") },
  ];
  return openDialog<Answer | (() => Answer) | null>({
    title: t(choices.length ? "dialog.canSplice.add" : "dialog.canSplice.title", { line: lineLabel(bus) }),
    confirmLabel: t("dialog.canPoints.confirm"),
    cancelLabel: t("dialog.cancel"),
    className: "dialog--cansplice",
    extra: card.first ? [] : more,
    fillBody: (body, submit) => {
      const input: FieldMaker = (label, value, change) => {
        const el = document.createElement("input");
        el.type = "text";
        el.autocomplete = "off";
        el.value = value;
        el.setAttribute("aria-label", label);
        el.addEventListener("input", () => change(el.value));
        return el;
      };
      const field = (label: string, el: HTMLElement): void => {
        const row = document.createElement("label");
        row.className = "cansplice__field nets";
        row.append(label, el);
        body.append(row);
      };
      if (choices.length > 1) {
        const pick = select(
          choices.map((c, i) => ({ value: String(i), label: lineLabel(c.bus) })),
          String(choices.findIndex((c) => c.bus === bus)),
          t("dialog.canSplice.line"),
          (value) => {
            other = { ...choices[Number(value)]!, choices };
            submit();
          },
        );
        field(t("dialog.canSplice.line"), pick);
      }
      const from = t("dialog.canSplice.at", { name: bus.ends[0] });
      const at = input(from, draft.at, (v) => (draft.at = v));
      field(from, at);
      // how long the line is matters once: when nobody has said, or the splice would be past its end
      const [far, whole] = [parseLengthMm(draft.at), parseLengthMm(draft.total)];
      if (whole === null || (far !== null && far >= whole)) {
        const label = t("dialog.canPoints.total", nameOf(bus));
        field(
          label,
          input(label, draft.total, (v) => (draft.total = v)),
        );
      }

      const table = document.createElement("table");
      table.className = "canbus canbus--card nets";
      const making = document.createElement("p");
      making.className = "small canbus__new";
      const drawn = new Set(app.doc.nodes.map((n) => n.name.trim()));
      const tell = (): void => {
        const list = nodes.map((n) => n.connector.trim()).filter((name) => name && !drawn.has(name));
        making.hidden = !list.length;
        making.textContent = list.length ? t("dialog.canPoints.new", { list: list.join(", ") }) : "";
      };
      const fill = (): void => {
        table.replaceChildren();
        const head = table.insertRow();
        for (const key of [...nodeHeads(bus), ""] as const) {
          const th = document.createElement("th");
          if (key) th.textContent = t(`dialog.canPoints.${key}`);
          head.append(th);
        }
        for (const [i, node] of nodes.entries()) {
          const row = table.insertRow();
          const n = String(i + 1);
          const fields = nodeFields(app, bus, node, n, input);
          fields[0]!.placeholder = t("dialog.canSplice.later");
          fields[0]!.addEventListener("input", tell);
          for (const el of fields) row.insertCell().append(el);
          row.insertCell().append(
            iconButton("close", t("dialog.canSplice.off", { n }), () => {
              nodes.splice(i, 1);
              if (!nodes.length) nodes.push(emptyNode(bus));
              fill();
            }),
          );
        }
        tell();
      };
      fill();
      body.append(table);
      // a bus has one node at a splice, and a second one is put on with a splice of its own
      if (!isPair(bus))
        body.append(
          smallButton(t("dialog.canSplice.another"), () => {
            nodes.push(emptyNode(bus));
            fill();
            table.querySelector<HTMLInputElement>("tr:last-child input")?.focus();
          }),
        );
      if (card.first) {
        const says = document.createElement("p");
        says.className = "small";
        says.textContent = t("dialog.canSplice.plain");
        body.append(says);
      }
      body.append(making, datalist("can-connectors", joinable(app, bus)));
      return at;
    },
    confirmValue: answer("save"),
    cancelValue: () => null,
  }).then((given) => (typeof given === "function" ? given() : given));
}
