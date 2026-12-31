/**
 * What is laid over the drawing while working on it and never printed: the
 * selection, the hover, the lit net and the previews.
 */
import type { PlugTarget } from "@/app/context";
import { findNode, findSegment, findTable, nodeForTable, tableForNode } from "@/core/doc";
import { segmentPath } from "@/core/branchpath";
import type { NetHighlight } from "@/core/netview";
import type { Store } from "@/core/store";
import type { HarnessDoc, HNode, Point, Rect, Selection } from "@/core/types";
import type { Translate } from "@/i18n";
import { nodeBox } from "./connectorlayout";
import { drawPlugTarget } from "./modules";
import { palette } from "./palette";
import { el } from "./svg";
import { BEND_R, W_OUTER, filletedPath } from "./wires";

/** What the renderer is showing on top of the drawing just now. */
export interface OverlayState {
  net: NetHighlight | null;
  highlight: { nodes: ReadonlySet<string>; segments: ReadonlySet<string> } | null;
  hoverNodeId: string | null;
  branchPreviewTo: Point | null;
  joinFrom: string | null;
  plugTarget: PlugTarget | null;
  entityBBox(selection: Selection): Rect | null;
}

/**
 * The answer to a wire picked in the schematic: its road across the harness.
 *
 * Drawn like a selected branch and no louder, because it is the same kind of
 * statement (this is the thing you asked about), and a second, brighter way
 * of saying it would only compete with the selection itself.
 */
function drawHighlight(doc: HarnessDoc, highlight: OverlayState["highlight"], parent: SVGGElement): void {
  if (!highlight) return;
  for (const id of highlight.segments) drawSegmentSelection(doc, id, parent);
  for (const id of highlight.nodes) {
    const node = findNode(doc, id);
    if (!node) continue;
    el(
      "circle",
      {
        cx: node.x,
        cy: node.y,
        r: 15,
        fill: "none",
        stroke: palette().selection,
        "stroke-width": 2,
        "pointer-events": "none",
      },
      parent,
    );
  }
}

/** The lit net on the sheet: a ring on each connector it reaches, broken where a pin still has no wire. */
function drawNet(doc: HarnessDoc, net: NetHighlight, parent: SVGGElement): void {
  for (const id of net.nodes) {
    const node = findNode(doc, id);
    if (!node) continue;
    const open = net.openNodes.has(id);
    el(
      "circle",
      {
        cx: node.x,
        cy: node.y,
        r: 15,
        fill: "none",
        stroke: open ? palette().foundEdge : palette().selection,
        "stroke-width": open ? 2.6 : 2,
        ...(open ? { "stroke-dasharray": "5 4" } : {}),
      },
      parent,
    );
  }
}

/** How far over a CAN splice the handle is that is dragged to a connector. */
const JOIN_OUT = 27;

/** The handle of a CAN splice: dragged onto a connector, it joins the two. */
export function drawJoinHandle({ id, x, y }: HNode, t: Translate, parent: SVGGElement): void {
  const g = el(
    "g",
    { "data-ent": "join", "data-id": id, "data-tip": t("can.join"), style: "cursor:crosshair" },
    parent,
  );
  const line = { stroke: palette().selection, "stroke-width": 2, "stroke-linecap": "round" };
  el("line", { x1: x, y1: y - 9, x2: x, y2: y - JOIN_OUT + 9, ...line }, g);
  el(
    "circle",
    {
      cx: x,
      cy: y - JOIN_OUT,
      r: 9,
      fill: palette().selection,
      stroke: palette().bundleInner,
      "stroke-width": 1.5,
    },
    g,
  );
  const c = y - JOIN_OUT;
  el(
    "path",
    { d: `M${x - 4},${c}H${x + 4}M${x},${c - 4}V${c + 4}`, ...line, stroke: palette().bundleInner },
    g,
  );
}

