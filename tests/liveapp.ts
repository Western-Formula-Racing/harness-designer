import { vi } from "vitest";
import type { AppContext } from "@/app/context";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { setCellView } from "@/ui/cellview";
import { closeColorPicker } from "@/ui/colorpicker";
import { createDialogs } from "@/ui/dialogs";
import { initInlineEdit } from "@/ui/inline-edit";
import { closeMenu } from "@/ui/menu";
import { FakeShared } from "./fakeshared";
import { type LiveElement, page } from "./livedom";

type Said = ReturnType<typeof vi.fn<(message: string) => void>>;

export interface LiveApp {
  store: Store;
  app: AppContext;
  show: Said;
  error: Said;
}

/** The application round a drawing: real fields, menus and windows, on a sheet where a unit is a pixel. */
export function openApp(doc: HarnessDoc, shared: true): LiveApp & { shared: FakeShared };
export function openApp(doc: HarnessDoc): LiveApp;
export function openApp(doc: HarnessDoc, isShared = false): LiveApp & { shared?: FakeShared } {
  const store = new Store();
  store.load(doc);
  // what an edit works out by itself is settled first, so that only what the tests do is counted
  store.edit(() => undefined);
  const shared = isShared ? new FakeShared(store, store.doc) : undefined;
  const show: Said = vi.fn();
  const error: Said = vi.fn();
  const layer = page.document as unknown as Document;
  const host = layer.createElement("div");
  layer.body.append(host);
  const renderer = {
    worldToScreen: (p: { x: number; y: number }) => p,
    screenToWorld: (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX, y: ev.clientY }),
    requestRedraw: vi.fn(),
    redrawNow: vi.fn(),
    entityBBox: () => null,
    nodeNear: () => null,
  } as unknown as AppContext["renderer"];
  initInlineEdit({ host, renderer, store });
  const app = {
    t,
    store,
    get doc() {
      return store.doc;
    },
    renderer,
    dialogs: createDialogs(t),
    toast: { show, error },
    refreshProps: vi.fn(),
  } as unknown as AppContext;
  return { store, app, show, error, ...(shared ? { shared } : {}) };
}

/** Takes away what a test left open, and the store behind it. */
export function closeApp(): void {
  closeMenu();
  closeColorPicker();
  setCellView({ shown: () => false, rectOf: () => null, goTo: () => undefined });
  const another = new Store();
  initInlineEdit({
    host: page.body as unknown as HTMLElement,
    renderer: {} as AppContext["renderer"],
    store: another,
  });
  // a field that is still open is given up when another drawing is opened
  another.load({});
}

export const all = (selector: string): LiveElement[] => page.body.querySelectorAll(selector);

const byText = (selector: string, text: string, of: (el: LiveElement) => string): LiveElement => {
  const found = all(selector).find((el) => of(el) === text);
  if (!found) throw new Error(`nothing says "${text}" among ${all(selector).map(of).join(", ")}`);
  return found;
};
/** Picks an entry of the open menu. */
export const pick = (label: string): void =>
  void byText(".menu__item", label, (el) => el.children[0]!.textContent).fire("click");
/** Clicks a button of a window or a panel. */
export const press = (label: string): void =>
  void byText("button", label, (el) => el.attrs["aria-label"] ?? el.textContent).fire("click");
