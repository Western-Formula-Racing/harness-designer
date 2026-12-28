/**
 * The lengths of whole wires, in a floating panel: from which connector to which,
 * and how long. The branches are worked out from them.
 */
import type { AppContext } from "@/app/context";
import { findNode } from "@/core/doc";
import { formatLengthMm, parseLengthMm } from "@/core/length";
import { addsUp } from "@/core/routing";
import { estimateAfresh, importTotals, setTotal, totalState } from "@/core/totals";
import type { TotalsImport } from "@/core/totals";
import type { WireTotal } from "@/core/types";
import { iconButton, line, nameField, select, smallButton } from "./controls";
import { followDocument, openPanel, refreshPanel } from "./panel";
import { editLengths, toggleScale } from "./scale";

const PANEL_ID = "totals";

/** What is being picked for a new total; the panel is built again after every edit. */
let from = "";
let to = "";

function readTables(app: AppContext): void {
  const { t } = app;
  let result: TotalsImport = { read: 0, differ: [], loose: 0 };
  editLengths(app, (doc) => void (result = importTotals(doc)), "totals-import");
  const { read, differ, loose } = result;
  if (!read && !differ.length && !loose) {
    app.toast.error(t("toast.totalsNone"));
    return;
  }
  const said = [t("toast.totalsRead", { n: read })];
  if (differ.length) said.push(t("toast.totalsDiffer", { list: differ.join(", ") }));
  if (loose) said.push(t("toast.totalsLoose", { n: loose }));
  if (differ.length || loose) app.toast.error(said.join(" "));
  else app.toast.show(said.join(" "));
}

function renderTotal(app: AppContext, total: WireTotal): HTMLElement {
  const { t } = app;
  const name = (id: string): string => findNode(app.doc, id)?.name.trim() ?? "";
  const ends = { a: name(total.a), b: name(total.b) };
  const card = document.createElement("section");
  card.className = "netcard";
  card.setAttribute("aria-label", t("totals.between", ends));

  const what = document.createElement("span");
  what.className = "totals__ends";
  what.textContent = `${ends.a} → ${ends.b}`;
  const text = `${Number(total.mm.toFixed(3))} mm`;
  const field = nameField(text, t("totals.length", ends), (value) => {
    const mm = parseLengthMm(value);
    if (mm === null) {
      app.toast.error(t("toast.totalInvalid"));
      return false;
    }
    // the same length written another way: the field goes back to how it was
    if (addsUp(mm, total.mm)) return false;
    editLengths(app, (doc) => setTotal(doc, total.a, total.b, mm), "totals");
    return true;
  });
  field.classList.add("totals__length");
  const remove = (): void => editLengths(app, (doc) => setTotal(doc, total.a, total.b, null), "totals");
  card.append(line(what, field, iconButton("trash", t("totals.delete", ends), remove)));

  const state = totalState(app.doc, total);
  if (state !== "ok") {
    const bad = document.createElement("p");
    bad.className = "small netcard__open";
    bad.textContent = t(`totals.bad.${state}`, { ...ends, len: formatLengthMm(total.mm) });
    card.append(bad);
  }
  return card;
}

function render(app: AppContext, body: HTMLElement): void {
  const { t } = app;
  const { doc } = app;
  const intro = document.createElement("p");
  intro.className = "small muted";
  intro.textContent = t("totals.intro");
  body.append(
    intro,
    line(smallButton(t("totals.import"), () => readTables(app), { tip: t("totals.import.tip") })),
  );

  const ends = doc.nodes
    .filter((n) => n.kind === "connector" && n.style !== "splice" && n.name.trim())
    .map((n) => ({ value: n.id, label: n.name.trim() }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const known = (id: string): string => (ends.some((e) => e.value === id) ? id : "");
  from = known(from);
  to = known(to);

  const length = document.createElement("input");
  length.type = "text";
  length.id = "totals-new";
  length.className = "totals__length";
  length.dataset["keep"] = "";
  length.placeholder = "600 mm";
  length.setAttribute("aria-label", t("totals.newLength"));
  const add = (): void => {
    const mm = parseLengthMm(length.value);
    if (!from || !to || from === to) {
      app.toast.error(t("toast.totalEnds"));
      return;
    }
    if (mm === null) {
      app.toast.error(t("toast.totalInvalid"));
      return;
    }
    const [a, b] = [from, to];
    to = "";
    length.value = "";
    editLengths(app, (d) => setTotal(d, a, b, mm), "totals");
    // one that was there already changes nothing, and the lists still have to be cleared
    refreshPanel(PANEL_ID);
  };
  length.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") add();
  });
  body.append(
    line(
      select([{ value: "", label: t("totals.from") }, ...ends], from, t("totals.from"), (v) => (from = v)),
      select([{ value: "", label: t("totals.to") }, ...ends], to, t("totals.to"), (v) => (to = v)),
    ),
    line(length, smallButton(t("nets.add"), add)),
  );

  for (const total of doc.totals ?? []) body.append(renderTotal(app, total));
  if (!doc.totals) return;

  const hint = document.createElement("p");
  hint.className = "small muted";
  hint.textContent = t(doc.scale?.on ? "totals.slide" : "totals.scaleOff");
  body.append(hint);
  body.append(
    line(
      smallButton(t("totals.afresh"), () => editLengths(app, estimateAfresh, "totals"), {
        tip: t("totals.afresh.tip"),
      }),
    ),
  );
  if (!doc.scale?.on) body.append(line(smallButton(t("scale.on"), () => toggleScale(app, false))));
}

export function openTotals(app: AppContext): void {
  openPanel({
    id: PANEL_ID,
    title: app.t("totals.title"),
    titleKey: "totals.title",
    side: true,
    width: 380,
    dock: "top-right",
    render: (body) => {
      body.classList.add("nets");
      render(app, body);
    },
  });
  followDocument(app, PANEL_ID);
}
