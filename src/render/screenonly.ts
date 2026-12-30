/**
 * What is on the sheet for whoever is working on it and never on paper. Such a
 * mark can take room, so a drawing going to a file or a printer has to be
 * measured without it as well as drawn without it.
 */
let leftOut = false;

/** Whether what is being measured or drawn is going to a file or a sheet of paper. */
export const screenMarksLeftOut = (): boolean => leftOut;

/** Measures and draws as if there were no marks of the screen. */
export function withoutScreenMarks<T>(fn: () => T): T {
  const before = leftOut;
  leftOut = true;
  try {
    return fn();
  } finally {
    leftOut = before;
  }
}
