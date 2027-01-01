/**
 * The cables of the drawing, in a floating panel: what each one is, which wires
 * are in it, and where its shield is grounded.
 */
import type { AppContext } from "@/app/context";
import {
  CABLE_KINDS,
  addCable,
  addCableColumn,
  adoptCables,
  cableKind,
  cableStates,
  deleteCable,
  findCable,
  renameCable,
  setGround,
  setWireCable,
  unusedCableNames,
} from "@/core/cables";
import type { CableKind, CableNameProblem, CableState } from "@/core/cables";
import { cavityTables, cell, tableColumns } from "@/core/cavity";
import { formatLengthMm } from "@/core/length";
import { routeWires } from "@/core/routing";
import type { HarnessDoc, WireRow } from "@/core/types";
import { iconButton, line, nameField, select, smallButton } from "./controls";
import { openMenu } from "./menu";
import type { MenuItem } from "./menu";
import { followDocument, openPanel } from "./panel";
import { widenTables } from "./separate";

const PANEL_ID = "cables";

const lacksColumn = (doc: HarnessDoc): boolean =>
  doc.tables.some((table) => {
    if (table.kind !== "table") return false;
    const cols = tableColumns(table);
    return cols.cavity !== undefined && cols.dest !== undefined && cols.cable === undefined;
  });

/** Inside an edit: every cavity table gets somewhere to say which cable a wire is in. */
function ensureColumn(app: AppContext, doc: HarnessDoc): void {
  if (!lacksColumn(doc)) return;
  widenTables(doc, app.renderer, app.store.snapEnabled, () => addCableColumn(doc, app.t("table.head.cable")));
}

/** Puts a wire in a cable, or takes it out with an empty name. */
export function assignCable(
  app: AppContext,
  ends: readonly [string, string],
  name: string,
  kind?: CableKind,
): void {
  let written = 0;
  app.store.edit((doc) => {
    ensureColumn(app, doc);
    written = setWireCable(doc, ends, name, kind);
  }, "cable");
  if (!written && !app.store.refused) app.toast.error(app.t("toast.cableNone"));
}

async function assignNewCable(app: AppContext, ends: readonly [string, string]): Promise<void> {
  const name = (
    await app.dialogs.prompt({ title: app.t("cables.new"), label: app.t("cables.name") })
  )?.trim();
  if (!name) return;
  assignCable(app, ends, name, "twisted");
  openCables(app);
}

/** The list of cables to put a wire in, from its menu or its cell. */
export function openCableMenu(
  app: AppContext,
  at: { x: number; y: number },
  ends: readonly [string, string],
  now: string,
): void {
  const { t } = app;
  const current = findCable(app.doc, now)?.name;
  const items: MenuItem[] = [{ header: `${ends[0]} → ${ends[1]}` }];
  for (const cable of app.doc.cables ?? []) {
    items.push({
      label: (cable.name === current ? "● " : "○ ") + cable.name,
      find: cable.name,
      shortcut: t(`cables.short.${cableKind(cable)}`),
      run: () => assignCable(app, ends, cable.name),
    });
  }
  items.push(
    { separator: true },
    { label: t("menu.cableNew"), run: () => void assignNewCable(app, ends) },
    { label: t("menu.cableClear"), disabled: !current, run: () => assignCable(app, ends, "") },
  );
  openMenu(at.x, at.y, items, app.doc.cables?.length ? { query: "" } : undefined);
}

/* ---------------- panel ---------------- */

const wireLabel = (wire: WireRow): string => {
  const what = wire.net ?? (wire.func || wire.color);
  return `${wire.from} → ${wire.to}${what ? ` (${what})` : ""}`;
};

/** The pins of a connector, as suggestions for where a drain goes. */
function pinsOf(doc: HarnessDoc, connector: string): string[] {
  const ct = cavityTables(doc).find((c) => c.owner === connector);
  if (!ct) return [];
  const cavities = ct.table.rows.map((row) => cell(row, ct.cols.cavity)).filter(Boolean);
  return [...new Set(cavities)].map((c) => `${connector}.${c}`);
}

