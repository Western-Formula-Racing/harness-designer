/** The menu of the empty sheet. */
import { createJunction } from "@/core/graphedit";
import { cavityTable } from "@/core/factories";
import { snapTo } from "@/core/geometry";
import { anyTable } from "../collapse";
import type { MenuItem } from "../menu";
import { placeTable, tellPlacedFar } from "../insert";
import { startBranchFrom } from "./connector";
import { editDoc } from "./edit";
import type { AppContext } from "@/app/context";
import type { Point } from "@/core/types";

export function backgroundItems(app: AppContext, world: Point): MenuItem[] {
  const t = app.t;
  return [
    { label: t("menu.branchHere"), shortcut: "B", run: () => startBranchHere(app, world) },
    { separator: true },
    { label: t("menu.fitView"), shortcut: "F", run: () => app.renderer.fitView() },
    { label: t("cmd.separate"), run: () => app.commands.run("arrange.separate") },
    { label: t("cmd.guide"), shortcut: "F1", run: () => app.showGuide() },
    { label: t("menu.addCavityTable"), run: () => addCavityTableAt(app, world) },
    { separator: true },
    {
      label: t("collapse.all"),
      disabled: !anyTable(app, false),
      run: () => app.commands.run("tables.collapse"),
    },
    {
      label: t("collapse.none"),
      disabled: !anyTable(app, true),
      run: () => app.commands.run("tables.expand"),
    },
  ];
}

function startBranchHere(app: AppContext, world: Point): void {
  const snap = app.store.snapEnabled;
  let created = "";
  const changed = editDoc(
    app,
    (doc) => {
      created = createJunction(doc, snapTo(world.x, snap), snapTo(world.y, snap)).id;
    },
    "add-node",
  );
  if (changed && created) startBranchFrom(app, created);
}

function addCavityTableAt(app: AppContext, world: Point): void {
  const snap = app.store.snapEnabled;
  let created = "";
  let far = false;
  const changed = editDoc(
    app,
    (doc) => {
      const table = cavityTable(app.t, snapTo(world.x, snap), snapTo(world.y, snap), undefined, doc.wireUnit);
      far = placeTable(app, doc, table);
      created = table.id;
    },
    "add-table",
  );
  if (!changed || !created) return;
  app.store.select({ type: "table", id: created });
  if (far) tellPlacedFar(app, created);
}
