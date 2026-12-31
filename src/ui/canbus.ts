/** The window of a line: its splices as one list, with how far along each is, what it goes to and its stub. */
import type { AppContext } from "@/app/context";
import {
  busOfSplice,
  conductorsOf,
  eachOf,
  freePins,
  isPair,
  leadOf,
  readCanBus,
  splicedLines,
  turnBus,
  type CanBus,
  type CanNode,
  type CanPoint,
} from "@/core/canbus";
import {
  applyCanPoints,
  inTrunkOrder,
  turnPlan,
  type CanPlan,
  type CanPointsOutcome,
} from "@/core/canpoints";
import { cavityTables } from "@/core/cavity";
import { cloneDoc, findNode, findTable, isLineSplice } from "@/core/doc";
import { parseLengthMm } from "@/core/length";
import type { HarnessDoc } from "@/core/types";
import { usesLengths } from "@/core/wirelengths";
import { datalist, iconButton, select, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";
import { settleNewNode, settleNewTable, widenTables } from "./separate";

export const nameOf = ({ ends }: CanBus): { a: string; b: string } => ({ a: ends[0], b: ends[1] });

/** What a line is called where there are others: a CAN bus by its ends, and any other wire by its net and pins. */
export const lineLabel = (line: CanBus): string =>
  isPair(line) ? `CAN, ${line.ends.join(" – ")}` : `${line.net || "?"}, ${line.pins.map(leadOf).join(" – ")}`;

const itemsFor = (app: AppContext, buses: readonly CanBus[]): MenuItem[] =>
  buses.map((bus) => ({
    label: buses.length === 1 ? app.t("menu.canPoints") : app.t("menu.canPointsOf", { line: lineLabel(bus) }),
    run: () => void busFlow(app, bus),
  }));

/** One entry for each line with something to see that a branch carries. */
export const canBranchItems = (app: AppContext, segmentId: string): MenuItem[] =>
  itemsFor(app, splicedLines(app.doc, segmentId));

/** One entry for each such line a connector is at an end of, or joined to by a stub. */
export const canConnectorItems = (app: AppContext, nodeId: string): MenuItem[] => {
  const name = findNode(app.doc, nodeId)?.name.trim();
  return itemsFor(
    app,
    name
      ? splicedLines(app.doc).filter(
          ({ ends, points }) =>
            ends.includes(name) || points.some((p) => p.nodes.some((n) => n.connector === name)),
        )
      : [],
  );
};

/** Opens the bus a splice is on, or the one with the most splices; the others are a choice in the window. */
export function openCanBus(app: AppContext, spliceId?: string): void {
  const bus = spliceId === undefined ? splicedLines(app.doc)[0] : busOfSplice(app.doc, spliceId);
  if (bus) void busFlow(app, bus);
  else app.toast.error(app.t("toast.canNone"));
}

/** Opens a bus with what somebody has started to write about it, at one of its splices. */
export const openPlan = (app: AppContext, bus: CanBus, plan: CanPlan, row: number): void =>
  void busFlow(app, bus, toEdit(bus, plan), row);

interface Draft {
  points: CanPoint[];
  total: string;
  /** what closed the window, when it is to be opened again on something else */
  next?: "turn" | CanBus;
}

export const emptyNode = (line: CanBus, stub = ""): CanNode => ({
  connector: "",
  pins: eachOf(conductorsOf(line.pins[0]), () => ""),
  stub,
});
const emptyPoint = (line: CanBus): CanPoint => ({ at: "", nodes: [emptyNode(line)] });

/** The nodes of a splice as they are written, without the lines that name no connector. */
export const namedNodes = (nodes: readonly CanNode[]): CanNode[] =>
  nodes
    .filter((node) => node.connector.trim())
    .map(({ connector, pins, stub }) => ({
      connector: connector.trim(),
      pins: eachOf(conductorsOf(pins), (c) => pins[c]!.trim()),
      stub,
    }));

/** A bus as it is edited: a splice with nothing on it has a line to say what goes there. */
const toEdit = (line: CanBus, { points, total }: CanPlan): Draft => ({
  points: points.length
    ? points.map((point) => (point.nodes.length ? point : { ...point, nodes: [emptyNode(line, point.stub)] }))
    : [emptyPoint(line)],
  total,
});

/** What is handed over: a line left empty is no splice anybody asked for, and one with no connector has nothing on it yet. */
const toPlan = ({ points, total }: Draft): CanPlan => ({
  total,
  points: points
    .filter((p) => p.splice || p.at.trim() || p.nodes.some((n) => n.connector.trim()))
    .map((point) => ({
      ...point,
      stub: point.nodes[0]?.stub ?? "",
      nodes: namedNodes(point.nodes),
    })),
});

/** Asks until what was written can be done or the window is closed, and does it as one undo step. */
async function busFlow(
  app: AppContext,
  start: CanBus,
  draft = toEdit(start, start),
  focus = 0,
): Promise<void> {
  let bus = start;
  let wrong: number | undefined;
  for (;;) {
    const answer = await form(app, bus, draft, focus, wrong);
    if (!answer) return;
    draft = answer;
    wrong = undefined;
    const { next } = draft;
    delete draft.next;
    if (next === "turn") {
      const plan = turnPlan(draft);
      const other = plan && turnBus(app.doc, bus);
      if (plan && other) [bus, draft] = [other, toEdit(other, plan)];
      else app.toast.error(app.t("toast.canPointsTurn"));
      continue;
    }
    if (next) {
      [bus, draft, focus] = [next, toEdit(next, next), 0];
      continue;
    }
    const plan = toPlan(draft);
    const result = saveBus(app, bus, plan);
    if (result.ok) {
      app.toast.show(app.t("toast.canPointsSaved"));
      return;
    }
    if (result.reason === "gone") return;
    draft = toEdit(bus, plan);
    focus = wrong = result.row;
  }
}

/**
 * Makes a bus as the plan says, in one undo step, or says why it cannot be. What
 * has to be so `first`, for the bus to be there, is done only if the rest can be.
 */
export function saveBus(
  app: AppContext,
  bus: CanBus,
  plan: CanPlan,
  first?: (doc: HarnessDoc) => void,
): CanPointsOutcome {
  const trial = cloneDoc(app.doc);
  first?.(trial);
  let result = applyCanPoints(trial, app.t, bus, plan);
  if (result.ok)
    app.store.edit((doc) => {
      first?.(doc);
      const had = usesLengths(doc);
      widenTables(doc, app.renderer, app.store.snapEnabled, () => {
        result = applyCanPoints(doc, app.t, bus, plan);
        return !had && usesLengths(doc) ? doc.tables.map((table) => table.id) : [];
      });
      if (result.ok) for (const made of result.made) settleMade(app, doc, made);
    }, "can-splice");
  // what it was changed to in the edit is not seen from here
  const outcome = result;
  if (outcome.ok) app.refreshProps();
  else {
    const name = plan.points[outcome.row]?.nodes[0]?.connector ?? "";
    const pin = "pin" in outcome ? outcome.pin : "";
    app.toast.error(app.t(`toast.can.${outcome.reason}`, { name, pin }));
  }
  return outcome;
}

/** Finds room for a connector made for a node, and puts its table by it. */
function settleMade(app: AppContext, doc: HarnessDoc, made: { node: string; table: string }): void {
  const snap = app.store.snapEnabled;
  settleNewNode(doc, app.renderer, snap, made.node);
  const node = findNode(doc, made.node);
  const table = findTable(doc, made.table);
  if (node && table) Object.assign(table, { x: node.x, y: node.y + 40 });
  settleNewTable(doc, app.renderer, snap, made.table);
}

/** The connectors a bus can be joined to: those drawn, with a pin table, and first the ones with pins free for it. */
export function joinable(app: AppContext, line: CanBus): string[] {
  const names = [...new Set(cavityTables(app.doc).map((ct) => ct.owner))].filter((name) =>
    app.doc.nodes.some((n) => n.name.trim() === name && !isLineSplice(n)),
  );
  const waiting = new Set(names.filter((name) => conductorsOf(freePins(app.doc, name, line)).length));
  return [...waiting, ...names.filter((name) => !waiting.has(name))];
}

export interface BusStop {
  name: string;
  at: string;
  stub: string;
}

/** What there is along a bus, from one end to the other, as it is written now. */
export function busStops(bus: CanBus, draft: CanPlan): BusStop[] {
  const filled = draft.points.filter(
    (p) => p.splice || p.at.trim() || p.nodes.some((n) => n.connector.trim()),
  );
  const stops = inTrunkOrder(filled, (p) => parseLengthMm(p.at)).map(({ at, nodes }): BusStop => {
    const named = nodes.filter((n) => n.connector.trim());
    return {
      name: named.map((n) => n.connector.trim()).join(" + ") || "?",
      at: at.trim() || "?",
      stub: named.map((n) => n.stub.trim() || "?").join(" + "),
    };
  });
  return [
    { name: bus.ends[0], at: "0", stub: "" },
    ...stops,
    { name: bus.ends[1], at: draft.total.trim() || "?", stub: "" },
  ];
}

/** The bus as a line with its splices on it, the same way apart whatever the distances are. */
function drawStops(app: AppContext, picture: HTMLElement, stops: readonly BusStop[]): void {
  const part = (className: string, text: string): HTMLElement => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    return el;
  };
  picture.replaceChildren(
    ...stops.map(({ name, at, stub }, i) => {
      const end = i === 0 || i === stops.length - 1;
      const stop = document.createElement("div");
      stop.className = end ? "canbus__stop canbus__stop--end" : "canbus__stop";
      stop.append(part("canbus__at", at), part("canbus__dot", ""));
      if (!end) stop.append(part("canbus__stub", stub));
      stop.append(part("canbus__name", name));
      return stop;
    }),
  );
  const list = stops.map(({ name, at }) => `${name} ${at}`).join(", ");
  picture.setAttribute("aria-label", app.t("dialog.canPoints.picture", { list }));
}

