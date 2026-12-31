/**
 * What a table row is called while several people edit one drawing.
 *
 * A row number means another pin as soon as somebody adds a row above it, so a
 * row has a name of its own for as long as it exists. The name is kept beside
 * the row and never in it: the drawing and its file do not know about it.
 */

const ids = new WeakMap<string[], string>();

let made = 0;

/** Random text that no other window has. `randomUUID` is missing on a page served over plain http. */
export function randomPart(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (byte) => byte.toString(36).padStart(2, "0")).join("");
}

/** For rows named outside a shared project, as when a file becomes one. */
let ours: string | undefined;

export const rowId = (row: string[]): string | undefined => ids.get(row);

export function setRowId(row: string[], id: string): void {
  ids.set(row, id);
}

/** A name no row has had. `session` is what tells two windows apart. */
export const newRowId = (session = (ours ??= randomPart())): string => `${session}-${(made++).toString(36)}`;
