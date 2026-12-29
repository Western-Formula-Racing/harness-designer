/**
 * The black band across the top: the file being worked on and the mark of the
 * team. In the desktop app it is also the bar the window is moved by, and the
 * system draws its buttons over the ends of it (`desktop/src/window.ts`).
 */
import type { AppContext } from "@/app/context";
import logo from "@/assets/wfr-logo.png";

export function renderTitlebar(app: AppContext, host: HTMLElement): void {
  const file = document.createElement("span");
  file.className = "titlebar__file";
  const mark = document.createElement("img");
  mark.className = "titlebar__logo";
  mark.src = logo;
  mark.alt = "Western Formula Racing";
  mark.draggable = false;
  host.replaceChildren(file, mark);

  const show = (): void => void (file.textContent = app.file.name ?? "");
  app.file.onChange(show);
  show();
}
