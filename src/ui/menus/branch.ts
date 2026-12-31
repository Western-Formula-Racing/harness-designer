/** Menus of a branch and of the labels placed along it. */
import { findInline, findSegment, segmentEnds } from "@/core/doc";
import { addBend, addInline, removeBend, splitSegment } from "@/core/graphedit";
import { segmentPath } from "@/core/branchpath";
import { projectT, snapTo } from "@/core/geometry";
import { canBusItems } from "../canbus";
import { canSpliceItems } from "../cansplice";
import { pickFreeColor } from "../colorpicker";
import type { MenuItem } from "../menu";
import { editDoc, removeEntity, textFlow } from "./edit";
import type { AppContext } from "@/app/context";
import type { Point } from "@/core/types";

export function segmentItems(app: AppContext, id: string, world: Point): MenuItem[] {
  const t = app.t;
  return [
    {
      label: t("menu.length"),
      run: () =>
        void textFlow(
          app,
          "dialog.length",
          () => findSegment(app.doc, id)?.len ?? "",
          (doc, value) => {
            const segment = findSegment(doc, id);
            if (segment) segment.len = value.trim();
          },
        ),
    },
    {
      label: t("menu.covering"),
      run: () =>
        void textFlow(
          app,
          "dialog.covering",
          () => findSegment(app.doc, id)?.refs ?? "",
          (doc, value) => {
            const segment = findSegment(doc, id);
            if (segment) segment.refs = value.trim();
          },
        ),
    },
    { separator: true },
    ...bendItems(app, id, world),
    { label: t("menu.addInline"), run: () => addInlineAt(app, id, world) },
    { label: t("menu.splitSegment"), run: () => splitAt(app, id, world) },
    ...canSpliceItems(app, id, world),
    ...canBusItems(app, id),
    { separator: true },
    { label: t("menu.deleteSegment"), danger: true, run: () => removeEntity(app, "segment", id) },
  ];
}

/** How near the click has to land on a bend to be about that bend. */
const BEND_REACH = 12;

/**
 * Adding or taking away a bend.
 *
 * Which of the two is offered depends on whether the click landed on a bend
 * that is already there, because both at once on the same branch would mean
 * reading two nearly identical lines to find the one wanted.
 */
function bendItems(app: AppContext, id: string, world: Point): MenuItem[] {
  const seg = findSegment(app.doc, id);
  if (!seg) return [];

  // a branch cornering by itself is offered the other corner rather than a bend
  // of its own: two ways to do the same thing, one of which then stops the
  // corner following the node about, is a trap and not a choice
  if (app.doc.square && !seg.points?.length) {
    const path = segmentPath(app.doc, seg);
    if (path && path.length > 2) {
      return [
        {
          label: app.t("menu.flipBend"),
          run: () =>
            editDoc(
              app,
              (doc) => {
                const target = findSegment(doc, id);
                if (!target) return;
                if (target.flip) delete target.flip;
                else target.flip = true;
              },
              "flip-bend",
            ),
        },
      ];
    }
  }

  const near = (seg.points ?? []).findIndex((p) => Math.hypot(p.x - world.x, p.y - world.y) <= BEND_REACH);
  if (near >= 0) {
    const { x, y } = seg.points![near]!;
    return [
      {
        label: app.t("menu.removeBend"),
        run: () =>
          editDoc(
            app,
            (doc) => {
              const target = findSegment(doc, id);
              // the bend that was pressed, whatever its number is by now
              const at = target?.points?.findIndex((p) => p.x === x && p.y === y) ?? -1;
              if (target) removeBend(target, at);
            },
            "remove-bend",
          ),
      },
    ];
  }
  return [
    {
      label: app.t("menu.addBend"),
      run: () =>
        editDoc(
          app,
          (doc) => {
            const target = findSegment(doc, id);
            const snap = app.store.snapEnabled;
            if (target) addBend(doc, target, { x: snapTo(world.x, snap), y: snapTo(world.y, snap) });
          },
          "add-bend",
        ),
    },
  ];
}

/** Position along the branch of the clicked point; the middle if the branch is no longer valid. */
function positionOn(app: AppContext, segmentId: string, world: Point): number {
  const segment = findSegment(app.doc, segmentId);
  if (!segment) return 0.5;
  const ends = segmentEnds(app.doc, segment);
  return ends ? projectT(ends[0], ends[1], world) : 0.5;
}

function addInlineAt(app: AppContext, segmentId: string, world: Point): void {
  const pos = positionOn(app, segmentId, world);
  let created = "";
  const changed = editDoc(
    app,
    (doc) => {
      if (!findSegment(doc, segmentId)) return;
      created = addInline(doc, segmentId, pos, app.t("table.inline.default")).id;
    },
    "add-inline",
  );
  if (changed && created) app.store.select({ type: "inline", id: created });
}

function splitAt(app: AppContext, segmentId: string, world: Point): void {
  const pos = positionOn(app, segmentId, world);
  let created = "";
  let len = "";
  const changed = editDoc(
    app,
    (doc) => {
      const segment = findSegment(doc, segmentId);
      if (!segment) return;
      len = segment.len.trim();
      created = splitSegment(doc, segment, pos)?.id ?? "";
    },
    "split",
  );
  if (!changed || !created) return;
  app.store.select({ type: "node", id: created });
  if (len) app.toast.show(app.t("toast.branchSplit", { len }));
}

/* ============================ inline label ============================ */

/** Ready-made colours: the same ones the labels of reference drawings use. */
const INLINE_COLORS: ReadonlyArray<{ key: string; hex: string }> = [
  { key: "color.orange", hex: "#e8942a" },
  { key: "color.green", hex: "#5aa060" },
  { key: "color.beige", hex: "#c9b273" },
  { key: "color.dark", hex: "#444444" },
  { key: "color.red", hex: "#c62828" },
  { key: "color.blue", hex: "#1d4fd7" },
];

export function inlineItems(app: AppContext, id: string): MenuItem[] {
  const t = app.t;
  const items: MenuItem[] = [
    {
      label: t("menu.editText"),
      run: () =>
        void textFlow(
          app,
          "dialog.text",
          () => findInline(app.doc, id)?.text ?? "",
          (doc, value) => {
            const inline = findInline(doc, id);
            if (inline) inline.text = value;
          },
        ),
    },
    { separator: true },
    { header: t("menu.colorHeader") },
  ];

  const paint = (hex: string): void =>
    void editDoc(
      app,
      (doc) => {
        const inline = findInline(doc, id);
        if (inline) inline.color = hex;
      },
      "inline-color",
    );

  const now = (findInline(app.doc, id)?.color ?? "").toLowerCase();
  for (const color of INLINE_COLORS) {
    // the one it already is says so, because a list of colours with no mark on
    // it makes you change one to find out which you had
    const chosen = now === color.hex;
    items.push({ label: `${chosen ? "● " : "○ "}${t(color.key)}`, run: () => paint(color.hex) });
  }
  items.push({
    label: t("menu.freeColor"),
    run: () => pickFreeColor(now, paint),
  });

  items.push({ separator: true });
  items.push({ label: t("menu.deleteInline"), danger: true, run: () => removeEntity(app, "inline", id) });
  return items;
}
