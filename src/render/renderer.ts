import type { PlugTarget, RendererApi } from "@/app/context";
import { colorOf, isLightColor } from "@/core/colors";
import {
  FACINGS,
  facingVector,
  findInline,
  findNode,
  findSegment,
  findTable,
  isLineSplice,
  mateOf,
  nodeDegree,
  nodeForTable,
  segmentEnds,
  segmentsOf,
  tableForNode,
} from "@/core/doc";
import { branchDirection, segmentPath } from "@/core/branchpath";
import { isOrphanTable } from "@/core/cavity";
import { alongPolyline, clamp, dist, readableAngle } from "@/core/geometry";
import { mateHasProblem } from "@/core/mates";
import type { MateCheck } from "@/core/mates";
import { findModule, hasProblem, moduleShape, wrongPins } from "@/core/modules";
import type { SocketCheck } from "@/core/modules";
import type { NetHighlight } from "@/core/netview";
import { branchLengthMm } from "@/core/routing";
import { SQUARE, niceNumber, scaleState } from "@/core/scale";
import type { Store } from "@/core/store";
import type { HarnessDoc, HNode, Inline, Point, Rect, Segment, Selection, Table } from "@/core/types";
import type { Translate } from "@/i18n";
import {
  JOINT_ARROW,
  attachAngle,
  labelPlace,
  labelReach,
  labelText,
  mouthOf,
  nodeBox,
  plugOf,
  tagPlace,
} from "./connectorlayout";
import { drawJoinHandle, drawOverlays } from "./overlays";
import { drawJunctionBoot } from "./boot";
import { connectorSymbol } from "./connectors";
import { drawModule, drawPlug, drawWarning } from "./modules";
import { tableDiagnostics } from "./tableDiagnostics";
import { withoutScreenMarks } from "./screenonly";
import { drawTable, drawTableNote, setSuggestions, tableSize } from "./tables";
import { isWaiting } from "@/core/canbus";
import { canBeOnLine } from "@/core/cansplice";
import { drawTag, drawTagNote, tagBox } from "./tabletag";
import { isCollapsed } from "@/core/collapse";
import type { FoundMarks } from "./tables";
import { el, text, textWidth } from "./svg";
import { NET_DIM, palette, withPaper } from "./palette";
import { centered, ViewportLayout } from "./viewport";
import { BEND_R, W_OUTER, drawWirePreview, fillet, filletedPath } from "./wires";
import type { Sight } from "./wires";

/* ---------------- rendering constants ---------------- */

/** The inner line of the branch double line and the transparent hit area. */
const W_INNER = 5.5;
const W_HIT = 16;
/** Radius of the invisible circle that makes a junction grabbable. */
const NODE_HIT_R = 11;
/** The buttons that point a connector: how far past its nose, and how big. */
const FACE_PICK_OUT = 26;
const FACE_PICK_R = 11;
/** Size of the handle a bend is dragged by, shown only on a selected branch. */
const BEND_HANDLE_R = 5;
const ZOOM = { min: 0.15, max: 4, fit: 2 };
/** Margin around the content, in document units. */
const CONTENT_MARGIN = 70;
/** Box used when the document is empty. */
const EMPTY_BOX: Rect = { x: 0, y: 0, w: 800, h: 600 };

/** A point `by` along the way from `from` towards `toward`. */
function stepFrom(from: Point, toward: Point, by: number): Point {
  const len = dist(from, toward);
  if (!len) return { ...from };
  return { x: from.x + ((toward.x - from.x) / len) * by, y: from.y + ((toward.y - from.y) / len) * by };
}

const gridPattern = (): string =>
  '<pattern id="gridP" width="20" height="20" patternUnits="userSpaceOnUse">' +
  `<path d="M20 0H0V20" fill="none" stroke="${palette().grid}" stroke-width="1"/></pattern>`;

export interface RendererOptions {
  store: Store;
  t: Translate;
  svg: SVGSVGElement;
  world: SVGGElement;
  zoomLabel?: HTMLElement | null;
}

/** Coalesce redraws into one SVG rebuild per frame. */
export class Renderer implements RendererApi {
  hoverNodeId: string | null = null;
  branchPreviewTo: Point | null = null;
  joinFrom: string | null = null;
  highlight: { nodes: ReadonlySet<string>; segments: ReadonlySet<string> } | null = null;
  net: NetHighlight | null = null;
  pin: { table: string; cavity: string } | null = null;
  /** what Find has turned up in the tables, while the Find panel is open */
  found: FoundMarks | null = null;
  plugTarget: PlugTarget | null = null;

  private readonly store: Store;
  private readonly t: Translate;
  private readonly svg: SVGSVGElement;
  private readonly world: SVGGElement;
  private readonly zoomLabel: HTMLElement | null;

  private frame: number | null = null;
  /** Grid box during export; outside export the grid is unbounded. */
  private exportRect: Rect | null = null;
  private readonly layout: ViewportLayout;