/** Where the shield is grounded, at each end and at any the cable used to have, to be put right there. */
function renderShield(app: AppContext, state: CableState): HTMLElement[] {
  const { t } = app;
  const { cable } = state;
  const ends = new Set([...(state.ends ?? []), ...(cable.grounds ?? []).map((g) => g.end)]);
  return [...ends].map((end, i) => {
    const ground = cable.grounds?.find((g) => g.end === end);
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!ground;
    box.addEventListener("change", () =>
      app.store.edit((doc) => setGround(doc, cable.name, end, box.checked ? "" : null), "cable-ground"),
    );
    const label = document.createElement("label");
    label.className = "cable__ground";
    label.append(box, document.createTextNode(t("cables.groundAt", { end })));
    if (!ground) return line(label);
    const id = `cable-drain-${cable.name}-${i}`;
    const input = document.createElement("input");
    input.type = "text";
    input.value = ground.to;
    input.placeholder = t("cables.drainTo");
    input.setAttribute("aria-label", t("cables.drainTo"));
    input.setAttribute("list", id);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") input.blur();
    });
    input.addEventListener("change", () =>
      app.store.edit((doc) => setGround(doc, cable.name, end, input.value), "cable-ground"),
    );
    const list = document.createElement("datalist");
    list.id = id;
    for (const pin of pinsOf(app.doc, end)) list.append(new Option(pin, pin));
    return line(label, input, list);
  });
}

