import type { PlugTarget, RendererApi } from "@/app/context";
import { colorOf, isLightColor } from "@/core/colors";
import {
  FACINGS,
  branchDirection,
  facingVector,
  findInline,
  findNode,
  findSegment,
  findTable,
  isOrphanTable,
  mateOf,
  nodeDegree,
  nodeForTable,
  segmentEnds,
  segmentPath,
  segmentsOf,
  tableForNode,
} from "@/core/doc";
import { alongPolyline, clamp, dist, readableAngle } from "@/core/geometry";
import { otherSizeRows } from "@/core/filldefaults";
import { checkMates, mateHasProblem, mateNeeds } from "@/core/mates";
import type { MateCheck } from "@/core/mates";
import {
  checkModules,
  findModule,
  hasProblem,
  moduleShape,
  neededNets,
  pluggedInto,
  wrongPins,
} from "@/core/modules";
import type { SocketCheck, SocketPlace } from "@/core/modules";
import { overrideRows } from "@/core/nets";
import type { NetHighlight } from "@/core/netview";
import { branchLengthMm } from "@/core/routing";
import { SQUARE, niceNumber, scaleState } from "@/core/scale";
import type { Store } from "@/core/store";
import type {
  HarnessDoc,
  HNode,
  Inline,
  Point,
  Rect,
  Segment,
  Selection,
  Table,
  Viewport,
} from "@/core/types";
import type { Translate } from "@/i18n";
import { drawJunctionBoot } from "./boot";
import { connectorSymbol } from "./connectors";
import { drawModule, drawPlug, drawPlugTarget, drawWarning } from "./modules";
import { drawTable, setSuggestions, tableSize } from "./tables";
import { suggestedWires } from "@/core/wiresuggest";
import { drawTag, tagBox } from "./tabletag";
import type { TagPlace } from "./tabletag";
import { pinInfo } from "@/core/pininfo";
import { isCollapsed } from "@/core/collapse";
import type { FoundMarks } from "./tables";
import { checkWireEnds } from "@/core/wireends";
import { el, text, textWidth } from "./svg";
import { palette, withPaper } from "./palette";
import { BEND_R, drawWirePreview, fillet, filletedPath } from "./wires";
import type { Sight } from "./wires";

/* ---------------- rendering constants ---------------- */

/** Thicknesses of the branch double line and of the transparent hit area. */
const W_OUTER = 9;
const W_INNER = 5.5;
const W_HIT = 16;
/** Radius of the invisible circle that makes a junction grabbable. */
const NODE_HIT_R = 11;
/** Length of the arrowheads that mark a mated pair. */
const JOINT_ARROW = 7;
/**
 * Clearance between the face of a connector and where the arrow of its joint
 * begins. Started any nearer, the arrowhead is drawn under the symbol, which is
 * painted over it: the arrow then looks as though it stops short of nothing.
 */
const JOINT_GAP = 4;
/** How far above its connector the name of a mated one sits. */
const LABEL_LIFT = 20;
/** What the name of a plugged connector leaves free before the point where the two meet. */
const NAME_CLEAR = 4;
/** The buttons that point a connector: how far past its nose, and how big. */
const FACE_PICK_OUT = 26;
const FACE_PICK_R = 11;
/** Size of the handle a bend is dragged by, shown only on a selected branch. */
const BEND_HANDLE_R = 5;
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;
/** Highest zoom the automatic fit may reach; beyond it the drawing blows up. */
const FIT_ZOOM = 2;
/** Margin around the content, in document units. */
const CONTENT_MARGIN = 70;
/** Space between the nose of a connector and its name. */
const LABEL_GAP = 6;
/** Box used when the document is empty. */
const EMPTY_BOX: Rect = { x: 0, y: 0, w: 800, h: 600 };

/** How much is left of what is not on the lit net: enough to read where it is, and no more. */
export const NET_DIM = 0.22;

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

/** How far from a connector its name ends, along the axis it is written on. */
function labelReach(node: HNode): number {
  const label = [node.name, node.refs].filter(Boolean).join(" ");
  if (!label) return 0;
  const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
  return tip + LABEL_GAP + textWidth(label, 12.5, true);
}