export type FieldMaker = (label: string, value: string, change: (value: string) => void) => HTMLInputElement;

/** The fields of what a splice goes to, in the order of the headings: connector, stub and pins. */
export function nodeFields(app: AppContext, line: CanBus, node: CanNode, n: string, input: FieldMaker) {
  const { t } = app;
  const connector = input(t("dialog.canPoints.to", { n }), node.connector, (v) => (node.connector = v));
  connector.setAttribute("list", "can-connectors");
  const was = { connector: node.connector, pins: node.pins };
  const pins = conductorsOf(node.pins).map((c) => {
    const label = t(isPair(line) ? "dialog.canPoints.pin" : "dialog.canPoints.onePin", { c, n });
    return { c, field: input(label, node.pins[c]!, (v) => (node.pins = { ...node.pins, [c]: v })) };
  });
  connector.addEventListener("change", () => {
    const name = connector.value.trim();
    // pins of the connector that was here say nothing about another one
    const free = name === was.connector ? was.pins : freePins(app.doc, name, line);
    node.pins = eachOf(conductorsOf(node.pins), (c) => free[c] ?? "");
    for (const { c, field } of pins) field.value = node.pins[c]!;
  });
  const stub = input(t("dialog.canPoints.stub", { n }), node.stub, (v) => (node.stub = v));
  return [connector, stub, ...pins.map((p) => p.field)];
}

