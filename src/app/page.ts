import type { Store } from "@/core/store";
import type { MenuItem } from "@/ui/menu";
import type { AppContext, FileApi } from "./context";

/**
 * A project shared with other people that the page was opened for. It takes the
 * place of the linked file and the browser's own copy: the drawing comes from
 * the server and goes back to it.
 */
export interface OpenProject {
  readonly file: FileApi;
  /** gives the store the drawing, and from then on receives every edit */
  open(store: Store): void;
  /** the application is running: what is shown around the drawing can use it */
  attach(app: AppContext): void;
  /** stands in the command bar where the name of the file is otherwise */
  readonly bar: HTMLElement;
  /** what the File menu starts with, in place of New, Open and Save as */
  fileMenu(): MenuItem[];
}

/** What the page was opened for. Working alone, which is what `index.html` does, there is no project. */
export const page: { project?: OpenProject } = {};
