/** The CAN bus window: the splices of a bus as one list, with how far along each is, what it goes to and its stub. */
import type { AppContext } from "@/app/context";
import {
  busOfSplice,
  canBuses,
  canPins,
  readCanBus,
  turnBus,
  type CanBus,
  type CanConductor,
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
import { findNode, findTable, isCanSplice } from "@/core/doc";
import { parseLengthMm } from "@/core/length";
import type { HarnessDoc } from "@/core/types";
import { usesLengths } from "@/core/wirelengths";
import { datalist, iconButton, select, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";
import { settleNewNode, settleNewTable, widenTables } from "./separate";

export const nameOf = ({ ends }: CanBus): { a: string; b: string } => ({ a: ends[0], b: ends[1] });

const itemsFor = (app: AppContext, buses: readonly CanBus[]): MenuItem[] =>
  buses.map((bus) => ({
    label: buses.length === 1 ? app.t("menu.canPoints") : app.t("menu.canPointsOf", nameOf(bus)),
    run: () => void busFlow(app, bus),
  }));

/** One entry for each CAN bus a branch carries. */
export const canBranchItems = (app: AppContext, segmentId: string): MenuItem[] =>
  itemsFor(app, canBuses(app.doc, segmentId));

/** One entry for each CAN bus a connector is at an end of, or joined to by a stub. */
export const canConnectorItems = (app: AppContext, nodeId: string): MenuItem[] => {
  const name = findNode(app.doc, nodeId)?.name.trim();
  return itemsFor(
    app,
    name
      ? canBuses(app.doc).filter(
          ({ ends, points }) =>
            ends.includes(name) || points.some((p) => p.nodes.some((n) => n.connector === name)),
        )
      : [],
  );
};

/** Opens the bus a splice is on, or the one with the most splices; the others are a choice in the window. */
export function openCanBus(app: AppContext, spliceId?: string): void {
  const bus = spliceId === undefined ? canBuses(app.doc)[0] : busOfSplice(app.doc, spliceId);
  if (bus) void busFlow(app, bus);
  else app.toast.error(app.t("toast.canNone"));
}

/** Opens a bus with what somebody has started to write about it, at one of its splices. */
export const openPlan = (app: AppContext, bus: CanBus, plan: CanPlan, row: number): void =>
  void busFlow(app, bus, toEdit(plan), row);

interface Draft {
  points: CanPoint[];
  total: string;
  /** what closed the window, when it is to be opened again on something else */
  next?: "turn" | CanBus;
}

const emptyNode = (): CanNode => ({ connector: "", pins: { H: "", L: "" }, stub: "" });
const emptyPoint = (): CanPoint => ({ at: "", nodes: [emptyNode()] });

/** A bus as it is edited: a splice with nothing on it has a line to say what goes there. */
const toEdit = ({ points, total }: CanPlan): Draft => ({
  points: points.length
    ? points.map((point) =>
        point.nodes.length ? point : { ...point, nodes: [{ ...emptyNode(), stub: point.stub ?? "" }] },
      )
    : [emptyPoint()],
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
      nodes: point.nodes
        .filter((node) => node.connector.trim())
        .map(({ connector, pins, stub }) => ({
          connector: connector.trim(),
          pins: { H: pins.H.trim(), L: pins.L.trim() },
          stub,
        })),
    })),
});

/** Asks until what was written can be done or the window is closed, and does it as one undo step. */
async function busFlow(app: AppContext, start: CanBus, draft = toEdit(start), focus = 0): Promise<void> {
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
      if (plan && other) [bus, draft] = [other, toEdit(plan)];
      else app.toast.error(app.t("toast.canPointsTurn"));
      continue;
    }
    if (next) {
      [bus, draft, focus] = [next, toEdit(next), 0];
      continue;
    }
    const plan = toPlan(draft);
    const result = saveBus(app, bus, plan);
    if (result.ok) {
      app.toast.show(app.t("toast.canPointsSaved"));
      return;
    }
    if (result.reason === "gone") return;
    draft = toEdit(plan);
    focus = wrong = result.row;
  }
}

/** Makes a bus as the plan says, in one undo step, or says why it cannot be. */
export function saveBus(app: AppContext, bus: CanBus, plan: CanPlan): CanPointsOutcome {
  let result: CanPointsOutcome = { ok: false, reason: "gone", row: 0 };
  app.store.edit((doc) => {
    const had = usesLengths(doc);
    widenTables(doc, app.renderer, app.store.snapEnabled, () => {
      result = applyCanPoints(doc, app.t, bus, plan);
      return !had && usesLengths(doc) ? doc.tables.map((table) => table.id) : [];
    });
    if (result.ok) for (const made of result.made) settleMade(app, doc, made);
  }, "can-splice");
  // what it was changed to in the edit is not seen from here
  const outcome = result as CanPointsOutcome;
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

/** The connectors a bus can be joined to: those drawn, with a pin table, and first the ones with CAN pins free. */
export function joinable(app: AppContext): string[] {
  const names = [...new Set(cavityTables(app.doc).map((ct) => ct.owner))].filter((name) =>
    app.doc.nodes.some((n) => n.name.trim() === name && !isCanSplice(n)),
  );
  const waiting = new Set(names.filter((name) => Object.keys(canPins(app.doc, name)).length));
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

function form(
  app: AppContext,
  bus: CanBus,
  draft: Draft,
  focus: number,
  wrong: number | undefined,
): Promise<Draft | null> {
  const { t } = app;
  return openDialog<Draft | null>({
    title: t("dialog.canPoints.title", nameOf(bus)),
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
        const pins = {} as Record<CanConductor, HTMLInputElement>;
        const connector = input(t("dialog.canPoints.to", { n }), node.connector, (v) => (node.connector = v));
        connector.setAttribute("list", "can-connectors");
        const was = { connector: node.connector, pins: { ...node.pins } };
        connector.addEventListener("change", () => {
          const name = connector.value.trim();
          // pins of the connector that was here say nothing about another one
          const free = name === was.connector ? was.pins : canPins(app.doc, name);
          for (const c of ["H", "L"] as const) pins[c].value = node.pins[c] = free[c] ?? "";
        });
        place(connector);
        place(input(t("dialog.canPoints.stub", { n }), node.stub, (v) => (node.stub = v)));
        for (const c of ["H", "L"] as const) {
          pins[c] = input(t("dialog.canPoints.pin", { c, n }), node.pins[c], (v) => (node.pins[c] = v));
          place(pins[c]);
        }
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
        for (const key of ["from", "goesTo", "stubHead", "high", "low", ""]) {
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
        draft.points.push(emptyPoint());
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
          all.map((b, i) => ({ value: String(i), label: b.ends.join(" – ") })),
          "0",
          t("cmd.can"),
          (value) => again(all[Number(value)]),
        );
        const choice = document.createElement("div");
        choice.className = "nets";
        choice.append(pick);
        body.append(choice);
      }
      body.append(picture, table, datalist("can-connectors", joinable(app)), line, making);
      return fields[focus] ?? add;
    },
    confirmValue: () => draft,
    cancelValue: () => null,
  });
}

/** The buses of the drawing besides one, whichever end that is measured from. */
function otherBuses(app: AppContext, bus: CanBus): CanBus[] {
  const own = readCanBus(app.doc, bus)?.pins.map((pins) => pins.H) ?? [];
  return canBuses(app.doc).filter(({ pins }) => !own.includes(pins[0].H) || !own.includes(pins[1].H));
}
