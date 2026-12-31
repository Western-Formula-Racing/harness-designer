/** Splicing into a CAN bus: where the menus offer it, and the window that asks what goes there. */
import {
  addCanNode,
  awaitsLength,
  canPins,
  canTrunks,
  cutLength,
  spliceCan,
  type CanNode,
  type CanOutcome,
  type CanTrunk,
} from "@/core/cansplice";
import { segmentPath } from "@/core/branchpath";
import { cavityTables } from "@/core/cavity";
import { findNode, findSegment, findTable, isCanSplice, nextName, nodeDegree } from "@/core/doc";
import { projectPolyline } from "@/core/geometry";
import { datalist } from "./controls";
import { openDialog } from "./dialogs";
import type { MenuItem } from "./menu";
import { settleNewNode, settleNewTable } from "./separate";
import type { AppContext } from "@/app/context";
import type { Removed } from "@/core/rewire";
import type { HarnessDoc, Point } from "@/core/types";

/** One entry for each CAN bus that runs through a branch, and none on a branch without one. */
export function canSpliceItems(app: AppContext, segmentId: string, world: Point): MenuItem[] {
  const trunks = canTrunks(app.doc, segmentId);
  return trunks.map((trunk) => ({
    label:
      trunks.length === 1
        ? app.t("menu.canSplice")
        : app.t("menu.canSpliceOf", { a: trunk.ends[0], b: trunk.ends[1] }),
    run: () => void spliceFlow(app, segmentId, world, trunk),
  }));
}

interface Answers {
  connector: string;
  high: string;
  low: string;
  stub: string;
  /** lengths of the branch on the side of the first end of the trunk, and on the other */
  near: string;
  far: string;
}

async function spliceFlow(app: AppContext, segmentId: string, world: Point, trunk: CanTrunk): Promise<void> {
  const seg = findSegment(app.doc, segmentId);
  const path = seg && segmentPath(app.doc, seg);
  if (!seg || !path) return;
  const share = projectPolyline(path, world);
  const halves = cutLength(seg.len, share);
  // the window names the halves by the ends of the trunk, which the branch may be drawn against
  const inOrder = <T>([a, b]: readonly [T, T]): [T, T] => (trunk.forward ? [a, b] : [b, a]);
  const [near, far] = inOrder(halves);
  await ask(app, app.t("dialog.canSplice.title"), { ...fresh(app), near, far }, trunk, (doc, answers) =>
    spliceCan(
      doc,
      app.t,
      { segment: segmentId, share, lengths: inOrder([answers.near, answers.far]) },
      trunk,
      nodeOf(answers),
    ),
  );
}

/** Joins one more node to a CAN splice. */
export async function addCanNodeFlow(app: AppContext, spliceId: string): Promise<void> {
  const name = findNode(app.doc, spliceId)?.name ?? "";
  await ask(app, app.t("dialog.canNode.title", { name }), fresh(app), null, (doc, answers) => {
    const node = nodeOf(answers);
    return node ? addCanNode(doc, app.t, spliceId, node) : { ok: false, reason: "name" };
  });
}

const fresh = (app: AppContext): Answers => ({
  connector: nextName(app.doc, "C"),
  high: "1",
  low: "2",
  stub: "",
  near: "",
  far: "",
});

const nodeOf = ({ connector, high, low, stub }: Answers): CanNode | undefined =>
  connector.trim()
    ? { connector: connector.trim(), pins: { H: high.trim(), L: low.trim() }, stub }
    : undefined;

/** Asks until what was answered can be done or the window is closed, and does it as one undo step. */
async function ask(
  app: AppContext,
  title: string,
  initial: Answers,
  trunk: CanTrunk | null,
  make: (doc: HarnessDoc, answers: Answers) => CanOutcome,
): Promise<void> {
  let answers: Answers | null = initial;
  for (;;) {
    answers = await form(app, title, answers, trunk);
    if (!answers) return;
    const given = answers;
    let result: CanOutcome = { ok: false, reason: "gone" };
    app.store.edit((doc) => {
      result = make(doc, given);
      if (!result.ok || !result.made) return;
      const snap = app.store.snapEnabled;
      settleNewNode(doc, app.renderer, snap, result.made.node);
      const node = findNode(doc, result.made.node);
      const table = findTable(doc, result.made.table);
      if (node && table) Object.assign(table, { x: node.x, y: node.y + 40 });
      settleNewTable(doc, app.renderer, snap, result.made.table);
    }, "can-splice");
    if (app.store.refused) return;
    // the edit is a callback, so the compiler does not see that it wrote the result
    const done = result as CanOutcome;
    if (!done.ok) {
      app.toast.error(
        app.t(`toast.can.${done.reason}`, {
          name: given.connector.trim(),
          pin: "pin" in done ? done.pin : "",
        }),
      );
      if (done.reason === "gone") return;
      continue;
    }
    app.refreshProps();
    app.store.select({ type: "node", id: done.splice });
    tellSpliced(app, done, given.connector.trim());
    return;
  }
}

