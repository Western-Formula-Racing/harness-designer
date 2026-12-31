/**
 * Saying where a wire goes by picking it: the connector from a list, and then
 * the pin. Nothing is written until both are known, so leaving half way leaves
 * the drawing as it was, and what is written is what dragging the wire in the
 * schematic would have, both ends included.
 */
import type { AppContext } from "@/app/context";
import { cloneDoc, findTable } from "@/core/doc";
import { cell, destLabel, ownerName, resolveDest, tableColumns } from "@/core/cavity";
import { writeText } from "@/core/celledit";
import { secondWireRow } from "@/core/doublecrimp";
import { netsAt } from "@/core/nets";
import { connectEnds, detailsConflict, disconnectWire, moveWireEnd, parseEnd } from "@/core/rewire";
import type { DetailsConflict, Prefer, RewireOutcome, RowAt, WireOp } from "@/core/rewire";
import type { SplicePlacement } from "@/core/spliceplace";
import type { HarnessDoc, Point } from "@/core/types";
import { pinsFor, wireTargets } from "@/core/wiretargets";
import type { TargetPin, WireTarget } from "@/core/wiretargets";
import { holdRows, onlyWhile } from "./heldtext";
import { openMenu } from "./menu";
import type { MenuItem } from "./menu";
import { spliceSection } from "./splicepreview";

/**
 * Asks which details a wire takes when its two cavities describe it differently,
 * or whether to join them at a splice, given where that would go. What is agreed
 * to is what the question said: whoever asks sees to it that it still holds.
 */
export const askWireDetails = (
  app: Pick<AppContext, "dialogs" | "t">,
  conflict: DetailsConflict,
  splice?: SplicePlacement,
): Promise<Prefer | "splice" | null> => {
  const { t } = app;
  const section = splice && spliceSection(t, [splice]);
  return app.dialogs.choose<Prefer | "splice">({
    title: t("dialog.wireDetails.title"),
    body: t("dialog.wireDetails.body", { start: conflict.start, target: conflict.target }),
    rows: [
      ["", conflict.start, conflict.target],
      ...conflict.differences.map((d) => [d.label, d.start, d.target]),
    ],
    ...(section
      ? { section: { ...section, body: `${t("dialog.wireDetails.spliceIf")}\n${section.body}` } }
      : {}),
    choices: [
      { label: t("dialog.wireDetails.start", { name: conflict.start }), value: "start" },
      { label: t("dialog.wireDetails.target", { name: conflict.target }), value: "target" },
      ...(splice ? [{ label: t("dialog.wireDetails.splice"), value: "splice" as const }] : []),
    ],
  });
};

/** The cell a list was opened from. */
export interface WireCell {
  tableId: string;
  row: number;
  /** the point on screen the list hangs from */
  at: Point;
  /** opens the cell to be typed in instead, when there is one */
  type?: () => void;
  /**
   * The list is for a second wire on the pin, and `row` is that of the first,
   * which stays. The second has no row until the place it goes to is picked.
   */
  second?: boolean;
}

interface RowEnds {
  /** the pin of the row */
  from: string;
  /** where its wire goes */
  to: string;
  /** where the other wires of the same pin go: another one there would be the same wire again */
  taken: ReadonlySet<string>;
}

/** What the row says now. A second wire that is still to be made goes nowhere yet. */
function rowEnds(doc: HarnessDoc, at: Pick<WireCell, "tableId" | "row" | "second">): RowEnds | null {
  const table = findTable(doc, at.tableId);
  const row = table?.rows[at.row];
  if (!table || !row) return null;
  const cols = tableColumns(table);
  const from = `${ownerName(doc, table)}.${cell(row, cols.cavity)}`;
  if (!parseEnd(from)?.cavity) return null;
  const others = table.rows.filter(
    (r) => (at.second || r !== row) && cell(r, cols.cavity) === cell(row, cols.cavity),
  );
  const taken = new Set(others.map((r) => destLabel(r, cols)).filter(Boolean));
  return { from, to: at.second ? "" : destLabel(row, cols), taken };
}