function renderCable(app: AppContext, state: CableState, loose: readonly WireRow[]): HTMLElement {
  const { t } = app;
  const { cable, wires, ends, lengthMm } = state;
  const card = document.createElement("section");
  card.className = "netcard";
  card.setAttribute("aria-label", cable.name);
  const change = (reason: string, fn: (target: NonNullable<ReturnType<typeof findCable>>) => void): void =>
    void app.store.edit((doc) => {
      const target = findCable(doc, cable.name);
      if (target) fn(target);
    }, reason);

  const rename = (next: string): boolean => {
    let problem: CableNameProblem | null = null;
    app.store.edit((doc) => {
      problem = renameCable(doc, cable.name, next);
    }, "cable-rename");
    if (problem) app.toast.error(t(`toast.cableName.${problem as CableNameProblem}`, { name: next.trim() }));
    return !problem;
  };
  const remove = (): void => {
    app.store.edit((doc) => deleteCable(doc, cable.name), "cable-delete");
    if (app.store.refused) return;
    app.toast.show(t("toast.cableDeleted", { name: cable.name }));
  };
  card.append(
    line(
      nameField(cable.name, t("cables.name"), rename),
      iconButton("trash", t("cables.delete", { name: cable.name }), remove),
    ),
  );

  const cores = document.createElement("input");
  cores.type = "text";
  cores.inputMode = "numeric";
  cores.className = "cable__cores";
  cores.value = cable.cores ? String(cable.cores) : "";
  cores.placeholder = "?";
  cores.setAttribute("aria-label", t("cables.cores"));
  cores.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") cores.blur();
  });
  cores.addEventListener("change", () => {
    const n = Number(cores.value.trim() || "0");
    if (!Number.isInteger(n) || n < 0 || n > 200) {
      cores.value = cable.cores ? String(cable.cores) : "";
      return;
    }
    change("cable-cores", (target) => (target.cores = n));
  });
  card.append(
    line(
      select(
        (Object.keys(CABLE_KINDS) as CableKind[]).map((k) => ({ value: k, label: t(`cables.kind.${k}`) })),
        cableKind(cable),
        t("cables.kind"),
        (kind) =>
          change("cable-kind", (target) => {
            const { twisted, shielded, cores: usual } = CABLE_KINDS[kind as CableKind];
            target.twisted = twisted;
            target.shielded = shielded;
            if (usual) target.cores = usual;
            if (!shielded) delete target.grounds;
          }),
      ),
      cores,
      t("cables.coresAfter"),
    ),
  );

  const status = document.createElement("p");
  const bad = wires.length > 0 && !ends;
  status.className = "small" + (bad ? " netcard__open" : "");
  status.textContent = !wires.length
    ? t("cables.empty")
    : ends
      ? t("cables.runs", {
          a: ends[0],
          b: ends[1],
          len: lengthMm ? formatLengthMm(lengthMm) : t("cables.noLength"),
        })
      : t("cables.badEnds");
  card.append(status);

  for (const { wire } of wires) {
    card.append(
      line(
        wireLabel(wire),
        iconButton("close", t("cables.takeOut", { wire: `${wire.from} → ${wire.to}` }), () =>
          assignCable(app, [wire.from, wire.to], ""),
        ),
      ),
    );
  }
  if (loose.length && (!cable.cores || state.runs.length < cable.cores)) {
    // once a cable has two ends, the wires that run between them come first
    const between = (w: WireRow): boolean =>
      !!ends && ends.every((e) => [w.from, w.to].some((p) => p === e || p.startsWith(`${e}.`)));
    const sorted = [...loose].sort((a, b) => Number(between(b)) - Number(between(a)));
    card.append(
      line(
        select(
          [
            { value: "", label: t("cables.addWire") },
            ...sorted.map((w) => ({ value: String(w.index), label: wireLabel(w) })),
          ],
          "",
          t("cables.addWire"),
          (value) => {
            const wire = loose.find((w) => String(w.index) === value);
            if (wire) assignCable(app, [wire.from, wire.to], cable.name);
          },
        ),
      ),
    );
  }
  if (cable.shielded) card.append(...renderShield(app, state));
  return card;
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("cables.intro");

  const input = document.createElement("input");
  input.type = "text";
  input.id = "cables-new";
  input.dataset["keep"] = "";
  input.placeholder = t("cables.newName");
  input.setAttribute("aria-label", t("cables.newName"));
  const kind = select(
    (Object.keys(CABLE_KINDS) as CableKind[]).map((k) => ({ value: k, label: t(`cables.kind.${k}`) })),
    "twisted",
    t("cables.kind"),
    () => undefined,
  );
  const create = (): void => {
    const name = input.value.trim();
    if (!name) return;
    if (findCable(app.doc, name)) {
      app.toast.error(t("toast.cableName.taken", { name }));
      return;
    }
    app.store.edit((doc) => {
      addCable(doc, name, kind.value as CableKind);
      ensureColumn(app, doc);
    }, "cable-add");
    if (app.store.refused) return;
    const field = document.querySelector<HTMLInputElement>("#cables-new");
    if (!field) return;
    field.value = "";
    field.focus();
  };
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") create();
  });
  body.append(intro, line(input, kind, smallButton(t("nets.add"), create)));

  const unused = unusedCableNames(app.doc);
  if (unused.length) {
    body.append(
      line(
        t("cables.found", { list: unused.slice(0, 5).join(", ") + (unused.length > 5 ? ", …" : "") }),
        smallButton(t("cables.adopt"), () => app.store.edit(adoptCables, "cable-adopt")),
      ),
    );
  }

  const routes = routeWires(app.doc);
  const loose = routes.map((r) => r.wire).filter((w) => !w.cable);
  for (const state of cableStates(app.doc, routes)) body.append(renderCable(app, state, loose));
}

export function openCables(app: AppContext): void {
  openPanel({
    id: PANEL_ID,
    title: app.t("cables.title"),
    titleKey: "cables.title",
    side: true,
    width: 380,
    dock: "top-right",
    render: (body) => {
      body.classList.add("nets");
      render(app, body);
    },
  });
  followDocument(app, PANEL_ID);
  document.getElementById("cables-new")?.focus();
}
