/** The window with every splice point of a CAN trunk: where it is, what it goes to and how long the stub is. */
import type { AppContext } from "@/app/context";
import {
  applyCanPoints,
  busOfSplice,
  fromSource,
  readCanBus,
  turned,
  turnPlan,
  type CanBus,
  type CanPoint,
  type CanPointsOutcome,
} from "@/core/canpoints";
import { canPins, canTrunks, type CanConductor, type CanNode, type CanTrunk } from "@/core/cansplice";
import { parseLengthMm } from "@/core/length";
import { usesLengths } from "@/core/wirelengths";
import { joinable, settleMade } from "./cansplice";
import { datalist, iconButton, smallButton } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";
import { widenTables } from "./separate";

type Wires = Pick<CanTrunk, "wires">;

/** One entry for each CAN bus a branch carries, whichever of its legs run there. */
export function canPointItems(app: AppContext, segmentId: string): MenuItem[] {
  const buses = new Map<string, { bus: CanBus; trunk: Wires }>();
  for (const trunk of canTrunks(app.doc, segmentId)) {
    const bus = readCanBus(app.doc, trunk);
    if (bus) buses.set([bus.pins[0].H, bus.pins[1].H].sort().join("|"), { bus, trunk });
  }
  return [...buses.values()].map(({ bus: { ends }, trunk }) => ({
    label: buses.size === 1 ? app.t("menu.canPoints") : app.t("menu.canPointsOf", { a: ends[0], b: ends[1] }),
    run: () => void canPointsFlow(app, trunk),
  }));
}

/** The same for the trunk a CAN splice is on. */
export function canPointsOfSplice(app: AppContext, spliceId: string): MenuItem[] {
  const trunk = busOfSplice(app.doc, spliceId);
  return trunk ? [{ label: app.t("menu.canPoints"), run: () => void canPointsFlow(app, trunk) }] : [];
}

interface Draft {
  points: CanPoint[];
  total: string;
  /** asked to be measured from the other end, which opens the window again */
  turn?: boolean;
}

const emptyNode = (): CanNode => ({ connector: "", pins: { H: "", L: "" }, stub: "" });
const emptyPoint = (): CanPoint => ({ at: "", nodes: [emptyNode()] });

/** The points as they are edited: a splice with nothing on it has a line to say what goes there. */
const toEdit = (points: readonly CanPoint[]): CanPoint[] =>
  points.map((point) => (point.nodes.length ? point : { ...point, nodes: [emptyNode()] }));

const nodesThere = (point: CanPoint, there: readonly CanPoint[]): number =>
  there.find((p) => p.splice && p.splice === point.splice)?.nodes.length ?? 0;

/** A point as it is handed over: one with no connector is a splice with nothing on it yet. */
const filled = (point: CanPoint, there: readonly CanPoint[]): CanPoint => ({
  ...point,
  nodes: point.nodes
    // a stub that is there is not taken off by emptying its line, which is refused with a reason
    .filter((node, n) => node.connector.trim() || n < nodesThere(point, there))
    .map(({ connector, pins, stub }) => ({
      connector: connector.trim(),
      pins: { H: pins.H.trim(), L: pins.L.trim() },
      stub,
    })),
});

/** Asks until what was written can be done or the window is closed, and does it as one undo step. */
async function canPointsFlow(app: AppContext, any: Wires): Promise<void> {
  let trunk = fromSource(app.doc, any);
  let bus = readCanBus(app.doc, trunk);
  if (!bus) return;
  let draft: Draft | null = { points: toEdit(bus.points), total: bus.total };
  if (!draft.points.length) draft.points.push(emptyPoint());
  let wrong: number | undefined;
  for (;;) {
    draft = await form(app, bus, draft, wrong);
    if (!draft) return;
    if (draft.turn) {
      const plan = turnPlan(draft);
      if (plan) {
        trunk = turned(trunk);
        bus = readCanBus(app.doc, trunk) ?? bus;
      } else app.toast.error(app.t("toast.canPointsTurn"));
      draft = plan ? { points: [...plan.points], total: plan.total } : { ...draft, turn: false };
      wrong = undefined;
      continue;
    }
    // a line left with nothing in it is no splice anybody asked for
    draft.points = draft.points.filter(
      (p) => p.splice || p.at.trim() || p.nodes.some((n) => n.connector.trim()),
    );
    const there = readCanBus(app.doc, trunk)?.points ?? [];
    const plan = { points: draft.points.map((point) => filled(point, there)), total: draft.total };
    let result: CanPointsOutcome | undefined;
    app.store.edit((doc) => {
      const had = usesLengths(doc);
      widenTables(doc, app.renderer, app.store.snapEnabled, () => {
        result = applyCanPoints(doc, app.t, trunk, plan);
        return !had && usesLengths(doc) ? doc.tables.map((table) => table.id) : [];
      });
      if (result?.ok) for (const made of result.made) settleMade(app, doc, made);
    }, "can-splice");
    const done = result;
    if (!done) return;
    if (done.ok) {
      app.refreshProps();
      const said = [
        done.splices.length && app.t("toast.canPoints", { list: done.splices.join(", ") }),
        done.moved.length && app.t("toast.canPointsMoved", { list: done.moved.join(", ") }),
      ].filter(Boolean);
      app.toast.show(said.join(". ") || app.t("toast.canPointsSaved"));
      return;
    }
    const name = plan.points[done.row]?.nodes[0]?.connector ?? "";
    app.toast.error(app.t(`toast.can.${done.reason}`, { name, pin: "pin" in done ? done.pin : "" }));
    if (done.reason === "gone") return;
    wrong = done.row;
    if (!draft.points.length) draft.points.push(emptyPoint());
  }
}

