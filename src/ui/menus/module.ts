/** The menu of a module on the sheet. */
import { rotateModule } from "../modules";
import { openModule } from "../moduleWindow";
import { removeEntity } from "./edit";
import type { MenuItem } from "../menu";
import type { AppContext } from "@/app/context";

export function moduleItems(app: AppContext, id: string): MenuItem[] {
  const t = app.t;
  return [
    { label: t("module.open"), run: () => void openModule(app, id) },
    { label: t("cmd.rotateModule"), shortcut: "R", run: () => rotateModule(app, id) },
    { separator: true },
    { label: t("module.delete"), danger: true, run: () => removeEntity(app, "module", id) },
  ];
}
