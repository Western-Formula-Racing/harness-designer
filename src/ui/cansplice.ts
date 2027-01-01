/** Splices put into a line, a CAN bus or any other wire: where the menus offer them, and what is said of them. */
import {
  addLineNodes,
  awaitsLength,
  canTrunks,
  netOfSplice,
  spliceLine,
  wireLines,
  type Line,
  type SpliceOutcome,
} from "@/core/cansplice";
import { segmentPath } from "@/core/branchpath";
import { findNode, findSegment, findTable, isLineSplice, jointsOf } from "@/core/doc";
import { projectPolyline } from "@/core/geometry";
import type { Spot } from "@/core/lineplace";
import { branchLengthMm, endpointConnector, namedNodes } from "@/core/routing";
import { wireKey } from "@/core/wirekey";
import { buildWireList } from "@/core/wirelist";
import type { MenuItem } from "./menu";
import { settleNewNode, settleNewTable } from "./separate";
import { askSplice, pickLine, type ListedLine, type SpliceQuestion } from "./spliceform";
import type { AppContext } from "@/app/context";
import type { Removed } from "@/core/rewire";
import type { HarnessDoc, Point } from "@/core/types";

type Kind = "trunks" | "wires";

/** An entry for the CAN buses that run through a branch, and one for its other wires, each only when there are any. */
export function spliceItems(app: AppContext, segmentId: string, world: Point): MenuItem[] {
  // a branch of no length only shows another splice, and has no place for one
  if (branchLengthMm(app.doc, findSegment(app.doc, segmentId)) === 0) return [];
  const item = (kind: Kind, label: string): MenuItem[] =>
    linesAt(app.doc, segmentId, kind).length
      ? [{ label: app.t(label), run: () => void spliceFlow(app, segmentId, world, kind) }]
      : [];
  return [...item("trunks", "menu.canSplice"), ...item("wires", "menu.wireSplice")];
}

/**
 * The lines of a branch to choose from. They are told apart by the nodes and cavities they
 * are between, as a connector may be renamed and a wire put on another net meanwhile.
 */
function linesAt(doc: HarnessDoc, segmentId: string, kind: Kind): ListedLine[] {
  const nodes = namedNodes(doc);
  const placeOf = (end: string): string => {
    const name = endpointConnector(end);
    return `${nodes.get(name)?.id ?? name}${end.slice(name.length)}`;
  };
  const keyOf = (line: Line): string =>
    Object.values(line.wires)
      .map((ends) => ends.map(placeOf).sort().join(" "))
      .join(" ");
  if (kind === "wires")
    return wireLines(doc, segmentId).map((line) => ({
      key: keyOf(line),
      line,
      net: line.net,
      name: line.net || line.func,
      colors: [line.color],
      ends: Object.values(line.wires)[0]!.join(" – "),
    }));
  const wires = new Map(buildWireList(doc).map((wire) => [wireKey(wire.from, wire.to), wire]));
  return canTrunks(doc, segmentId).map((line) => {
    // two buses may run between the same connectors, so they go by the names of their wires
    const own = Object.values(line.wires).flatMap(([a, b]) => wires.get(wireKey(a, b)) ?? []);
    return {
      key: keyOf(line),
      line,
      net: "",
      name: own.map((wire) => wire.net || wire.func).join(" / "),
      colors: own.map((wire) => wire.color),
      ends: line.ends.join(" – "),
    };
  });
}

