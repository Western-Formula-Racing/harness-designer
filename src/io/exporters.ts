/**
 * Export (SVG, PNG, CSV, Excel) and print.
 *
 * The picture of the drawing always comes from `renderer.renderToString()`: a
 * self-contained SVG in a neutral view, so the export does not depend on zoom,
 * pan or selection.
 */
import type { AppContext, Exporter } from "@/app/context";
import { routedWireList } from "@/core/factories";
import { wireListCsv } from "@/core/wirelist";
import { documentFileName, downloadBlob } from "@/io/file";
import { bookConnectors, harnessBook, lengthsAsListed, sizeLast } from "@/io/harnessbook";
import type { DrawnPicture } from "@/io/harnessbook";
import { writeXlsx } from "@/io/xlsx";
import { drawFace, faceHeight, pictureWidth } from "@/render/connectorface";
import { withPaper } from "@/render/palette";
import { withoutScreenMarks } from "@/render/screenonly";
import { Renderer } from "@/render/renderer";
import { SVGNS, el } from "@/render/svg";
import { Store } from "@/core/store";
import type { Table } from "@/core/types";
import { openTables, settleNewTable } from "@/ui/separate";

/** The PNG comes out at twice the drawing size, so it stays readable zoomed in. */
const PNG_SCALE = 2;

/** Cautious limit on a canvas side; past it browsers hand back an empty image. */
const MAX_CANVAS_SIDE = 16384;

/** How long the print iframe may live if the browser never fires `afterprint`. */
const PRINT_CLEANUP_MS = 60_000;

/* ---------------- SVG ---------------- */

export function exportSvgFile(app: AppContext): void {
  const blob = new Blob([withXmlProlog(app.renderer.renderToString())], {
    type: "image/svg+xml;charset=utf-8",
  });
  downloadBlob(blob, documentFileName(app.doc, "svg"));
  app.toast.show(app.t("toast.exported"));
}

/* ---------------- PNG ---------------- */

export async function exportPngFile(app: AppContext): Promise<void> {
  try {
    const { w, h } = withoutScreenMarks(() => app.renderer.contentBBox());
    downloadBlob(await svgToPng(app.renderer.renderToString(), w, h), documentFileName(app.doc, "png"));
    app.toast.show(app.t("toast.exported"));
  } catch {
    app.toast.error(app.t("toast.exportFailed"));
  }
}

/** An SVG of the given size as a PNG, at `PNG_SCALE` or as near to it as a canvas allows. */
async function svgToPng(markup: string, w: number, h: number): Promise<Blob> {
  const svg = withXmlProlog(markup);
  const scale = Math.min(PNG_SCALE, MAX_CANVAS_SIDE / Math.max(w, h, 1));
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));

  /** Draws the SVG onto a canvas and returns the PNG. */
  const render = async (url: string): Promise<Blob> => {
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");

    // White background: the PNG carries no transparency, or prints and dark
    // renderebbero illeggibili i tratti neri.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return canvasToBlob(canvas);
  };

  // A blob URL rather than a data URI: large drawings would blow past the
  // address length some browsers impose. Opening the program from disk under
  // `file://`, though, that blob taints the canvas and the PNG can no longer be
  // read, so there it falls back to the data URI, which raises no origin
  // question because it is part of the document.
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    return await render(url);
  } catch {
    return await render(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("svg image load failed"));
    image.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas encoding failed"));
    }, "image/png");
  });
}

/* ---------------- wire list ---------------- */

export function exportWireCsv(app: AppContext): void {
  const { wires, headings, cables } = routedWireList(app.t, app.doc);
  if (wires.length === 0) {
    app.toast.error(app.t("wirelist.empty"));
    return;
  }
  const csv = wireListCsv(wires, headings, cables);
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), documentFileName(app.doc, "csv"));
  app.toast.show(app.t("toast.exported"));
}

/* ---------------- Excel ---------------- */

/** The most room the diagram takes on its sheet, in pixels. It holds more detail than that, for zooming in. */
const DIAGRAM_W = 2600;
const DIAGRAM_H = 2200;

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function drawn(svg: string, w: number, h: number, fit = 1): Promise<DrawnPicture> {
  const png = new Uint8Array(await (await svgToPng(svg, w, h)).arrayBuffer());
  return { png, width: w * fit, height: h * fit };
}

/** The face of a table's connector as a picture of its own, whether or not it is open on the sheet. */
async function facePicture(app: AppContext, table: Table): Promise<DrawnPicture | undefined> {
  if (!table.connector?.type) return undefined;
  const shown: Table = { ...table, connector: { type: table.connector.type, open: true } };
  const w = pictureWidth(shown, 0);
  const h = faceHeight(shown, w);
  if (!w || !h) return undefined;
  const svg = withPaper(() => {
    const root = el("svg", { width: w, height: h, viewBox: `0 0 ${w} ${h}` });
    root.setAttribute("xmlns", SVGNS);
    drawFace(shown, w, 0, app.t, root, { exporting: true });
    return root.outerHTML;
  });
  return drawn(svg, w, h);
}

/**
 * The drawing with every pin table open, headed and measured as in the rest of the workbook.
 * It is drawn from a copy, on a sheet that is never shown: opening the tables
 * moves some out of each other's way, and none of that is for the drawing itself.
 */