/** The trunk in one line, with what is between each two things on it: `ECU — 300 — S1 — ? — FW`. */
export function trunkLine(bus: CanBus, draft: Draft): string {
  const spots = draft.points.map((point, i) => ({
    name:
      (point.name ??
        point.nodes
          .map((n) => n.connector.trim())
          .filter(Boolean)
          .join(" + ")) ||
      `${i + 1}`,
    mm: parseLengthMm(point.at),
  }));
  if (spots.every((s) => s.mm !== null)) spots.sort((a, b) => a.mm! - b.mm!);
  spots.push({ name: bus.ends[1], mm: parseLengthMm(draft.total) });
  let from: number | null = 0;
  let out = bus.ends[0];
  for (const { name, mm } of spots) {
    const leg: number | null = from === null || mm === null ? null : mm - from;
    out += ` — ${leg === null ? "?" : Number(leg.toFixed(1))} — ${name}`;
    from = mm;
  }
  return out;
}

function form(
  app: AppContext,
  bus: CanBus,
  initial: Draft,
  wrong: number | undefined,
): Promise<Draft | null> {
  const { t } = app;
  const draft = initial;
  return openDialog<Draft | null>({
    title: t("dialog.canPoints.title", { a: bus.ends[0], b: bus.ends[1] }),
    confirmLabel: t("dialog.canPoints.confirm"),
    cancelLabel: t("dialog.cancel"),
    className: "dialog--canpoints",
    fillBody: (body, submit) => {
      const note = document.createElement("p");
      note.className = "small";
      note.textContent = t("dialog.canPoints.note", { name: bus.ends[0] });
      const table = document.createElement("table");
      table.className = "canpoints nets";
      const picture = document.createElement("p");
      picture.className = "small canpoints__line";
      const making = document.createElement("p");
      making.className = "small canpoints__new";
      const drawn = new Set(app.doc.nodes.map((n) => n.name.trim()));
      const draw = (): void => {
        picture.textContent = trunkLine(bus, draft);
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

      const addRow = (point: CanPoint, index: number, n: number): HTMLInputElement => {
        const row = table.insertRow();
        const node = point.nodes[n];
        const there = point.splice !== undefined;
        const number = String(index + 1);
        const place = (...els: HTMLElement[]): void => row.insertCell().append(...els);
        row.insertCell().textContent = n ? "" : (point.name ?? number);
        const at = input(t("dialog.canPoints.at", { n: number }), point.at, (v) => (point.at = v));
        if (n) row.insertCell();
        else place(at);
        const fields = {} as Record<CanConductor, HTMLInputElement>;
        const connector = input(
          t("dialog.canPoints.to", { n: number }),
          node?.connector ?? "",
          (v) => node && (node.connector = v),
        );
        connector.setAttribute("list", "can-connectors");
        const was = node && { connector: node.connector, pins: { ...node.pins } };
        connector.addEventListener("change", () => {
          if (!node) return;
          const name = connector.value.trim();
          // pins of the connector that was here say nothing about another one
          const pins = was && name === was.connector ? was.pins : canPins(app.doc, name);
          for (const c of ["H", "L"] as const) fields[c].value = node.pins[c] = pins[c] ?? "";
        });
        place(connector);
        for (const c of ["H", "L"] as const) {
          fields[c] = input(
            t("dialog.canPoints.pin", { c, n: number }),
            node?.pins[c] ?? "",
            (v) => node && (node.pins[c] = v),
          );
          place(fields[c]);
        }
        place(
          input(t("dialog.canPoints.stub", { n: number }), node?.stub ?? "", (v) => node && (node.stub = v)),
        );
        const last = row.insertCell();
        if (!there)
          last.append(
            iconButton("close", t("dialog.canPoints.remove", { n: number }), () => {
              draft.points.splice(draft.points.indexOf(point), 1);
              fill();
            }),
          );
        if (index === wrong) row.className = "is-wrong";
        return at;
      };

      const fill = (): HTMLInputElement[] => {
        table.replaceChildren();
        const head = table.insertRow();
        for (const key of ["splice", "from", "goesTo", "high", "low", "stubHead", ""]) {
          const th = document.createElement("th");
          if (key) th.textContent = t(`dialog.canPoints.${key}`, { name: bus.ends[0] });
          head.append(th);
        }
        const first = draft.points.map((point, i) => {
          const at = addRow(point, i, 0);
          for (let n = 1; n < point.nodes.length; n++) addRow(point, i, n);
          return at;
        });
        draw();
        return first;
      };
      const fields = fill();
      const add = smallButton(t("dialog.canPoints.add"), () => {
        draft.points.push(emptyPoint());
        wrong = undefined;
        fill().at(-1)?.focus();
      });
      const total = document.createElement("label");
      total.className = "canpoints__total nets";
      total.append(
        document.createTextNode(t("dialog.canPoints.total", { a: bus.ends[0], b: bus.ends[1] })),
        input(
          t("dialog.canPoints.total", { a: bus.ends[0], b: bus.ends[1] }),
          draft.total,
          (v) => (draft.total = v),
        ),
      );
      const turn = smallButton(t("dialog.canPoints.turn", { name: bus.ends[1] }), () => {
        draft.turn = true;
        submit();
      });
      const buttons = document.createElement("div");
      buttons.className = "canpoints__buttons";
      buttons.append(add, turn);
      body.append(note, table, datalist("can-connectors", joinable(app)), buttons, total, picture, making);
      return fields[wrong ?? 0] ?? total.querySelector("input");
    },
    confirmValue: () => draft,
    cancelValue: () => null,
  });
}