/**
 * Drawing engine. It always redraws everything: `#world` is emptied and rebuilt
 * from the document. The cost is negligible next to the complexity of a
 * differential update, and no state can drift out of step.
 *
 * L'unica accortezza è temporale: i ridisegni richiesti nello stesso frame
 * are coalesced, so a drag does not pay for one draw per event.
 */
export class Renderer implements RendererApi {
  hoverNodeId: string | null = null;
  branchPreviewTo: Point | null = null;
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
  /** Size of the sheet at the last draw, to keep the middle where it was. */
  private size = { w: 0, h: 0 };
  /** What the last fit produced, to tell a chosen view from an offered one. */
  private fittedView: Viewport | null = null;

  constructor(opts: RendererOptions) {
    this.store = opts.store;
    this.t = opts.t;
    this.svg = opts.svg;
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

  /**
   * Holds the middle of the sheet still when the sheet changes size.
   *
   * The window being resized used to leave the drawing wherever the top left
   * corner happened to put it; with the schematic alongside, the sheet also
   * changes width every time the views are switched, and a drawing that slides
   * off the edge each time is not something anybody would put up with.
   */
  private keepCentre(): void {
    const rect = this.svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = (rect.width - this.size.w) / 2;
    const dy = (rect.height - this.size.h) / 2;
    const known = this.size.w > 0;
    const view = this.store.view;
    // put the new size away before moving the view: setView asks for a redraw,
    // and the one it asks for has to find nothing left to correct
    this.size = { w: rect.width, h: rect.height };
    if (!known || (!dx && !dy)) return;
    // A view still exactly as the last fit left it was never chosen by anybody,
    // so it is fitted again to the size it now has. One somebody panned or
    // zoomed themselves is theirs: it keeps what was in the middle, and the
    // scale they picked.
    if (this.fittedView && sameView(view, this.fittedView)) {
      this.fitView();
      return;
    }
    this.store.setView({ k: view.k, x: view.x + dx, y: view.y + dy });
  }

  private draw(): void {
    // not while exporting: that draw runs at a fixed box of its own, and moving
    // the working view from inside it would be a side effect of saving a file
    if (this.exportRect === null) this.keepCentre();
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
    const overrides = exporting ? new Map<string, Set<number>>() : overrideRows(doc);
    const otherSizes = exporting ? new Map<string, Set<number>>() : otherSizeRows(doc);

    // rows conflicting with the two-ends rule are computed once per draw and
    // apply to every table involved
    const wireErrors = checkWireEnds(doc).rowsByTable;
    const info = exporting ? undefined : pinInfo(doc);
    // like the other marks of the check, what is wrong with a plugged connector is not part of the drawing
    const plugged = exporting ? [] : checkModules(doc);
    /** by table, the rows that are not what the module needs, or the other half of the mate, has there, with what that is */
    const matings = exporting ? [] : checkMates(doc);
    const needs = new Map([...neededNets(plugged), ...mateNeeds(matings)]);
    const offers = suggestedWires(doc);
    for (const table of doc.tables) setSuggestions(table, offers.get(table.id));
    for (const table of doc.tables) {
      if (isCollapsed(table)) continue;
      const current = this.found?.current;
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
          overrides: overrides.get(table.id),
          otherSizes: otherSizes.get(table.id),
          needs: needs.get(table.id),
          lit: net?.rows.get(table.id),
          picked: !exporting && this.pin?.table === table.id ? this.pin.cavity : undefined,
          ...(info ? { info } : {}),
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
      const place = this.tagPlace(doc, table);
      const rowsLit = !!net?.rows.has(table.id);
      drawTag(table, place, this.t, layer(gConnectors, rowsLit || (!!place && litNode(place.node.id))), {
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
      if (node?.kind === "connector" && !this.plugOf(doc, node.id)) this.drawFacingPicker(node, gConnectors);
    }

    this.drawScaleBar(doc, gSegLabels);
    if (!exporting) this.drawOverlays(doc, gOverlay);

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

  /**
   * Angle of the attached branch, from the node towards the bundle.
   *
   * A connector told where to point uses that instead: it faces the way it was
   * told, and the cable is behind it. Otherwise it faces along whatever branch
   * it has, which is right almost always and is what a drawing that has never
   * been asked the question gets.
   */
  /** Where the tag of a folded table goes: its connector, or nowhere but its own place when it has none. */
  private tagPlace(doc: HarnessDoc, table: Table): TagPlace | null {
    const node = nodeForTable(doc, table);
    if (!node) return null;
    const angle = this.attachAngle(doc, node);
    const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
    const plug = this.plugOf(doc, node.id)?.plug;
    return {
      node,
      cable: { x: Math.cos(angle), y: Math.sin(angle) },
      tip,
      ...(plug ? { plug } : {}),
      ...(this.isPluggedTogether(doc, node) ? { mated: true } : {}),
    };
  }

  /** The place a connector has in the module it is plugged into, if it is and is not being pulled out of it. */
  private plugOf(doc: HarnessDoc, nodeId: string): SocketPlace | undefined {
    const at = pluggedInto(doc, nodeId);
    const place = at && moduleShape(doc, at.module).sockets.find((s) => s.socket === at.socket);
    const node = findNode(doc, nodeId);
    return place && node && node.x === place.spot.x && node.y === place.spot.y ? place : undefined;
  }

  /** The yellow mark on a connector that is not wired as its module needs; pressing it says which pins. */
  private drawPlugWarning(doc: HarnessDoc, check: SocketCheck, parent: SVGGElement): void {
    const place = this.plugOf(doc, check.node.id);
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
  private tableRect(doc: HarnessDoc, table: Table): Rect {
    if (isCollapsed(table)) return tagBox(table, this.tagPlace(doc, table));
    return { x: table.x, y: table.y, ...tableSize(table, doc.meta, this.t) };
  }

  private attachAngle(doc: HarnessDoc, node: HNode): number {
    if (node.facing) {
      const away = facingVector(node.facing);
      return Math.atan2(-away.y, -away.x);
    }
    const seg = segmentsOf(doc, node.id)[0];
    const dir = seg ? branchDirection(doc, seg, node.id) : null;
    return dir ? Math.atan2(dir.y, dir.x) : 0;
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
      const a = this.mouthOf(doc, node);
      const b = this.mouthOf(doc, other);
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

  /** Whether a connector is right up against the one it is mated with, and no arrow is needed to say so. */
  private isPluggedTogether(doc: HarnessDoc, node: HNode): boolean {
    const other = mateOf(doc, node.id);
    return !!other && dist(this.mouthOf(doc, node).at, this.mouthOf(doc, other).at) <= JOINT_ARROW * 2.5;
  }

  /** Just past the nose of a connector, and the way it points. */
  private mouthOf(doc: HarnessDoc, n: HNode): { at: Point; away: Point } {
    const angle = this.attachAngle(doc, n) + Math.PI; // away from the bundle
    const away = { x: Math.cos(angle), y: Math.sin(angle) };
    const nose = (connectorSymbol(n.style)?.tip ?? 40) + JOINT_GAP;
    return { at: { x: n.x + away.x * nose, y: n.y + away.y * nose }, away };
  }

  /** The same yellow mark where two mated connectors meet, when they are not on the same nets. */
  private drawMateWarning(doc: HarnessDoc, check: MateCheck, parent: SVGGElement): void {
    const [a, b] = check.nodes;
    const [from, to] = [this.mouthOf(doc, a), this.mouthOf(doc, b)];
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
    const angle = this.attachAngle(doc, node);
    const symbol = connectorSymbol(node.style) ?? connectorSymbol("plug");
    const plug = this.plugOf(doc, node.id);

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

    const label = [node.name, node.refs].filter(Boolean).join(" ");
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
    const at = this.labelPlace(doc, node, busy);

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

  /** The middle of a connector's name: past its nose, or over its body when `busy` with something else there. */
  private labelPlace(doc: HarnessDoc, node: HNode, busy: boolean): Point {
    const plug = this.plugOf(doc, node.id)?.plug;
    if (plug) return { x: plug.x + plug.w / 2, y: plug.y + plug.h / 2 + 1 };
    const angle = this.attachAngle(doc, node);
    const tip = (connectorSymbol(node.style) ?? connectorSymbol("plug"))?.tip ?? 40;
    if (this.isPluggedTogether(doc, node)) {
      const w = textWidth([node.name, node.refs].filter(Boolean).join(" "), 12.5, true);
      const nose = { x: -Math.cos(angle), y: -Math.sin(angle) };
      // one over the other: beside its own body, clear of the one it is plugged into
      if (Math.abs(nose.y) > 0.5) return { x: node.x + 18 + w / 2, y: node.y + nose.y * tip * 0.4 };
      // side by side: not past the point where the two meet, or it runs into the other name
      const along = Math.min(tip * 0.4, tip - NAME_CLEAR - w / 2);
      return { x: node.x + Math.sign(nose.x) * along, y: node.y + nose.y * tip * 0.4 - LABEL_LIFT };
    }
    if (busy)
      return {
        x: node.x - Math.cos(angle) * tip * 0.4,
        y: node.y - Math.sin(angle) * tip * 0.4 - LABEL_LIFT,
      };
    const d = (tip + labelReach(node) + LABEL_GAP) / 2;
    return { x: node.x - Math.cos(angle) * d, y: node.y - Math.sin(angle) * d };
  }

  /** Where the names of the connectors are written, for what must not cover them. */
  nameRects(): Rect[] {
    const doc = this.store.doc;
    return doc.nodes
      .filter((node) => node.kind === "connector" && labelReach(node))
      .map((node) => {
        const { x, y } = this.labelPlace(doc, node, !!mateOf(doc, node.id));
        const w = textWidth([node.name, node.refs].filter(Boolean).join(" "), 12.5, true);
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

  /* ---------------- sovrapposizioni ---------------- */

  /**
   * The answer to a wire picked in the schematic: its road across the harness.
   *
   * Drawn like a selected branch and no louder, because it is the same kind of
   * statement (this is the thing you asked about), and a second, brighter way
   * of saying it would only compete with the selection itself.
   */
  private drawHighlight(doc: HarnessDoc, parent: SVGGElement): void {
    if (!this.highlight) return;
    for (const id of this.highlight.segments) this.drawSegmentSelection(doc, id, parent);
    for (const id of this.highlight.nodes) {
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
  private drawNet(doc: HarnessDoc, net: NetHighlight, parent: SVGGElement): void {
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

  private drawOverlays(doc: HarnessDoc, parent: SVGGElement): void {
    if (this.net) this.drawNet(doc, this.net, parent);
    else this.drawHighlight(doc, parent);
    const hover = this.hoverNodeId ? findNode(doc, this.hoverNodeId) : undefined;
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

    // preview of the branch being drawn: it starts at the last point placed, which is also the selected one
    const sel = this.store.selection;
    if (this.store.tool === "branch" && this.branchPreviewTo && sel?.type === "node") {
      const from = findNode(doc, sel.id);
      const to = hover ?? this.branchPreviewTo;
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

    if (this.plugTarget) {
      const { place, fits } = this.plugTarget;
      const label = fits ? this.t("module.release") : this.t("module.wrongType");
      drawPlugTarget(place, label, fits, parent);
    }

    this.drawSelection(doc, parent);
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
  private drawSegmentSelection(doc: HarnessDoc, segId: string, parent: SVGGElement): void {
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
  private drawSelection(doc: HarnessDoc, parent: SVGGElement): void {
    for (const sel of this.store.selected()) this.drawOneSelection(doc, sel, parent);
  }

  private drawOneSelection(doc: HarnessDoc, sel: Selection, parent: SVGGElement): void {
    // A branch is a line, so it is lit along its length rather than boxed. A
    // rectangle round a diagonal branch encloses mostly empty sheet, and its
    // dashed edges run alongside the strands closely enough to be mistaken for
    // one of them, which defeats the preview it sits on top of.
    if (sel.type === "segment") {
      this.drawSegmentSelection(doc, sel.id, parent);
      return;
    }

    const box = this.entityBBox(sel);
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
    const linked = this.linkedBBox(doc, sel);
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

  private linkedBBox(doc: HarnessDoc, sel: Selection): Rect | null {
    if (sel.type === "node") {
      const table = tableForNode(doc, sel.id);
      return table ? this.tableBox(doc, table.id) : null;
    }
    if (sel.type === "table") {
      const table = findTable(doc, sel.id);
      const node = table ? nodeForTable(doc, table) : undefined;
      return node ? nodeBox(node) : null;
    }
    return null;
  }

  private tableBox(doc: HarnessDoc, id: string): Rect | null {
    const table = findTable(doc, id);
    if (!table) return null;
    const { x, y, w, h } = this.tableRect(doc, table);
    return { x: x - 4, y: y - 4, w: w + 8, h: h + 8 };
  }

  /* ---------------- riquadri ---------------- */

  entityBBox(selection: Selection): Rect | null {
    const doc = this.store.doc;
    if (selection.type === "node") {
      const node = findNode(doc, selection.id);
      if (!node) return null;
      const plug = this.plugOf(doc, node.id)?.plug;
      if (plug) return plug;
      const box = nodeBox(node);
      const table = tableForNode(doc, node.id);
      if (!table || !isCollapsed(table)) return box;
      // the tag goes wherever the connector does, and is part of it
      const tag = this.tableRect(doc, table);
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
    return this.tableBox(doc, selection.id);
  }

  selectionBBox(): Rect | null {
    const sel = this.store.selection;
    return sel ? this.entityBBox(sel) : null;
  }

  contentBBox(): Rect {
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
      const angle = this.attachAngle(doc, node);
      const past = labelReach(node) + 8 - CONTENT_MARGIN;
      if (past > 0) add(node.x - Math.cos(angle) * past, node.y - Math.sin(angle) * past);
    }
    // a branch can bend well outside the box its two ends make
    for (const seg of doc.segments) for (const p of seg.points ?? []) add(p.x, p.y);
    for (const table of doc.tables) {
      const { x, y, w, h } = this.tableRect(doc, table);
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
    const box = this.contentBBox();
    const rect = this.svg.getBoundingClientRect();
    // A sheet that is not on screen has no size, so there is no ratio to fit to
    // and nothing to look at either: fitting it would only work out a view from
    // a zero and leave the drawing somewhere off the edge for when it comes
    // back. It is fitted when it is shown.
    if (!rect.width || !rect.height) return;
    const raw = Math.min(rect.width / box.w, rect.height / box.h);
    const k = Number.isFinite(raw) && raw > 0 ? clamp(raw, MIN_ZOOM, FIT_ZOOM) : 1;
    // fitted to this size: the next draw has nothing left to make up for
    this.size = { w: rect.width, h: rect.height };
    const view: Viewport = {
      k,
      x: (rect.width - box.w * k) / 2 - box.x * k,
      y: (rect.height - box.h * k) / 2 - box.y * k,
    };
    this.fittedView = { ...view };
    this.store.setView(view);
  }

  centerOn(rect: Rect): void {
    const area = this.svg.getBoundingClientRect();
    const k = this.store.view.k;
    this.store.setView({
      k,
      x: area.width / 2 - (rect.x + rect.w / 2) * k,
      y: area.height / 2 - (rect.y + rect.h / 2) * k,
    });
  }

  /** `pivotScreen` is in window coordinates (clientX/clientY), like the events. */
  zoomBy(factor: number, pivotScreen?: Point): void {
    const view = this.store.view;
    const k = clamp(view.k * factor, MIN_ZOOM, MAX_ZOOM);
    if (k === view.k) return;
    const rect = this.svg.getBoundingClientRect();
    const px = pivotScreen ? pivotScreen.x - rect.left : rect.width / 2;
    const py = pivotScreen ? pivotScreen.y - rect.top : rect.height / 2;
    // the point under the pointer stays put
    this.store.setView({
      k,
      x: px - ((px - view.x) * k) / view.k,
      y: py - ((py - view.y) * k) / view.k,
    });
  }

  screenToWorld(ev: { clientX: number; clientY: number }): Point {
    const rect = this.svg.getBoundingClientRect();
    const view = this.store.view;
    return {
      x: (ev.clientX - rect.left - view.x) / view.k,
      y: (ev.clientY - rect.top - view.y) / view.k,
    };
  }

  /** The reverse conversion, used to place the editor over the right cell. */
  worldToScreen(point: Point): Point {
    const rect = this.svg.getBoundingClientRect();
    const view = this.store.view;
    return {
      x: point.x * view.k + view.x + rect.left,
      y: point.y * view.k + view.y + rect.top,
    };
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
      this.redrawNow();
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

/** Two views that are the same to the pixel, which is what "untouched" means. */
export const sameView = (a: Viewport, b: Viewport): boolean =>
  Math.abs(a.k - b.k) < 1e-6 && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

/** Selection box of a node, taking in both symbol and label. */
function nodeBox(node: HNode): Rect {
  return { x: node.x - 30, y: node.y - 24, w: 60, h: 48 };
}