const show = (app: AppContext, at: WireCell, items: MenuItem[]): void => {
  const still = holdRows(app, at.tableId);
  // the cell to type in has been kept by itself
  const guarded = items.flatMap((it) => ("run" in it && it.run === at.type ? it : onlyWhile(still, [it])));
  // a new search each time: one left from the last wire would hide the connectors this one wants
  openMenu(at.at.x, at.at.y, guarded, { query: "" });
};

const typeItem = (app: AppContext, at: WireCell): MenuItem[] =>
  at.type ? [{ label: app.t("wireTo.type"), run: at.type }] : [];

/** The list of connectors for the To cell. False when the row cannot be wired this way, and has to be typed. */
export function openWireToMenu(app: AppContext, at: WireCell): boolean {
  const { t } = app;
  const now = rowEnds(app.doc, at);
  if (!now) return false;
  const { net, sameNet, joined, others } = wireTargets(app.doc, at.tableId, at.row);
  if (!sameNet.length && !joined.length && !others.length) return false;
  const current = parseEnd(now.to)?.connector;
  const entry = (target: WireTarget): MenuItem => ({
    label: `${target.name === current ? "● " : "○ "}${target.name}`,
    find: target.name,
    ...(target.usable
      ? target.hasPins
        ? { shortcut: t("wireTo.free", { free: target.free, total: target.total }) }
        : now.taken.has(target.name) && target.name !== now.to
          ? { shortcut: `→ ${now.from}`, disabled: true }
          : {}
      : { shortcut: t("wireTo.badName"), disabled: true }),
    run: () => {
      if (target.hasPins) openWirePinMenu(app, at, target.name);
      else void wireRow(app, at, target.name);
    },
  });
  const items: MenuItem[] = [];
  const group = (header: string, targets: readonly WireTarget[]): void => {
    if (targets.length) items.push({ header }, ...targets.map(entry), { separator: true });
  };
  group(t("wireTo.onNet", { net }), sameNet);
  group(t("wireTo.joined"), joined);
  group(t(sameNet.length || joined.length ? "wireTo.others" : "wireTo.all"), others);
  items.push(...typeItem(app, at));
  if (!at.second) {
    items.push({ label: t("wireTo.clear"), disabled: !now.to, run: () => unwireRow(app, at) });
  }
  show(app, at, items);
  return true;
}

/** The pins of one connector. The PIN cell opens it for the connector in To. */
export function openWirePinMenu(app: AppContext, at: WireCell, connector: string): boolean {
  const { t } = app;
  const now = rowEnds(app.doc, at);
  const { net, sameNet, rest } = pinsFor(app.doc, at.tableId, at.row, connector);
  if (!now || (!sameNet.length && !rest.length)) return false;
  const entry = (pin: TargetPin): MenuItem => {
    const end = `${connector}.${pin.cavity}`;
    const mine = end === now.to;
    const other = pin.to || (now.taken.has(end) ? now.from : "");
    const busy = !!other && !mine;
    const note = [pin.net, busy ? `→ ${other}` : ""].filter(Boolean).join(" ");
    return {
      label: `${mine ? "● " : "○ "}${pin.cavity}`,
      find: pin.cavity,
      findAlso: pin.net,
      ...(note ? { shortcut: note } : {}),
      disabled: busy,
      run: () => void wireRow(app, at, end),
    };
  };
  const items: MenuItem[] = [];
  if (sameNet.length) {
    items.push({ header: t("wireTo.sameNet", { name: connector, net }) }, ...sameNet.map(entry));
    if (rest.length) items.push({ separator: true });
  }
  if (rest.length) items.push({ header: t("wireTo.pins", { name: connector }) }, ...rest.map(entry));
  items.push(
    { separator: true },
    { label: t("wireTo.back"), run: () => void openWireToMenu(app, at) },
    ...typeItem(app, at),
  );
  show(app, at, items);
  return true;
}

/** The connector the row's wire goes to, for the PIN cell. */
export function connectorOfRow(doc: HarnessDoc, tableId: string, row: number): string {
  const table = findTable(doc, tableId);
  const cells = table?.rows[row];
  if (!table || !cells) return "";
  const cols = tableColumns(table);
  return resolveDest(cells, cols)?.connector ?? parseEnd(cell(cells, cols.dest))?.connector ?? "";
}

/**
 * Text that names no place a wire could be is not a wire to be moved: it gives way to one.
 * True when it had a length, which was that of what the text says.
 */
