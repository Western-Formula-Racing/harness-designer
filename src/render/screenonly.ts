/**
 * What is on the sheet for whoever is working on it and never on paper. Such a
 * mark can take room, so a drawing going to a file or a printer has to be
 * measured without it as well as drawn without it.
 */
type ScreenMark = "suggestions" | "notes";

let leftOut: readonly ScreenMark[] = [];

/** Whether what is being measured or drawn goes without these marks. */
export const isLeftOut = (mark: ScreenMark): boolean => leftOut.includes(mark);

/** Measures and draws as if there were no marks of the screen, or none of those given. */
export function withoutScreenMarks<T>(
  fn: () => T,
  marks: readonly ScreenMark[] = ["suggestions", "notes"],
): T {
  const before = leftOut;
  leftOut = [...before, ...marks];
  try {
    return fn();
  } finally {
    leftOut = before;
  }
}