/** Says what was joined, and that its wires are still to be measured: the lengths asked for are of the branches. */
export function tellSpliced(app: AppContext, done: CanOutcome & { ok: true }, node: string): void {
  const { name } = done;
  const said = [
    node ? app.t("toast.can.joined", { node, name }) : app.t("toast.can.spliced", { name }),
    ...(done.unmeasured ? [app.t("toast.can.unmeasured")] : []),
    ...(awaitsLength(app.doc, name) ? [app.t("toast.can.noLength", { name })] : []),
  ];
  app.toast.show(said.join(". "), said.length > 1 ? { duration: 12000 } : undefined);
}

/**
 * Says what deleting something cost: with a CAN splice the bus itself, or a length typed for
 * a piece of its trunk, and with anything the lengths of wires that are still there.
 */
export function tellRemoved(app: AppContext, { wires, unmeasured, severed, lengthsCleared }: Removed): void {
  if (severed) app.toast.show(app.t("toast.can.severed", { n: wires }), { duration: 12000 });
  else if (unmeasured) app.toast.show(app.t("toast.can.rejoined"), { duration: 12000 });
  if (lengthsCleared) app.toast.show(app.t("toast.lengthsCleared"));
}

function form(
  app: AppContext,
  title: string,
  initial: Answers,
  trunk: CanTrunk | null,
): Promise<Answers | null> {
  const { t } = app;
  const inputs = {} as Record<keyof Answers, HTMLInputElement>;
  const field = (name: keyof Answers, label: string): HTMLElement => {
    const box = document.createElement("div");
    box.className = "field";
    const caption = document.createElement("label");
    caption.className = "field__label";
    caption.htmlFor = `can-${name}`;
    caption.textContent = label;
    const input = document.createElement("input");
    input.type = "text";
    input.id = `can-${name}`;
    input.autocomplete = "off";
    input.value = initial[name];
    inputs[name] = input;
    box.append(caption, input);
    return box;
  };
  const pair = (...fields: HTMLElement[]): HTMLElement => {
    const row = document.createElement("div");
    row.className = "row2";
    row.append(...fields);
    return row;
  };

  return openDialog<Answers | null>({
    title,
    confirmLabel: t("dialog.canSplice.confirm"),
    cancelLabel: t("dialog.cancel"),
    fillBody: (body) => {
      const names = cavityTables(app.doc)
        .map((ct) => ct.owner)
        .filter((name) => app.doc.nodes.some((n) => n.name.trim() === name && !isCanSplice(n)));
      const connector = field("connector", t("dialog.canSplice.connector"));
      inputs.connector.setAttribute("list", "can-connectors");
      const note = document.createElement("p");
      note.className = "small";
      note.textContent = t(trunk ? "dialog.canSplice.note" : "dialog.canNode.note");
      const stub = field("stub", t("dialog.canSplice.stub"));
      body.append(
        connector,
        datalist("can-connectors", [...new Set(names)]),
        note,
        pair(field("high", t("dialog.canSplice.high")), field("low", t("dialog.canSplice.low"))),
        stub,
      );
      // a connector that has a branch is reached through the bundle, and none is drawn to it
      const showStub = (): void => {
        const node = app.doc.nodes.find((n) => n.name.trim() === inputs.connector.value.trim());
        stub.hidden = !!node && nodeDegree(app.doc, node.id) > 0;
      };
      showStub();
      inputs.connector.addEventListener("change", () => {
        const pins = canPins(app.doc, inputs.connector.value.trim());
        if (pins.H) inputs.high.value = pins.H;
        if (pins.L) inputs.low.value = pins.L;
        showStub();
      });
      if (trunk) {
        const [a, b] = trunk.ends;
        body.append(
          pair(
            field("near", t("dialog.canSplice.side", { name: a })),
            field("far", t("dialog.canSplice.side", { name: b })),
          ),
        );
      }
      return inputs.connector;
    },
    confirmValue: () => {
      const read = (name: keyof Answers): string => inputs[name]?.value ?? "";
      return {
        connector: read("connector"),
        high: read("high"),
        low: read("low"),
        stub: read("stub"),
        near: read("near"),
        far: read("far"),
      };
    },
    cancelValue: () => null,
  });
}