function openDiagram(app: AppContext): Promise<DrawnPicture> {
  const store = new Store();
  store.load(sizeLast(app.doc), { keepNotes: true });
  const svg = el("svg");
  const renderer = new Renderer({ store, t: app.t, svg, world: el("g", {}, svg) });
  for (const table of store.doc.tables) delete table.connector?.only;
  lengthsAsListed(store.doc, routedWireList(app.t, app.doc));
  openTables(store.doc, renderer, true);
  // a name under a table can be made out on screen by moving it, and not in a picture
  const names = renderer.nameRects();
  for (const { table } of bookConnectors(store.doc))
    if (table) settleNewTable(store.doc, renderer, true, table.id, names);
  const { w, h } = renderer.contentBBox();
  const fit = Math.min(1, DIAGRAM_W / w, DIAGRAM_H / h);
  return drawn(renderer.renderToString(), w, h, fit);
}

/** The whole harness as a workbook: diagram, connectors, wire list, splices and every pin-out. */
export async function exportXlsxFile(app: AppContext): Promise<void> {
  const { doc } = app;
  const connectors = bookConnectors(doc);
  if (!connectors.length && !doc.segments.length) {
    app.toast.error(app.t("toast.nothingToExport"));
    return;
  }
  try {
    const diagram = await withoutScreenMarks(() => openDiagram(app));
    const faces = new Map<string, DrawnPicture>();
    for (const { table } of connectors) {
      const face = table && (await facePicture(app, table));
      if (face) faces.set(table.id, face);
    }
    const bytes = writeXlsx(harnessBook(doc, app.t, { diagram, faces }));
    downloadBlob(new Blob([bytes], { type: XLSX_TYPE }), documentFileName(doc, "xlsx"));
    app.toast.show(app.t("toast.exported"));
  } catch (err) {
    console.error("[harness] Excel export failed", err);
    app.toast.error(app.t("toast.exportFailed"));
  }
}

/* ---------------- print ---------------- */

/**
 * Prints the whole drawing laid out on the sheet, not the on-screen view: a
 * separate document is built with the SVG at page width and printed from
 * there. If the iframe cannot be used it falls back to printing the page,
 * fitting the view first so the drawing does not come out cropped.
 */
export function printDrawing(app: AppContext): void {
  const svg = app.renderer.renderToString();
  const box = withoutScreenMarks(() => app.renderer.contentBBox());
  const title = app.doc.meta.title.trim() || app.t("app.name");
  const page = printDocument(svg, escapeHtml(title), app.locale, box.w > box.h);

  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  // Off-screen but with real dimensions: zero-area iframes
  // producono stampe vuote in alcuni browser.
  frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1024px;height:768px;border:0;";

  let settled = false;
  const cleanup = (): void => {
    frame.remove();
  };
  const fallback = (): void => {
    if (settled) return;
    settled = true;
    cleanup();
    printCurrentView(app);
  };

  frame.addEventListener("load", () => {
    const win = frame.contentWindow;
    if (!win) {
      fallback();
      return;
    }
    try {
      settled = true;
      // Removing it straight away would cancel the print, so it waits for
      // `afterprint`, with a time limit for browsers that never fire it.
      win.addEventListener("afterprint", () => window.setTimeout(cleanup, 0));
      window.setTimeout(cleanup, PRINT_CLEANUP_MS);
      win.focus();
      win.print();
    } catch {
      settled = false;
      fallback();
    }
  });

  try {
    frame.srcdoc = page;
    document.body.appendChild(frame);
  } catch {
    fallback();
  }
}

/** Fallback: fit the view to the content and print the application page. */
function printCurrentView(app: AppContext): void {
  // the notes are hidden on the page, so there is no room to leave for them
  withoutScreenMarks(() => app.renderer.fitView());
  app.renderer.redrawNow();
  app.toast.show(app.t("toast.printFallback"));
  window.print();
}

function printDocument(svg: string, title: string, locale: string, landscape: boolean): string {
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${title}</title>
<style>
@page { size: A4 ${landscape ? "landscape" : "portrait"}; margin: 12mm; }
html, body { margin: 0; padding: 0; background: #fff; }
svg { display: block; width: 100%; height: auto; max-width: 100%; max-height: 99vh; }
</style></head><body>${svg}</body></html>`;
}

/* ---------------- list for the menu ---------------- */

export function builtinExporters(): Exporter[] {
  return [
    { id: "export.svg", labelKey: "export.svg", run: (app) => exportSvgFile(app) },
    { id: "export.png", labelKey: "export.png", run: (app) => exportPngFile(app) },
    { id: "export.xlsx", labelKey: "export.xlsx", run: (app) => exportXlsxFile(app) },
    { id: "export.csv", labelKey: "export.csv", run: (app) => exportWireCsv(app) },
    { id: "export.print", labelKey: "export.print", run: (app) => printDrawing(app) },
  ];
}

/* ---------------- utilità ---------------- */

/** States the encoding: without the prolog some viewers read the SVG as Latin-1. */
function withXmlProlog(svg: string): string {
  return svg.startsWith("<?xml") ? svg : `<?xml version="1.0" encoding="UTF-8"?>\n${svg}`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
