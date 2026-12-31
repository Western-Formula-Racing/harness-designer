/** Putting a module on the sheet, and turning one that is there. */
import type { AppContext } from "@/app/context";
import { snapTo } from "@/core/geometry";
import { copyModule, moduleShape, newModule, turnModule } from "@/core/modules";
import type { Module } from "@/core/types";
import { pickFrom } from "./catalog";
import { viewCenter } from "./insert";
import { settleNewModule, settleSheetDrop } from "./separate";
import { keptModules } from "./moduleLibrary";
import { openModule } from "./moduleWindow";

/** Adds a new module and opens it, or one of those that were kept. */
export async function insertModule(app: AppContext): Promise<void> {
  const { t, store } = app;
  const kept = keptModules();
  let from: Module | undefined;
  if (kept.length) {
    const choice = await pickFrom(app, {
      title: t("module.insert"),
      items: kept.map((m, i) => ({
        key: String(i),
        name: m.name || t("module.unnamed"),
        detail: t("module.socketCount", { n: m.sockets.length }),
        words: [m.maker, m.partNumber].join(" "),
      })),
      current: "",
      newLabel: t("module.new"),
      clearable: false,
    });
    if (!choice) return;
    if (choice.type === "pick") from = kept[Number(choice.key)];
  }
  const module = from ? copyModule(from) : newModule(t("module.defaultName"));
  const center = viewCenter(app);
  // one undo step for putting it there and saying what it is, and none at all if that is cancelled
  store.beginLive();
  store.live((doc) => {
    const { box } = moduleShape(doc, module);
    module.x = snapTo(center.x - box.w / 2, store.snapEnabled);
    module.y = snapTo(center.y - box.h / 2, store.snapEnabled);
    doc.modules = [...(doc.modules ?? []), module];
    settleNewModule(doc, app.renderer, store.snapEnabled, module.id);
  }, "module");
  store.select({ type: "module", id: module.id });
  const box = app.renderer.entityBBox({ type: "module", id: module.id });
  if (box) app.renderer.centerOn(box);
  if (from) store.endLive("module");
  // a project that takes no edits just now has no module to open, and is waiting for the end of this one
  else if (!openModule(app, module.id)) store.cancelLive();
}

/** Turns a module a quarter clockwise, clear of what it would then lie on, in one undo step. */
export function rotateModule(app: AppContext, id: string): void {
  const { store, t } = app;
  store.beginLive();
  store.live((doc) => turnModule(doc, id), "module");
  if (settleSheetDrop(app, "module", id) === "far") app.toast.show(t("toast.dropFar"));
  store.endLive("module");
}