/** Draws everything on top, in the order it covers. */
export function drawOverlays(
  doc: HarnessDoc,
  parent: SVGGElement,
  state: OverlayState,
  store: Store,
  t: Translate,
): void {
  if (state.net) drawNet(doc, state.net, parent);
  else drawHighlight(doc, state.highlight, parent);
  const hover = state.hoverNodeId ? findNode(doc, state.hoverNodeId) : undefined;
  if (hover) {
    el(
      "circle",
      {
        cx: hover.x,
        cy: hover.y,
        r: 15,
        fill: "rgba(61,139,253,.14)",
        stroke: palette().selection,
        "stroke-width": 1.8,
        "pointer-events": "none",
      },
      parent,
    );
  }

  // preview of the branch being drawn, from the last point placed, which is also the selected one, or of the stub
  // being pulled out of a CAN splice
  const sel = store.selection;
  const start = state.joinFrom ?? (store.tool === "branch" && sel?.type === "node" ? sel.id : null);
  if (start && state.branchPreviewTo) {
    const from = findNode(doc, start);
    const to = hover ?? state.branchPreviewTo;
    if (from) {
      el(
        "line",
        {
          x1: from.x,
          y1: from.y,
          x2: to.x,
          y2: to.y,
          stroke: palette().selection,
          "stroke-width": 2,
          "stroke-dasharray": "5 4",
          "pointer-events": "none",
        },
        parent,
      );
    }
  }

  if (state.plugTarget) {
    const { place, fits } = state.plugTarget;
    const label = fits ? t("module.release") : t("module.wrongType");
    drawPlugTarget(place, label, fits, parent);
  }

  for (const sel of store.selected()) drawOneSelection(doc, sel, state, parent);
}

/**
 * A selected branch, lit along its own line and no wider than it needs to be.
 *
 * One stroke, tight to the cable. It used to carry a soft halo spreading well
 * past the bundle and a ring at each end, and between them they took up more
 * of the sheet than the branch does: on a drawing where branches run close
 * together the glow reached the neighbours and the rings sat on top of
 * whatever met at the junction. What has to be visible is which branch is
 * selected, and the branch itself is the thing that says it.
 *
 * Nothing is dashed, so nothing here can be read as a wire.
 */
function drawSegmentSelection(doc: HarnessDoc, segId: string, parent: SVGGElement): void {
  const seg = findSegment(doc, segId);
  const path = seg ? segmentPath(doc, seg) : null;
  if (!path) return;
  el(
    "path",
    {
      d: filletedPath(path, BEND_R),
      fill: "none",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      stroke: palette().selection,
      "stroke-width": W_OUTER + 2,
      opacity: 0.55,
    },
    parent,
  );
}

/**
 * Everything selected, drawn the same way whether one element or several were
 * picked. Ctrl adds to the selection and the elements it adds are not lesser
 * ones, so they get the same outline rather than a fainter one.
 */
function drawOneSelection(doc: HarnessDoc, sel: Selection, state: OverlayState, parent: SVGGElement): void {
  // A branch is a line, so it is lit along its length rather than boxed. A
  // rectangle round a diagonal branch encloses mostly empty sheet, and its
  // dashed edges run alongside the strands closely enough to be mistaken for
  // one of them, which defeats the preview it sits on top of.
  if (sel.type === "segment") {
    drawSegmentSelection(doc, sel.id, parent);
    return;
  }

  const box = state.entityBBox(sel);
  if (!box) return;
  el(
    "rect",
    {
      x: box.x,
      y: box.y,
      width: box.w,
      height: box.h,
      fill: "none",
      stroke: palette().selection,
      "stroke-width": 1.6,
      "stroke-dasharray": "6 4",
      rx: 4,
    },
    parent,
  );

  // table to connector link: the twin element is highlighted as well
  const linked = linkedBBox(doc, sel, state);
  if (!linked) return;
  el(
    "rect",
    {
      x: linked.x,
      y: linked.y,
      width: linked.w,
      height: linked.h,
      fill: "none",
      stroke: palette().selection,
      "stroke-width": 1.4,
      "stroke-dasharray": "2 4",
      rx: 4,
      opacity: 0.55,
    },
    parent,
  );
}

function linkedBBox(doc: HarnessDoc, sel: Selection, state: OverlayState): Rect | null {
  if (sel.type === "node") {
    const table = tableForNode(doc, sel.id);
    return table ? state.entityBBox({ type: "table", id: table.id }) : null;
  }
  if (sel.type === "table") {
    const table = findTable(doc, sel.id);
    const node = table ? nodeForTable(doc, table) : undefined;
    return node ? nodeBox(node) : null;
  }
  return null;
}