/** The headings of those fields. */
export const nodeHeads = (line: CanBus): ("goesTo" | "stubHead" | "high" | "low" | "one")[] => [
  "goesTo",
  "stubHead",
  ...(isPair(line) ? (["high", "low"] as const) : (["one"] as const)),
];

function form(
  app: AppContext,
  bus: CanBus,
  draft: Draft,
  focus: number,
  wrong: number | undefined,
): Promise<Draft | null> {
  const { t } = app;
  return openDialog<Draft | null>({
    title: t("dialog.canPoints.title", { line: lineLabel(bus) }),
    confirmLabel: t("dialog.canPoints.confirm"),
    cancelLabel: t("dialog.cancel"),
    className: "dialog--canbus",
    fillBody: (body, submit) => {
      const picture = document.createElement("div");
      picture.className = "canbus__picture";
      picture.setAttribute("role", "img");
      const table = document.createElement("table");
      table.className = "canbus nets";
      const making = document.createElement("p");
      making.className = "small canbus__new";
      const drawn = new Set(app.doc.nodes.map((n) => n.name.trim()));
      const draw = (): void => {
        drawStops(app, picture, busStops(bus, draft));
        const names = draft.points.flatMap((p) => p.nodes.map((n) => n.connector.trim()));
        const made = [...new Set(names)].filter((name) => name && !drawn.has(name));
        making.hidden = !made.length;
        making.textContent = made.length ? t("dialog.canPoints.new", { list: made.join(", ") }) : "";
      };

      const input = (label: string, value: string, change: (value: string) => void): HTMLInputElement => {
        const el = document.createElement("input");
        el.type = "text";
        el.autocomplete = "off";
        el.value = value;
        el.setAttribute("aria-label", label);
        el.addEventListener("input", () => {
          change(el.value);
          draw();
        });
        return el;
      };

      /** One line: the first node of a splice has its distance, and any other is under it. */
      const addRow = (point: CanPoint, index: number, node: CanNode): HTMLInputElement => {
        const row = table.insertRow();
        if (index === wrong) row.className = "is-wrong";
        const first = node === point.nodes[0];
        const n = String(index + 1);
        const place = (el?: HTMLElement): void => row.insertCell().append(...(el ? [el] : []));
        const at = input(t("dialog.canPoints.at", { n }), point.at, (v) => (point.at = v));
        place(first ? at : undefined);
        nodeFields(app, bus, node, n, input).forEach(place);
        place(
          iconButton("close", t("dialog.canPoints.remove", { n }), () => {
            point.nodes = point.nodes.filter((other) => other !== node);
            if (!point.nodes.length) draft.points = draft.points.filter((other) => other !== point);
            wrong = undefined;
            fill();
          }),
        );
        return at;
      };

      const fill = (): HTMLInputElement[] => {
        table.replaceChildren();
        const head = table.insertRow();
        for (const key of ["from", ...nodeHeads(bus), ""] as const) {
          const th = document.createElement("th");
          if (key) th.textContent = t(`dialog.canPoints.${key}`, { name: bus.ends[0] });
          head.append(th);
        }
        if (!draft.points.length) {
          const none = table.insertRow().insertCell();
          none.colSpan = 6;
          none.textContent = t("dialog.canPoints.none");
        }
        draw();
        return draft.points.map((point, i) => point.nodes.map((node) => addRow(point, i, node))[0]!);
      };
      const fields = fill();

      const add = smallButton(t("dialog.canPoints.add"), () => {
        draft.points.push(emptyPoint(bus));
        wrong = undefined;
        fill().at(-1)?.focus();
      });
      const total = document.createElement("label");
      total.className = "canbus__total nets";
      const whole = t("dialog.canPoints.total", nameOf(bus));
      total.append(
        whole,
        input(whole, draft.total, (v) => (draft.total = v)),
      );
      const again = (next: Draft["next"]): void => {
        if (next) draft.next = next;
        submit();
      };
      const line = document.createElement("div");
      line.className = "canbus__line";
      line.append(
        add,
        total,
        smallButton(t("dialog.canPoints.turn", { name: bus.ends[1] }), () => again("turn")),
      );
      const others = otherBuses(app, bus);
      if (others.length) {
        const all = [bus, ...others];
        const pick = select(
          all.map((b, i) => ({ value: String(i), label: lineLabel(b) })),
          "0",
          t("cmd.can"),
          (value) => again(all[Number(value)]),
        );
        const choice = document.createElement("div");
        choice.className = "nets";
        choice.append(pick);
        body.append(choice);
      }
      body.append(picture, table, datalist("can-connectors", joinable(app, bus)), line, making);
      return fields[focus] ?? add;
    },
    confirmValue: () => draft,
    cancelValue: () => null,
  });
}

/** The lines to look at besides one, whichever end that is measured from. */
function otherBuses(app: AppContext, bus: CanBus): CanBus[] {
  const own = readCanBus(app.doc, bus)?.pins.map(leadOf) ?? [];
  return splicedLines(app.doc).filter(({ pins }) => !pins.every((end) => own.includes(leadOf(end))));
}
