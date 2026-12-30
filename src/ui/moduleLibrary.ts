/** The modules kept for other drawings, and what was said about the parts of a board. */
import type { AppContext } from "@/app/context";
import { copyModule, normalizeModule } from "@/core/modules";
import type { BoardPart } from "@/core/netlist";
import type { Module } from "@/core/types";
import { safeGet, safeSet } from "@/io/storage";

const KEPT_KEY = "harness.modules";

export function keptModules(): Module[] {
  try {
    const raw: unknown = JSON.parse(safeGet(KEPT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.flatMap((m) => normalizeModule(m) ?? []) : [];
  } catch {
    return [];
  }
}

export const sameName = (a: Module, b: Module): boolean =>
  a.name.trim().toLowerCase() === b.name.trim().toLowerCase();

/** Keeps a module for other drawings, in place of the one kept under the same name. */
export function keep(app: AppContext, module: Module): void {
  const { t } = app;
  const all = [...keptModules().filter((m) => !sameName(m, module)), copyModule(module)];
  if (safeSet(KEPT_KEY, JSON.stringify(all)) === "ok")
    app.toast.show(t("toast.moduleKept", { name: module.name }));
  else app.toast.error(t("toast.storageFull"));
}

/** Keeps the modules of a setup. One kept under the same name stays, unless it is to be replaced. */
export function keepModules(modules: readonly Module[], replace: boolean): boolean {
  const mine = keptModules();
  const wanted = modules.filter((m) => replace || !mine.some((k) => sameName(k, m))).map(copyModule);
  if (!wanted.length) return true;
  const all = [...mine.filter((k) => !wanted.some((m) => sameName(k, m))), ...wanted];
  return safeSet(KEPT_KEY, JSON.stringify(all)) === "ok";
}

export function forget(app: AppContext, module: Module): void {
  safeSet(KEPT_KEY, JSON.stringify(keptModules().filter((m) => !sameName(m, module))));
  app.toast.show(app.t("toast.moduleForgotten", { name: module.name }));
}

/** What was said to plug into a part of a board, by its part number: asked once for each. */
export const PLUGS_KEY = "harness.boardParts";

export function rememberedPlugs(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(safeGet(PLUGS_KEY) ?? "{}");
    return typeof raw === "object" && raw !== null ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export const partKey = (part: BoardPart): string => (part.comment || part.footprint).trim().toLowerCase();
