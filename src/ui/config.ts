/** Writing the setup of a project to a file, and reading one into the drawing that is open. */
import type { AppContext } from "@/app/context";
import { applyConfig, makeConfig, moduleKey, planConfig, readConfig } from "@/core/config";
import type { ConfigConflict, HarnessConfig } from "@/core/config";
import type { Module } from "@/core/types";
import { unitLabel } from "@/core/wiresize";
import { downloadBlob, fileNameOf, readDocFile } from "@/io/file";
import { safeGet, safeSet } from "@/io/storage";
import { openDialog } from "./dialogs";
import { keepModules, keptModules } from "./moduleLibrary";
import { editDefaults } from "./separate";

const NAME_KEY = "harness.configName";

const words = (tag: "p" | "b", text: string, className = ""): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
};

function option(
  kind: "checkbox" | "radio",
  label: string,
  checked: boolean,
): [HTMLElement, HTMLInputElement] {
  const wrap = document.createElement("label");
  wrap.className = "config__option";
  const box = document.createElement("input");
  box.type = kind;
  box.checked = checked;
  wrap.append(box, document.createTextNode(label));
  return [wrap, box];
}

/** The modules on the sheet, and those this browser keeps that are not on it. */
function modulesToShare(app: AppContext): Module[] {
  const all = new Map<string, Module>();
  for (const module of [...(app.doc.modules ?? []), ...keptModules()])
    if (module.name.trim() && !all.has(moduleKey(module))) all.set(moduleKey(module), module);
  return [...all.values()];
}

export async function exportConfig(app: AppContext): Promise<void> {
  const { doc, t } = app;
  const modules = modulesToShare(app);
  const name = document.createElement("input");
  name.id = "config-name";
  name.type = "text";
  name.autocomplete = "off";
  name.value = safeGet(NAME_KEY) ?? "HARNESS_CONFIG";
  const [nets, netsBox] = option("checkbox", t("config.nets", { n: doc.nets?.length ?? 0 }), true);
  const [wires, wiresBox] = option("checkbox", t("config.wires"), true);
  const [cables, cablesBox] = option("checkbox", t("config.cables", { n: doc.cables?.length ?? 0 }), true);
  const picks = modules.map((module) => option("checkbox", t("config.module", { name: module.name }), true));

  const ok = await openDialog<boolean>({
    title: t("config.export.title"),
    confirmLabel: t("config.export.ok"),
    cancelLabel: t("dialog.cancel"),
    fillBody: (body) => {
      const label = document.createElement("label");
      label.className = "field__label";
      label.htmlFor = name.id;
      label.textContent = t("config.name");
      const field = document.createElement("div");
      field.className = "field";
      field.append(label, name);
      body.append(field, nets, wires, cables, ...picks.map(([wrap]) => wrap));
      body.append(words("p", t("config.export.note"), "small muted"));
      return name;
    },
    confirmValue: () => true,
    cancelValue: () => false,
  });
  if (!ok) return;
  const title = name.value.trim().replace(/\.json$/i, "") || "HARNESS_CONFIG";
  safeSet(NAME_KEY, title);
  const config = makeConfig(doc, title, {
    nets: netsBox.checked,
    wires: wiresBox.checked,
    cables: cablesBox.checked,
    modules: modules.filter((_, i) => picks[i]![1].checked),
  });
  const file = fileNameOf(title, "json");
  downloadBlob(new Blob([JSON.stringify(config, null, 1)], { type: "application/json;charset=utf-8" }), file);
  app.toast.show(t("config.exported", { name: file }));
}

function pickFile(): Promise<File | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.addEventListener("change", () => resolve(input.files?.[0]));
    input.addEventListener("cancel", () => resolve(undefined));
    input.click();
  });
}

export async function importConfig(app: AppContext): Promise<void> {
  const file = await pickFile();
  if (!file) return;
  let config: HarnessConfig | null = null;
  try {
    config = readConfig(await readDocFile(file));
  } catch (err) {
    console.error("[harness] config not read", err);
  }
  if (!config) {
    app.toast.error(app.t("config.invalid", { name: file.name }));
    return;
  }
  await readIn(app, config, file.name);
}

/** Says what would come in, asks which side wins where the two differ, and does it. */
async function readIn(app: AppContext, config: HarnessConfig, file: string): Promise<void> {
  const { t } = app;
  const plan = planConfig(app.doc, config, keptModules());
  const adds = [
    plan.nets ? t("config.nets", { n: plan.nets }) : "",
    plan.cables ? t("config.cables", { n: plan.cables }) : "",
    plan.modules ? t("config.modules", { n: plan.modules }) : "",
  ].filter(Boolean);
  const [theirs, theirsBox] = option("radio", t("config.useTheirs"), true);
  const [mine, mineBox] = option("radio", t("config.useMine"), false);
  theirsBox.name = mineBox.name = "config-wins";

  const ok = await openDialog<boolean>({
    title: t("config.import.title", { name: config.name || file }),
    confirmLabel: t("config.import.ok"),
    cancelLabel: t("dialog.cancel"),
    fillBody: (body) => {
      body.append(
        words("p", adds.length ? t("config.adds", { list: adds.join(", ") }) : t("config.addsNone")),
      );
      if (plan.conflicts.length) {
        const list = document.createElement("ul");
        list.className = "config__list";
        for (const conflict of plan.conflicts) {
          const item = document.createElement("li");
          item.textContent = describe(app, conflict);
          list.append(item);
        }
        body.append(words("b", t("config.differ", { n: plan.conflicts.length })), list, theirs, mine);
      }
      body.append(words("p", t("config.import.note"), "small muted"));
      return plan.conflicts.length ? theirsBox : null;
    },
    confirmValue: () => true,
    cancelValue: () => false,
  });
  if (!ok) return;
  const replace = plan.conflicts.length > 0 && theirsBox.checked;
  if (config.modules?.length && !keepModules(config.modules, replace)) {
    app.toast.error(t("toast.storageFull"));
    return;
  }
  editDefaults(app, (doc) => applyConfig(doc, config, replace), "config");
  if (app.store.refused) return;
  app.refreshProps();
  app.toast.show(t("config.imported", { name: config.name || file }));
}

function describe({ t }: AppContext, { name, what, mine, theirs }: ConfigConflict): string {
  if (what === "module") return t("config.differ.module", { name });
  const show = (value: string): string =>
    what === "unit" && (value === "awg" || value === "mm2") ? unitLabel(value) : value;
  const label = t(`config.what.${what}`);
  const about = name || (what === "size" || what === "color" ? t("config.default") : "");
  return `${about ? `${about}, ` : ""}${label}: ${show(mine)} → ${show(theirs)}`;
}