function clearText(doc: HarnessDoc, at: Pick<WireCell, "tableId" | "row">): boolean {
  const table = findTable(doc, at.tableId);
  const row = table?.rows[at.row];
  if (!table || !row) return false;
  const { dest, destPin } = tableColumns(table);
  const written = [dest, destPin].filter((col) => col !== undefined && row.length > col);
  return written.map((col) => writeText(doc, table, at.row, col!, "")).some(Boolean);
}

/** The row a new wire is written in, ready for it: the one the list was opened from, or one for a second wire. */
function rowToWrite(
  doc: HarnessDoc,
  at: Pick<WireCell, "tableId" | "row" | "second">,
): (RowAt & { unmeasured?: boolean }) | null {
  if (at.second) return secondWireRow(doc, at.tableId, at.row);
  return { tableId: at.tableId, row: at.row, unmeasured: clearText(doc, at) };
}

/** Sends the wire of a row somewhere, or makes the one it has go there instead. */
export async function wireRow(
  app: AppContext,
  at: Pick<WireCell, "tableId" | "row" | "second">,
  to: string,
): Promise<void> {
  const { t } = app;
  const now = rowEnds(app.doc, at);
  if (!now || now.to === to) return;
  const old = parseEnd(now.to) ? now.to : "";
  const op: WireOp = old
    ? { kind: "move", ends: [now.from, old], moving: 1 }
    : { kind: "new", from: now.from };
  const change = (doc: HarnessDoc, prefer?: Prefer): RewireOutcome => {
    if (op.kind === "move") return moveWireEnd(doc, op.ends, op.moving, to, prefer);
    const row = rowToWrite(doc, at);
    if (!row) return { ok: false, reason: "no-end" };
    const made = connectEnds(doc, op.from, to, prefer, row);
    return made.ok && row.unmeasured ? { ...made, unmeasured: true } : made;
  };

  // tried on a copy first, so that a refusal is not preceded by a question, or followed by an undo step
  const outcome = change(cloneDoc(app.doc));
  if (!outcome.ok) {
    if (outcome.reason === "unchanged") return;
    const other = outcome.reason === "occupied" ? outcome.other : "";
    const taken = outcome.reason === "occupied" ? outcome.at : undefined;
    app.toast.error(t(`toast.rewire.${outcome.reason}`, { to: taken ?? to, other }));
    return;
  }
  const inConflict = (): DetailsConflict | null => {
    // a new wire is asked about as it will be, in a row the drawing may not have yet, or that has text in it now
    const asIs = old ? app.doc : cloneDoc(app.doc);
    const row = old ? at : rowToWrite(asIs, at);
    return row && detailsConflict(asIs, op, to, row);
  };
  const conflict = inConflict();
  let prefer: Prefer | undefined;
  if (conflict) {
    const asked = JSON.stringify([now.from, now.to, conflict]);
    const choice = await askWireDetails(app, conflict);
    if (!choice || choice === "splice") return;
    const row = rowEnds(app.doc, at);
    if (JSON.stringify([row?.from, row?.to, row && inConflict()]) !== asked) {
      app.toast.error(t("toast.drawingChanged"));
      return;
    }
    prefer = choice;
  }
  app.store.edit((doc) => void change(doc, prefer), "rewire");
  if (app.store.refused) return;

  const joined = netsAt(app.doc, now.from);
  if (joined.length > 1) app.toast.error(t("toast.netsJoined", { list: joined.join(" + ") }));
  else app.toast.show(t(old ? "toast.rewire.moved" : "toast.rewire.made", { from: now.from, to }));
  if (outcome.unmeasured) app.toast.show(t("toast.lengthDropped"));
}

/** Takes the wire of a row out, at both of its ends. */
export function unwireRow(app: AppContext, at: Pick<WireCell, "tableId" | "row">): void {
  const now = rowEnds(app.doc, at);
  if (!now?.to) return;
  app.store.edit((doc) => {
    if (!parseEnd(now.to) || !disconnectWire(doc, [now.from, now.to])) clearText(doc, at);
  }, "rewire");
  if (app.store.refused) return;
  app.toast.show(app.t("toast.wireDeleted", { from: now.from, to: now.to }));
}
