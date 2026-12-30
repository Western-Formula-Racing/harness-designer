/** What is wrong with a connector that is plugged into a module or mated with another. */
import { checkMateOf } from "@/core/mates";
import type { MateCheck } from "@/core/mates";
import type { AppContext } from "@/app/context";
import { isCollapsed } from "@/core/collapse";
import { findNode, mateOf } from "@/core/doc";
import { checkModules, hasText, wrongPins } from "@/core/modules";
import type { PinCheck } from "@/core/modules";
import { cellRect } from "@/render/tables";
import { expand } from "./collapse";
import { smallButton } from "./controls";
import { followDocument, openPanel } from "./panel";
import { CHECK_ID, div, openModule, words } from "./moduleWindow";

/** The pins of a plugged or mated connector that are not as the module or the other half has them, next to the mark that was pressed. */
export function openPlugCheck(app: AppContext, nodeId: string, at: { x: number; y: number }): void {
  const node = findNode(app.doc, nodeId);
  if (!node) return;
  openPanel({
    id: CHECK_ID,
    title: [node, mateOf(app.doc, nodeId)]
      .flatMap((n) => (n ? [n.name || app.t("validate.nodeUnnamed")] : []))
      .join(" ⟷ "),
    width: 360,
    at,
    render: (body) => {
      body.classList.add("nets");
      renderPlugCheck(app, nodeId, body);
    },
  });
  followDocument(app, CHECK_ID);
}

function renderPlugCheck(app: AppContext, nodeId: string, body: HTMLElement): void {
  const { t } = app;
  const check = checkModules(app.doc).find((c) => c.node.id === nodeId);
  const mated = check ? undefined : checkMateOf(app.doc, nodeId);
  if (mated) {
    renderMateCheck(app, nodeId, mated, body);
    return;
  }
  if (!check) {
    body.append(words("p", "small", t("module.notPlugged")));
    return;
  }
  const wrong = wrongPins(check);
  const { module, table } = check;
  if (check.wrongType) body.append(words("p", "netcard__open", t("module.wrongType")));
  body.append(
    words(
      "p",
      "",
      wrong.length
        ? t(wrong.length === 1 ? "module.warn.one" : "module.warn.many", {
            n: wrong.length,
            name: module.name,
          })
        : t("module.allMatch", { name: module.name }),
    ),
  );
  for (const pin of wrong) {
    const card = document.createElement("section");
    card.className = "netcard module__problem";
    card.setAttribute("aria-label", t("connector.pin", { pin: pin.pin }));
    card.append(
      words("b", "", t("connector.pin", { pin: pin.pin })),
      div("module__pair", words("span", "muted", t("module.needsLabel")), words("b", "", pin.need)),
      div(
        "module__pair",
        words("span", "muted", t("module.hasLabel")),
        words(
          "b",
          "",
          pin.verdict === "missing"
            ? t("module.state.missing")
            : hasText(app.doc, pin) || t("module.state.noNet"),
        ),
      ),
    );
    if (table && pin.rows.length)
      card.append(
        div(
          "netcard__line",
          smallButton(t("module.goTo", { pin: pin.pin }), () => {
            // to the side, or it would lie on the very row it leads to
            openPlugCheck(app, nodeId, { x: window.innerWidth, y: 130 });
            goToPin(app, table.id, pin);
          }),
        ),
      );
    body.append(card);
  }
  body.append(
    div(
      "stack",
      smallButton(t("module.open"), () => void openModule(app, module.id)),
    ),
  );
}

/** The pins of a mated pair that are not on the same net on both halves. */
function renderMateCheck(app: AppContext, nodeId: string, check: MateCheck, body: HTMLElement): void {
  const { t } = app;
  const [a, b] = check.nodes;
  const names = { a: a.name, b: b.name };
  const n = check.wrong.length;
  if (check.wrongType) body.append(words("p", "netcard__open", t("mate.wrongType", names)));
  body.append(
    words(
      "p",
      "",
      n ? t(n === 1 ? "mate.warn.one" : "mate.warn.many", { n, ...names }) : t("mate.allMatch", names),
    ),
  );
  for (const { pin, sides } of check.wrong) {
    const card = document.createElement("section");
    card.className = "netcard module__problem";
    card.setAttribute("aria-label", t("connector.pin", { pin }));
    card.append(words("b", "", t("connector.pin", { pin })));
    for (const { node, rows, nets } of sides) {
      const has = nets.join(" + ") || t(rows.length ? "mate.noNet" : "mate.noPin");
      card.append(div("module__pair", words("span", "muted", node.name), words("b", "", has)));
    }
    const line = div("netcard__line");
    for (const { node, table, rows } of sides) {
      if (!rows.length) continue;
      line.append(
        smallButton(t("mate.goTo", { name: node.name, pin }), () => {
          openPlugCheck(app, nodeId, { x: window.innerWidth, y: 130 });
          goToPin(app, table.id, { pin, rows });
        }),
      );
    }
    card.append(line);
    body.append(card);
  }
}

/** Brings the row of a pin into view, opening its table if it is folded, and marks it. */
function goToPin(app: AppContext, tableId: string, pin: Pick<PinCheck, "pin" | "rows">): void {
  const table = app.doc.tables.find((x) => x.id === tableId);
  if (!table) return;
  if (isCollapsed(table)) expand(app, tableId);
  app.renderer.pin = { table: tableId, cavity: pin.pin };
  requestAnimationFrame(() => {
    const now = app.doc.tables.find((x) => x.id === tableId);
    const box =
      (now && cellRect(now, pin.rows[0] ?? 0, 0)) ?? app.renderer.entityBBox({ type: "table", id: tableId });
    if (box) app.renderer.centerOn(box);
    app.renderer.requestRedraw();
  });
}
