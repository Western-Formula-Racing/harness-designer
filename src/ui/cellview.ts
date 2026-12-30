/**
 * Where a cell is when the tables are not on the sheet.
 *
 * Cells are edited by one piece of code, `sheet-edit.ts`, which works out from
 * the drawing where to put the field and the lists. In the table view they are
 * somewhere else on screen, and only that view knows where: it says so here,
 * and the editing asks. With no such view on screen the sheet is meant.
 */
export interface CellView {
  shown(): boolean;
  /** the box of a cell on screen, or null when the view has no such cell */
  rectOf(tableId: string, row: number, col: number): DOMRect | null;
  /** makes a cell the current one and brings it into view */
  goTo(tableId: string, row: number, col: number): void;
}

let view: CellView | null = null;

export function setCellView(next: CellView): void {
  view = next;
}

/** The view the cells are in, while it is on screen; null while it is the sheet. */
export const cellView = (): CellView | null => (view?.shown() ? view : null);