/** Asks which line when there are several, and then where on it and to what. The list can be gone back to. */
async function spliceFlow(app: AppContext, segmentId: string, world: Point, kind: Kind): Promise<void> {
  const seg = findSegment(app.doc, segmentId);
  const path = seg && segmentPath(app.doc, seg);
  if (!path) return;
  const spot: Spot = { segment: segmentId, share: projectPolyline(path, world) };
  const lines = (): ListedLine[] => linesAt(app.doc, segmentId, kind);
  const listed = lines().length > 1;
  for (;;) {
    const which = app.t(kind === "trunks" ? "splice.whichBus" : "splice.whichWire");
    const chosen = listed ? await pickLine(app, which, lines) : lines()[0];
    if (!chosen) return;
    const now = (): ListedLine | undefined => lines().find(({ key }) => key === chosen.key);
    const back = await ask(app, {
      joints: Object.keys(chosen.line.wires),
      spot,
      listed,
      now: () => {
        const it = now();
        const line = [it?.name, it?.ends].filter(Boolean).join(", ");
        return it ? { title: app.t("splice.title", { line }), net: it.net, line: it.line } : null;
      },
      make: (nodes, place) =>
        trySplice(app, (doc) => {
          const line = now()?.line;
          return place && line ? spliceLine(doc, app.t, place, line, nodes) : { ok: false, reason: "gone" };
        }),
    });
    if (!back) return;
  }
}

/** Connects a splice that is there to one more connector, or several. */
export async function connectSpliceFlow(app: AppContext, spliceId: string): Promise<void> {
  await ask(app, {
    joints: jointsOf(findNode(app.doc, spliceId)),
    now: () => {
      const splice = findNode(app.doc, spliceId);
      return isLineSplice(splice)
        ? {
            title: app.t("splice.connectTitle", { name: splice!.name }),
            net: netOfSplice(app.doc, spliceId),
          }
        : null;
    },
    make: (nodes) => trySplice(app, (doc) => addLineNodes(doc, app.t, spliceId, nodes)),
  });
}

/** One undo step for the splice, the connectors made for it and where they are put. */
function trySplice(app: AppContext, change: (doc: HarnessDoc) => SpliceOutcome): SpliceOutcome {
  const { renderer, store } = app;
  let outcome: SpliceOutcome = { ok: false, reason: "gone" };
  store.edit((doc) => {
    outcome = change(doc);
    if (!outcome.ok) return;
    for (const made of outcome.made) {
      settleNewNode(doc, renderer, store.snapEnabled, made.node);
      const node = findNode(doc, made.node);
      const table = findTable(doc, made.table);
      if (node && table) Object.assign(table, { x: node.x, y: node.y + 40 });
      settleNewTable(doc, renderer, store.snapEnabled, made.table);
    }
  }, "line-splice");
  return outcome;
}

/** Puts the question and says what came of it. True to go back to the list. */
async function ask(app: AppContext, question: SpliceQuestion): Promise<boolean> {
  const answer = await askSplice(app, question);
  if (answer === "back") return true;
  if (!answer) return false;
  const { outcome, nodes } = answer;
  if (!outcome.ok) {
    app.toast.error(app.t("toast.splice.gone"));
    return false;
  }
  app.refreshProps();
  app.store.select({ type: "node", id: outcome.splice });
  tellSpliced(app, outcome, nodes.join(", "));
  return false;
}

/** Says what was joined, how to connect a splice that goes nowhere yet, and which lengths are still to be typed. */
export function tellSpliced(app: AppContext, done: SpliceOutcome & { ok: true }, node: string): void {
  const { name } = done;
  const said = [
    app.t(node ? "toast.splice.joined" : "toast.splice.alone", { node, name }),
    ...(done.unmeasured ? [app.t("toast.splice.unmeasured")] : []),
    ...(awaitsLength(app.doc, name) ? [app.t("toast.splice.noLength", { name })] : []),
  ];
  app.toast.show(said.join(". "), said.length > 1 || !node ? { duration: 12000 } : undefined);
}

/**
 * Says what deleting something cost: with a splice the line it was in, or a length typed
 * for a piece of it, and with anything the lengths of wires that are still there.
 */
export function tellRemoved(app: AppContext, { wires, unmeasured, severed, lengthsCleared }: Removed): void {
  if (severed) app.toast.show(app.t("toast.splice.severed", { n: wires }), { duration: 12000 });
  else if (unmeasured) app.toast.show(app.t("toast.splice.rejoined"), { duration: 12000 });
  if (lengthsCleared) app.toast.show(app.t("toast.lengthsCleared"));
}