  constructor(opts: RendererOptions) {
    this.store = opts.store;
    this.t = opts.t;
    this.svg = opts.svg;
    this.layout = new ViewportLayout(
      () => this.svg.getBoundingClientRect(),
      () => this.contentBBox(true),
      ZOOM,
    );
    this.world = opts.world;
    this.zoomLabel = opts.zoomLabel ?? null;
  }

  /* ---------------- draw cycle ---------------- */

  requestRedraw(): void {
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.redrawNow();
    });
  }

  redrawNow(): void {
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    this.draw();
  }

  private draw(): void {
    // The export uses its own bounds and must leave the working view untouched.
    if (this.exportRect === null) {
      const resized = this.layout.resize(this.store.view);
      if (resized) this.store.setView(resized);
    }
    const doc = this.store.doc;
    const view = this.store.view;
    const exporting = this.exportRect !== null;
    const world = this.world;

    world.replaceChildren();
    world.setAttribute("transform", `translate(${view.x},${view.y}) scale(${view.k})`);

    // The grid is a pattern defined in the document, so its colour has to be
    // realigned with the theme, or it would stay the light one from the HTML and on
    // a dark background it would swamp the drawing.
    this.svg.querySelector("#gridP path")?.setAttribute("stroke", palette().grid);

    const grid = this.exportRect ?? { x: -5000, y: -5000, w: 12000, h: 12000 };
    el(
      "rect",
      { x: grid.x, y: grid.y, width: grid.w, height: grid.h, fill: "url(#gridP)", "pointer-events": "none" },
      world,
    );

    // layer order is the visual contract: whatever comes later covers
    // notes on the state of a table are behind all of it, and in the way of nothing
    const gNotes = el("g", {}, world);
    const gTables = el("g", {}, world);
    const gSegOuter = el("g", {}, world);
    const gSegInner = el("g", {}, world);
    const gBoot = el("g", {}, world);
    const gJunctions = el("g", {}, world);
    // Strands run over the bundle and over the junction boots, so a wire is
    // followed from end to end without disappearing under every fitting on the
    // way. They stay under the dimensions and the inline labels, which is why
    // the branch labels have a layer of their own up here rather than sitting
    // with the branch that owns them.
    const gStrands = el("g", { "pointer-events": "none" }, world);
    // a branch that crosses a module goes behind it, and so do its wires
    const gModules = el("g", {}, world);
    const gSegLabels = el("g", {}, world);
    const gInlines = el("g", {}, world);
    const gConnectors = el("g", {}, world);
    const gOverlay = el("g", { "pointer-events": "none" }, world);

    // With a net lit everything else steps back. What is dimmed is drawn first
    // in a layer of its own, so nothing faint ever lies over what is lit.
    const net = exporting ? null : this.net;
    const faded = new Map<SVGGElement, SVGGElement>();
    const layer = (g: SVGGElement, lit: boolean): SVGGElement => {
      if (!net || lit) return g;
      let dim = faded.get(g);
      if (!dim) {
        dim = document.createElementNS("http://www.w3.org/2000/svg", "g");
        dim.setAttribute("opacity", String(NET_DIM));
        g.prepend(dim);
        faded.set(g, dim);
      }
      return dim;
    };
    const { wireErrors, plugged, matings, offers, marksFor } = tableDiagnostics(doc, exporting);
    // an export leaves them be, for the screen to come back to
    if (!exporting) for (const table of doc.tables) setSuggestions(table, offers.get(table.id));
    for (const table of doc.tables) {
      if (isCollapsed(table)) continue;
      const current = this.found?.current;
      drawTableNote(table, layer(gNotes, !!net?.rows.has(table.id)));
      drawTable(
        table,
        doc.meta,
        this.t,
        layer(gTables, !!net?.rows.has(table.id)),
        wireErrors.get(table.id),
        exporting ? undefined : this.found?.tables.get(table.id),
        current?.startsWith(table.id + "|") ? current.slice(table.id.length + 1) : undefined,
        !exporting && isOrphanTable(doc, table),
        {
          ...marksFor(table.id),
          lit: net?.rows.get(table.id),
          picked: !exporting && this.pin?.table === table.id ? this.pin.cavity : undefined,
          exporting,
        },
      );
    }
    for (const module of doc.modules ?? [])
      drawModule(doc, module, this.t, layer(gModules, false), exporting);
    const litSegment = (id: string): boolean => !!net?.segments.has(id);
    /** nodes on the net, and the junctions its branches meet at */
    const litNode = (id: string): boolean =>
      !!net && (net.nodes.has(id) || segmentsOf(doc, id).some((s) => net.segments.has(s.id)));
    for (const seg of doc.segments) {
      const lit = litSegment(seg.id);
      this.drawSegment(doc, seg, layer(gSegOuter, lit), layer(gSegInner, lit), layer(gSegLabels, lit));
    }
    this.drawBends(doc, (id) => {
      const lit = segmentsOf(doc, id).every((s) => litSegment(s.id));
      return [layer(gSegOuter, lit), layer(gSegInner, lit)];
    });
    if (!exporting) drawWirePreview(doc, net ?? this.store.selection, gStrands, this.sight());
    for (const node of doc.nodes) drawJunctionBoot(doc, node, layer(gBoot, litNode(node.id)));
    for (const node of doc.nodes) {
      if (node.kind !== "connector") this.drawJunction(doc, node, layer(gJunctions, litNode(node.id)));
    }
    for (const inline of doc.inlines) this.drawInline(doc, inline, layer(gInlines, litSegment(inline.seg)));
    this.drawJoints(doc, layer(gConnectors, false));
    for (const node of doc.nodes) {
      if (node.kind === "connector") this.drawConnector(doc, node, layer(gConnectors, litNode(node.id)));
    }

    // folded tables, on top of the connectors they are the tags of
    for (const table of doc.tables) {
      if (!isCollapsed(table)) continue;
      const place = tagPlace(doc, table);
      const rowsLit = !!net?.rows.has(table.id);
      const lit = rowsLit || (!!place && litNode(place.node.id));
      drawTagNote(table, place, layer(gNotes, lit));
      drawTag(table, place, this.t, layer(gConnectors, lit), {
        lit: rowsLit,
        found: !exporting && !!this.found?.tables.has(table.id),
        error: !!wireErrors.get(table.id)?.size || (!exporting && isOrphanTable(doc, table)),
        exporting,
      });
    }

    for (const check of plugged) if (hasProblem(check)) this.drawPlugWarning(doc, check, gConnectors);
    for (const check of matings) if (mateHasProblem(check)) this.drawMateWarning(doc, check, gConnectors);

    // the four ways to point a connector, offered only on the one selected and
    // never in an export: it is a control, not part of the drawing
    const picked = this.store.selection;
    if (!exporting && picked?.type === "node") {
      const node = findNode(doc, picked.id);
      if (node && canBeOnLine(doc, node)) drawJoinHandle(node, this.t, gConnectors);
      else if (node?.kind === "connector" && !isLineSplice(node) && !plugOf(doc, node.id))
        this.drawFacingPicker(node, gConnectors);
    }
    // what a splice on a line is joined to a connector by, on one that is selected or goes nowhere yet
    if (!exporting)
      for (const table of doc.tables) {
        const splice = table.tag === undefined ? undefined : nodeForTable(doc, table);
        if (splice && (isWaiting(table.tag!) || this.store.isSelected({ type: "node", id: splice.id })))
          drawJoinHandle(splice, this.t, gConnectors);
      }

    this.drawScaleBar(doc, gSegLabels);
    if (!exporting) drawOverlays(doc, gOverlay, this, this.store, this.t);

    if (this.zoomLabel) {
      this.zoomLabel.textContent = this.t("canvas.zoom", { percent: Math.round(view.k * 100) });
    }
  }

  /**
   * The window on the drawing, in the drawing's own units.
   *
   * Only the strands use it, and only to leave out what cannot be seen: they
   * are the one thing on the sheet whose cost is set by the length of what is
   * drawn rather than by how many things there are, so they are the one thing
   * worth measuring the window for.
   */
  private sight(): Sight {
    const box = this.svg.getBoundingClientRect();
    const view = this.store.view;
    const k = view.k || 1;
    return {
      scale: k,
      visible: { x: -view.x / k, y: -view.y / k, w: box.width / k, h: box.height / k },
    };
  }

  /* ---------------- branches ---------------- */

  /**
   * How far back a branch stops short of a node so a fillet can take the turn.
   * Zero unless exactly two branches meet there, and never more than half the
   * branch, so a short stretch between two bends cannot be eaten from both ends.
   */
  private bendInset(doc: HarnessDoc, nodeId: string, ownLength: number): number {
    const attached = segmentsOf(doc, nodeId);
    if (attached.length !== 2) return 0;
    const halves = attached.map((s) => {
      const e = segmentEnds(doc, s);
      return e ? Math.hypot(e[1].x - e[0].x, e[1].y - e[0].y) / 2 : 0;
    });
    return Math.min(BEND_R, ownLength / 2, ...halves);
  }

  /**
   * Fillets at the nodes where one run simply changes direction.
   *
   * Only where exactly two branches meet. Where three or more do, the boot is
   * the fitting and a fillet under it would be invisible anyway.
   *
   * The cut is `BEND_R` from `wires.ts` and the arc follows from it, which is
   * the same thing the strands inside the bundle are drawn on: a cable that
   * bends on one radius with its own wires on another reads as a mistake before
   * you can say why.
   */
  private drawBends(doc: HarnessDoc, layersFor: (nodeId: string) => [SVGGElement, SVGGElement]): void {
    for (const node of doc.nodes) {
      const attached = segmentsOf(doc, node.id);
      if (attached.length !== 2) continue;

      const arms: Point[] = [];
      for (const seg of attached) {
        // the way the cable leaves, which on a branch that bends is not the way
        // its far end lies
        const dir = branchDirection(doc, seg, node.id);
        const path = segmentPath(doc, seg);
        if (!dir || !path) continue;
        if (seg.b === node.id) path.reverse();
        const r = this.bendInset(doc, node.id, dist(path[0]!, path[1] ?? path[0]!));
        arms.push({ x: node.x + dir.x * r, y: node.y + dir.y * r });
      }
      if (arms.length !== 2) continue;

      const [outer, inner] = layersFor(node.id);
      const d = `M${arms[0]!.x},${arms[0]!.y} ${fillet(arms[0]!, node, arms[1]!)}`;
      const shape = { d, fill: "none", "stroke-linecap": "round", "pointer-events": "none" };
      el("path", { ...shape, stroke: palette().bundleOuter, "stroke-width": W_OUTER }, outer);
      el("path", { ...shape, stroke: palette().bundleInner, "stroke-width": W_INNER }, inner);
    }
  }

  private drawSegment(
    doc: HarnessDoc,
    seg: Segment,
    outer: SVGGElement,
    inner: SVGGElement,
    labels: SVGGElement,
  ): void {
    const path = segmentPath(doc, seg);
    const ends = segmentEnds(doc, seg);
    if (!path || !ends) return;
    const [a, b] = ends;

    // The drawn run stops short of the node so a fillet can take the turn there;
    // the hit run does not, so the branch stays grabbable right up to it. Bends
    // along the way are turned on the same fillet, so a branch that changes
    // direction looks the same whether it does it at a node or on its own.
    const trimmed = [...path];
    const first = trimmed[0]!;
    const second = trimmed[1]!;
    const beforeLast = trimmed[trimmed.length - 2]!;
    const last = trimmed[trimmed.length - 1]!;
    trimmed[0] = stepFrom(first, second, this.bendInset(doc, a.id, dist(first, second)));
    trimmed[trimmed.length - 1] = stepFrom(
      last,
      beforeLast,
      this.bendInset(doc, b.id, dist(beforeLast, last)),
    );

    const d = filletedPath(trimmed, BEND_R);
    const shape = { d, fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" };

    el(
      "path",
      { ...shape, stroke: palette().bundleOuter, "stroke-width": W_OUTER, "pointer-events": "none" },
      outer,
    );
    el(
      "path",
      { ...shape, stroke: palette().bundleInner, "stroke-width": W_INNER, "pointer-events": "none" },
      inner,
    );
    // invisible thick run: the branch stays grabbable with a fingertip too
    el(
      "path",
      {
        d: filletedPath(path, BEND_R),
        fill: "none",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        stroke: "transparent",
        "stroke-width": W_HIT,
        "data-ent": "segment",
        "data-id": seg.id,
        style: "cursor:pointer",
      },
      inner,
    );

    // the bends are handles only while the branch is selected: shown always they
    // would speckle the drawing with dots that mean nothing to whoever reads it
    if (this.store.isSelected({ type: "segment", id: seg.id })) {
      (seg.points ?? []).forEach((p, i) => {
        el(
          "circle",
          {
            cx: p.x,
            cy: p.y,
            r: BEND_HANDLE_R,
            fill: palette().bundleInner,
            stroke: palette().selection,
            "stroke-width": 2,
            "data-ent": "bend",
            "data-id": seg.id,
            "data-bend": i,
            style: "cursor:move",
          },
          inner,
        );
      });
    }

    // the stub that shows a splice has no length to give, and says nothing
    const len = branchLengthMm(doc, seg) === 0 ? "" : seg.len;
    // with the scale on, a branch that could not be drawn to it has to say so,
    // on paper too: a formboard is measured with a ruler
    const offScale = doc.scale?.on && scaleState(doc, seg) !== "true" ? this.t("scale.nts") : "";
    const label = [len, seg.refs, offScale].filter(Boolean).join(" ");
    if (!label) return;

    // halfway along the run it actually takes, not halfway between its ends
    const middle = alongPolyline(path, 0.5);
    const angle = middle.angle;
    let nx = -Math.sin(angle);
    let ny = Math.cos(angle);
    // the label always sits above the branch, whichever way it was drawn
    if (ny > 0) {
      nx = -nx;
      ny = -ny;
    }
    const lx = middle.point.x + nx * 14;
    const ly = middle.point.y + ny * 14;
    const deg = readableAngle(angle);
    const rotate = `rotate(${deg} ${lx} ${ly})`;

    text(
      lx,
      ly,
      label,
      {
        "font-size": 12,
        fill: palette().text,
        "text-anchor": "middle",
        transform: rotate,
        "data-ent": "segment",
        "data-id": seg.id,
        style: "cursor:pointer",
      },
      labels,
    );

    // only the length is underlined, which sets it apart from note references
    if (len) {
      const start = lx - textWidth(label, 12) / 2;
      el(
        "line",
        {
          x1: start,
          y1: ly + 2.5,
          x2: start + textWidth(len, 12),
          y2: ly + 2.5,
          stroke: palette().text,
          "stroke-width": 1,
          transform: rotate,
          "pointer-events": "none",
        },
        labels,
      );
    }
  }

  /**
   * The scale, as a bar with a length on it. A bar and not a ratio, because the
   * drawing is shrunk to fit a page when it is printed, and the bar with it.
   */
  private drawScaleBar(doc: HarnessDoc, parent: SVGGElement): void {
    const { scale } = doc;
    if (!scale?.on || !doc.segments.length) return;
    const mm = niceNumber(scale.mmPerSquare * 5);
    const width = (mm / scale.mmPerSquare) * SQUARE;
    const box = this.contentBBox();
    const x = box.x + 24;
    const y = box.y + box.h - 22;
    const stroke = { stroke: palette().text, "stroke-width": 1.4, fill: "none", "pointer-events": "none" };
    el("path", { ...stroke, d: `M${x},${y - 6} V${y} H${x + width} V${y - 6}` }, parent);
    text(
      x + width / 2,
      y - 5,
      this.t("scale.bar", { mm }),
      { "font-size": 11, fill: palette().text, "text-anchor": "middle", "pointer-events": "none" },
      parent,
    );
  }

  /* ---------------- nodes ---------------- */

  private drawJunction(doc: HarnessDoc, node: HNode, parent: SVGGElement): void {
    // the small square is only for a lone node; otherwise the boot is enough
    if (nodeDegree(doc, node.id) === 0) {
      el(
        "rect",
        {
          x: node.x - 4.5,
          y: node.y - 4.5,
          width: 9,
          height: 9,
          fill: palette().bundleInner,
          stroke: palette().bundleOuter,
          "stroke-width": 1.4,
          "data-ent": "node",
          "data-id": node.id,
          style: "cursor:move",
        },
        parent,
      );
    }
    el(
      "circle",
      {
        cx: node.x,
        cy: node.y,
        r: NODE_HIT_R,
        fill: "transparent",
        "data-ent": "node",
        "data-id": node.id,
        style: "cursor:move",
      },
      parent,
    );
  }

  /** The yellow mark on a connector that is not wired as its module needs; pressing it says which pins. */
  private drawPlugWarning(doc: HarnessDoc, check: SocketCheck, parent: SVGGElement): void {
    const place = plugOf(doc, check.node.id);
    if (!place) return;
    const n = wrongPins(check).length;
    const g = drawWarning(place.plug.x + 1, place.plug.y + 3, 10, parent);
    const attrs = {
      "data-ent": "node",
      "data-id": check.node.id,
      "data-plugwarn": check.node.id,
      "data-tip": n
        ? this.t(n === 1 ? "module.warn.one" : "module.warn.many", { n, name: check.module.name })
        : this.t("module.wrongType"),
      style: "cursor:pointer",
    };
    for (const [name, value] of Object.entries(attrs)) g.setAttribute(name, value);
  }

  /** The room a table takes on the sheet: its tag's, while it is folded. */
  private tableRect(doc: HarnessDoc, table: Table, withNote = false): Rect {
    if (isCollapsed(table)) return tagBox(table, tagPlace(doc, table), withNote);
    return { x: table.x, y: table.y, ...tableSize(table, doc.meta, this.t, withNote) };
  }

  /**
   * The four ways a selected connector can be pointed, offered on the sheet.
   *
   * On the sheet and not in a menu, because it is a thing you look at while you
   * decide: the answer is which way the drawing reads better, and that is only
   * visible with the drawing in front of you. Only on a connector, and only
   * while it is the one selected, so nothing is added to what is on show the
   * rest of the time.
   */
  private drawFacingPicker(node: HNode, parent: SVGGElement): void {
    const reach = (connectorSymbol(node.style)?.tip ?? 40) + FACE_PICK_OUT;
    for (const facing of FACINGS) {
      const away = facingVector(facing);
      const cx = node.x + away.x * reach;
      const cy = node.y + away.y * reach;
      const on = node.facing === facing;
      const g = el(
        "g",
        {
          "data-ent": "facing",
          "data-id": node.id,
          "data-facing": facing,
          style: "cursor:pointer",
        },
        parent,
      );
      el(
        "circle",
        {
          cx,
          cy,
          r: FACE_PICK_R,
          fill: on ? palette().selection : palette().bundleInner,
          stroke: palette().selection,
          "stroke-width": 1.6,
          opacity: on ? 1 : 0.9,
        },
        g,
      );
      // an arrow pointing the way this choice would turn the connector
      const tip = { x: cx + away.x * FACE_PICK_R * 0.55, y: cy + away.y * FACE_PICK_R * 0.55 };
      const back = { x: cx - away.x * FACE_PICK_R * 0.3, y: cy - away.y * FACE_PICK_R * 0.3 };
      const wing = FACE_PICK_R * 0.42;
      el(
        "path",
        {
          d:
            `M${back.x - away.y * wing},${back.y + away.x * wing} L${tip.x},${tip.y} ` +
            `L${back.x + away.y * wing},${back.y - away.x * wing}`,
          fill: "none",
          stroke: on ? palette().bundleInner : palette().selection,
          "stroke-width": 2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "pointer-events": "none",
        },
        g,
      );
    }
  }

  /**
   * The joints, drawn once each as an arrow with a head at both ends.
   *
   * A mated pair is not a wire and must not be drawn as one: nothing is cut to
   * this length and no colour runs along it. An arrow says the two connectors
   * plug into each other and says it in both directions, which is right:
   * neither of them is the source.
   *
   * It is drawn from nose to nose rather than centre to centre, so the arrow
   * occupies the gap the two connectors leave between them and does not run
   * back through the bodies.
   */
  private drawJoints(doc: HarnessDoc, parent: SVGGElement): void {
    for (const node of doc.nodes) {
      const other = mateOf(doc, node.id);
      // once per pair, from whichever end the document lists first
      if (!other || doc.nodes.indexOf(other) < doc.nodes.indexOf(node)) continue;

      // Each end starts at the nose of its connector and leaves along the axis
      // that connector faces, because that is the direction it plugs in: an
      // arrow cutting diagonally across from one body to the other says the two
      // are near each other, which is not what a joint is. Where the two axes
      // do not line up the curve takes up the difference.
      const a = mouthOf(doc, node);
      const b = mouthOf(doc, other);
      const span = dist(a.at, b.at);
      if (span <= JOINT_ARROW * 2.5) continue; // nose to nose: the pairing is plain to see

      const reach = clamp(span * 0.45, JOINT_ARROW * 2, 90);
      const line = {
        stroke: palette().textDim,
        "stroke-width": 1.6,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "pointer-events": "none",
        fill: "none",
      };
      el(
        "path",
        {
          ...line,
          d:
            `M${a.at.x.toFixed(1)},${a.at.y.toFixed(1)} ` +
            `C${(a.at.x + a.away.x * reach).toFixed(1)},${(a.at.y + a.away.y * reach).toFixed(1)} ` +
            `${(b.at.x + b.away.x * reach).toFixed(1)},${(b.at.y + b.away.y * reach).toFixed(1)} ` +
            `${b.at.x.toFixed(1)},${b.at.y.toFixed(1)}`,
        },
        parent,
      );

      // a head at each nose, pointing into its own connector: neither end of a
      // joint is the source, and the arrow lies along the axis it arrives on
      for (const end of [a, b]) {
        const back = { x: end.away.x * JOINT_ARROW, y: end.away.y * JOINT_ARROW };
        const wing = JOINT_ARROW * 0.5;
        el(
          "path",
          {
            ...line,
            d:
              `M${(end.at.x + back.x - end.away.y * wing).toFixed(1)},${(end.at.y + back.y + end.away.x * wing).toFixed(1)} ` +
              `L${end.at.x.toFixed(1)},${end.at.y.toFixed(1)} ` +
              `L${(end.at.x + back.x + end.away.y * wing).toFixed(1)},${(end.at.y + back.y - end.away.x * wing).toFixed(1)}`,
          },
          parent,
        );
      }
    }
  }

  /** The same yellow mark where two mated connectors meet, when they are not on the same nets. */
  private drawMateWarning(doc: HarnessDoc, check: MateCheck, parent: SVGGElement): void {
    const [a, b] = check.nodes;
    const [from, to] = [mouthOf(doc, a), mouthOf(doc, b)];
    // on the arrow between them, whichever way it bends; plugged together there is no arrow
    const span = dist(from.at, to.at);
    const bend = span <= JOINT_ARROW * 2.5 ? 0 : clamp(span * 0.45, JOINT_ARROW * 2, 90) * 0.375;
    const n = check.wrong.length;
    const g = drawWarning(
      (from.at.x + to.at.x) / 2 + (from.away.x + to.away.x) * bend,
      (from.at.y + to.at.y) / 2 + (from.away.y + to.away.y) * bend,
      10,
      parent,
    );
    const attrs = {
      "data-ent": "node",
      "data-id": a.id,
      "data-plugwarn": a.id,
      "data-tip": n
        ? this.t(n === 1 ? "mate.warn.one" : "mate.warn.many", { n, a: a.name, b: b.name })
        : this.t("mate.wrongType", { a: a.name, b: b.name }),
      style: "cursor:pointer",
    };
    for (const [name, value] of Object.entries(attrs)) g.setAttribute(name, value);
  }

  private drawConnector(doc: HarnessDoc, node: HNode, parent: SVGGElement): void {
    const angle = attachAngle(doc, node);
    const symbol = connectorSymbol(node.style) ?? connectorSymbol("plug");
    const plug = plugOf(doc, node.id);

    const g = el(
      "g",
      {
        transform: `translate(${node.x},${node.y})`,
        "data-ent": "node",
        "data-id": node.id,
        style: "cursor:move",
      },
      parent,
    );
    // the symbol is drawn with the wire entering from the right, so rotating the group is enough
    if (plug) {
      // plugged in it is drawn as wide as its socket, which it fills
      drawPlug(plug, el("g", { transform: `translate(${-node.x},${-node.y})` }, g));
    } else {
      const rotated = el("g", { transform: `rotate(${(angle * 180) / Math.PI})` }, g);
      symbol?.draw(rotated);
    }

    const label = labelText(node);
    // folded, its table is a tag that says the name
    const table = tableForNode(doc, node.id);
    if (!label || (table && isCollapsed(table))) return;

    // The label follows the connector axis past the nose, where it overlaps no
    // corner, except when something else needs that axis: the arrow of a joint
    // leaves along it, and so do the four buttons that point a connector. Then
    // it goes over the body instead, and always upwards whichever way the
    // connector faces, so a pair reads as a pair rather than as two names with
    // a line drawn through them.
    const busy = !!mateOf(doc, node.id) || this.store.isSelected({ type: "node", id: node.id });
    const at = labelPlace(doc, node, busy);

    text(
      at.x,
      at.y + 4,
      label,
      {
        "font-size": 12.5,
        "font-weight": 600,
        // the body of a plugged connector is as light on the dark sheet as on paper
        fill: plug ? "#222222" : palette().text,
        "text-anchor": "middle",
        "data-ent": "node",
        "data-id": node.id,
        style: "cursor:move",
      },
      parent,
    );
  }

  /** Where the names of the connectors are written, for what must not cover them. */
  nameRects(): Rect[] {
    const doc = this.store.doc;
    return doc.nodes
      .filter((node) => node.kind === "connector" && labelReach(node))
      .map((node) => {
        const { x, y } = labelPlace(doc, node, !!mateOf(doc, node.id));
        const w = textWidth(labelText(node), 12.5, true);
        return { x: x - w / 2, y: y - 8, w, h: 16 };
      });
  }

  /* ---------------- labels on the branch ---------------- */

  private drawInline(doc: HarnessDoc, inline: Inline, parent: SVGGElement): void {
    const seg = findSegment(doc, inline.seg);
    const path = seg ? segmentPath(doc, seg) : null;
    if (!path) return;

    // a fraction of the way along the run, so a label keeps its place on a
    // branch that bends and lies along the leg it has landed on
    const at = alongPolyline(path, inline.t);
    const x = at.point.x;
    const y = at.point.y;
    const deg = readableAngle(at.angle);
    const label = inline.text;
    const w = Math.max(26, textWidth(label, 11, true) + 12);
    const h = 15;
    const fill = colorOf(inline.color) ?? (inline.color || "#e8942a");

    const g = el(
      "g",
      {
        transform: `translate(${x},${y}) rotate(${deg})`,
        "data-ent": "inline",
        "data-id": inline.id,
        style: "cursor:move",
      },
      parent,
    );
    el(
      "rect",
      { x: -w / 2, y: -h / 2, width: w, height: h, rx: 3, fill, stroke: palette().text, "stroke-width": 1 },
      g,
    );
    text(
      0,
      3.8,
      label,
      {
        "font-size": 10.5,
        "font-weight": 600,
        "text-anchor": "middle",
        fill: isLightColor(fill) ? "#222" : palette().bundleInner,
      },
      g,
    );
  }

  private tableBox(doc: HarnessDoc, id: string, withNote: boolean): Rect | null {
    const table = findTable(doc, id);
    if (!table) return null;
    const { x, y, w, h } = this.tableRect(doc, table, withNote);
    return { x: x - 4, y: y - 4, w: w + 8, h: h + 8 };
  }

  /* ---------------- riquadri ---------------- */

  /** The room something takes. The note of a table is on screen only, and is left out unless `withNote`. */
  entityBBox(selection: Selection, withNote = false): Rect | null {
    const doc = this.store.doc;
    if (selection.type === "node") {
      const node = findNode(doc, selection.id);
      if (!node) return null;
      const plug = plugOf(doc, node.id)?.plug;
      if (plug) return plug;
      const box = nodeBox(node);
      const table = tableForNode(doc, node.id);
      if (!table || !isCollapsed(table)) return box;
      // the tag goes wherever the connector does, and is part of it
      const tag = this.tableRect(doc, table, withNote);
      const x = Math.min(box.x, tag.x);
      const y = Math.min(box.y, tag.y);
      return {
        x,
        y,
        w: Math.max(box.x + box.w, tag.x + tag.w) - x,
        h: Math.max(box.y + box.h, tag.y + tag.h) - y,
      };
    }
    if (selection.type === "segment") {
      const seg = findSegment(doc, selection.id);
      const path = seg ? segmentPath(doc, seg) : null;
      if (!path) return null;
      const xs = path.map((p) => p.x);
      const ys = path.map((p) => p.y);
      return {
        x: Math.min(...xs) - 10,
        y: Math.min(...ys) - 10,
        w: Math.max(...xs) - Math.min(...xs) + 20,
        h: Math.max(...ys) - Math.min(...ys) + 20,
      };
    }
    if (selection.type === "inline") {
      const inline = findInline(doc, selection.id);
      const seg = inline ? findSegment(doc, inline.seg) : undefined;
      const path = seg ? segmentPath(doc, seg) : null;
      if (!inline || !path) return null;
      const at = alongPolyline(path, inline.t).point;
      return { x: at.x - 30, y: at.y - 14, w: 60, h: 28 };
    }
    if (selection.type === "module") {
      const module = findModule(doc, selection.id);
      if (!module) return null;
      const { x, y, w, h } = moduleShape(doc, module).box;
      return { x: x - 5, y: y - 5, w: w + 10, h: h + 10 };
    }
    return this.tableBox(doc, selection.id, withNote);
  }

  selectionBBox(): Rect | null {
    const sel = this.store.selection;
    return sel ? this.entityBBox(sel) : null;
  }

  /** All of the drawing, and with `withNotes` the notes of the screen on it. */
  contentBBox(withNotes = false): Rect {
    const doc = this.store.doc;
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    const add = (x: number, y: number): void => {
      x1 = Math.min(x1, x);
      y1 = Math.min(y1, y);
      x2 = Math.max(x2, x);
      y2 = Math.max(y2, y);
    };

    for (const node of doc.nodes) {
      add(node.x, node.y);
      if (node.kind !== "connector") continue;
      // a name longer than the margin runs off the end of the page otherwise
      const angle = attachAngle(doc, node);
      const past = labelReach(node) + 8 - CONTENT_MARGIN;
      if (past > 0) add(node.x - Math.cos(angle) * past, node.y - Math.sin(angle) * past);
    }
    // a branch can bend well outside the box its two ends make
    for (const seg of doc.segments) for (const p of seg.points ?? []) add(p.x, p.y);
    for (const table of doc.tables) {
      const { x, y, w, h } = this.tableRect(doc, table, withNotes);
      add(x, y);
      add(x + w, y + h);
    }
    for (const module of doc.modules ?? []) {
      const { x, y, w, h } = moduleShape(doc, module).box;
      add(x, y);
      add(x + w, y + h);
    }
    if (x1 > x2) return { ...EMPTY_BOX };
    return {
      x: x1 - CONTENT_MARGIN,
      y: y1 - CONTENT_MARGIN,
      w: x2 - x1 + CONTENT_MARGIN * 2,
      h: y2 - y1 + CONTENT_MARGIN * 2,
    };
  }

  /* ---------------- view ---------------- */

  fitView(): void {
    const view = this.layout.fit();
    if (view) this.store.setView(view);
  }

  centerOn(rect: Rect): void {
    this.store.setView(centered(this.svg.getBoundingClientRect(), rect, this.store.view.k));
  }

  zoomBy(factor: number, pivotScreen?: Point): void {
    const view = this.layout.zoomBy(this.store.view, factor, pivotScreen);
    if (view) this.store.setView(view);
  }

  screenToWorld(ev: { clientX: number; clientY: number }): Point {
    return this.layout.screenToWorld(this.store.view, ev);
  }

  worldToScreen(point: Point): Point {
    return this.layout.worldToScreen(this.store.view, point);
  }

  nodeNear(point: Point, radius: number): string | null {
    let best: string | null = null;
    let bestDist = radius;
    for (const node of this.store.doc.nodes) {
      const d = Math.hypot(node.x - point.x, node.y - point.y);
      if (d < bestDist) {
        bestDist = d;
        best = node.id;
      }
    }
    return best;
  }

  /* ---------------- export ---------------- */

  /**
   * Self-contained SVG of the whole drawing. It redraws in a neutral state (no
   * selection, no highlights, grid limited to the content), captures the
   * contents of `#world` and restores the working state straight away.
   */
  renderToString(): string {
    try {
      return withoutScreenMarks(() => this.exportDrawing());
    } finally {
      // the screen again, with the marks that are only for it
      this.redrawNow();
    }
  }

  private exportDrawing(): string {
    const box = this.contentBBox();
    const w = Math.max(1, Math.round(box.w));
    const h = Math.max(1, Math.round(box.h));

    // the contents of `#world` are already in document coordinates: the current
    // view lives on the `transform` attribute and never reaches the export
    this.exportRect = box;
    // The exported drawing is always on white paper, even while working in the
    // dark theme: it ends up on a printed sheet, not on a screen.
    let inner = "";
    let pattern = "";
    try {
      withPaper(() => {
        this.redrawNow();
        inner = this.world.innerHTML;
        pattern = gridPattern();
      });
    } finally {
      this.exportRect = null;
    }

    return (
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
      `<defs>${pattern}</defs>` +
      `<rect width="100%" height="100%" fill="#ffffff"/>` +
      `<g transform="translate(${-box.x},${-box.y})">${inner}</g>` +
      `</svg>`
    );
  }
}
