import { findNode, isLineSplice, isSpliceNode } from "@/core/doc";
import { canBusItems, canBusItemsOfNet } from "../canbus";
import { connectSpliceFlow } from "../cansplice";
import { deleteConnectorFlow } from "./connector";
import type { MenuItem } from "../menu";
import type { SchematicMenuTarget } from "../schematic";
import type { AppContext } from "@/app/context";

/**
 * The right-click menu of the schematic for what is not a wire: the background
 * offers the view, a connector or a splice offers to be deleted, and a splice in a
 * line to be connected to something more.
 */
export function schematicMenuItems(app: AppContext, target: SchematicMenuTarget): MenuItem[] {
  const t = app.t;
  if (target.kind === "background") {
    return [{ label: t("menu.zoomToFit"), shortcut: "F", run: () => app.schematic.fitView() }];
  }
  const node = target.nodeId ? findNode(app.doc, target.nodeId) : undefined;
  const net = target.net;
  const netItems: MenuItem[] = net
    ? [
        { header: t("menu.netHeader", { net }) },
        { label: t("menu.netHighlight"), run: () => app.focusNet(net) },
        ...canBusItemsOfNet(app, net),
        { separator: true },
      ]
    : [];
  // a name with no node on the sheet is a splice unless it has a cavity table to be the connector's
  const splice = node ? isSpliceNode(node) : !target.hasTable;
  return [
    ...netItems,
    { header: target.name },
    ...(node && !net ? canBusItems(app, node.id) : []),
    ...(node && isLineSplice(node)
      ? [{ label: t("menu.connectSplice"), run: () => void connectSpliceFlow(app, node.id) }]
      : []),
    {
      label: t(splice ? "menu.deleteSplice" : "menu.deleteConnector"),
      danger: true,
      run: () => void deleteConnectorFlow(app, target.name, target.nodeId, splice, target.hasTable === true),
    },
  ];
}
