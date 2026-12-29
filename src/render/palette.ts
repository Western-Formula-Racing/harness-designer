/**
 * Drawing colours.
 *
 * The sheet has two guises: **paper**, the usual one, and **dark**, which
 * follows the interface theme because a white sheet in a dark room is blinding.
 *
 * One rule never changes: **export and print always use paper**. A harness
 * drawing ends up on an A3 sheet in a workshop, not on a screen, and nobody
 * prints a black background. The renderer forces paper with `withPaper(...)`
 * when it produces the SVG to export.
 *
 * Termination symbols (plug, ring, faston, splice) keep their own colours in
 * both guises: they stand for physical objects, and recognizing them at a
 * colpo d'occhio conta più dell'uniformità cromatica.
 */

import { isVeryDark } from "@/core/colors";

export interface DrawingPalette {
  /** sheet background */
  paper: string;
  /** reticolo */
  grid: string;
  /** bundle outline */
  bundleOuter: string;
  /** inside of the bundle, the "tube" */
  bundleInner: string;
  /** text of nodes and of labels on the sheet */
  text: string;
  /** secondary text of the title block */
  textDim: string;
  /** table background */
  tableBg: string;
  /** table header */
  tableHeadBg: string;
  /** the plain ground of a title: a folded table, or a title that has something else to say */
  tableTitleBg: string;
  /** the bar with the title of a table, and what is written on it */
  titleBar: string;
  titleText: string;
  /** outer table border */
  tableBorder: string;
  /** inner table rules */
  tableLine: string;
  /** outline of the colour swatches */
  swatchBorder: string;
  /** a wire whose colour nobody has said */
  wireUnknown: string;
  /** row in error, from the two-ends rule */
  errorFill: string;
  errorStroke: string;
  /** selection highlight */
  selection: string;
  /** cell marked by Find, and the edge of the current one */
  foundFill: string;
  foundEdge: string;
  /** company mark in the title block */
  company: string;
}

const PAPER: DrawingPalette = {
  paper: "#fafafa",
  grid: "#e9e7e7",
  bundleOuter: "#231f20",
  bundleInner: "#ffffff",
  text: "#000000",
  textDim: "#6f6869",
  tableBg: "#ffffff",
  tableHeadBg: "#f3f2f2",
  tableTitleBg: "#e2dfdf",
  titleBar: "#231f20",
  titleText: "#dea900",
  tableBorder: "#231f20",
  tableLine: "#b5b0b0",
  swatchBorder: "#575152",
  wireUnknown: "#a39c9d",
  errorFill: "#ffe3e3",
  errorStroke: "#c62828",
  selection: "#dea900",
  foundFill: "#ffe600",
  foundEdge: "#000000",
  company: "#000000",
};

const DARK: DrawingPalette = {
  paper: "#171415",
  // barely there: on a dark background a strong grid dazzles and hides the line
  grid: "#221e1f",
  bundleOuter: "#a39c9d",
  bundleInner: "#231f20",
  text: "#ffffff",
  textDim: "#b9b3b4",
  tableBg: "#231f20",
  tableHeadBg: "#332d2e",
  tableTitleBg: "#3d3637",
  titleBar: "#000000",
  titleText: "#dea900",
  tableBorder: "#8a8384",
  tableLine: "#4a4445",
  swatchBorder: "#a39c9d",
  wireUnknown: "#7d7677",
  errorFill: "#3a2126",
  errorStroke: "#ef5b6b",
  selection: "#dea900",
  foundFill: "#ffe600",
  foundEdge: "#ffffff",
  company: "#dea900",
};

/** Light enough to outline black, soft enough not to shout over the colours beside it. */
const HALO = "#b9b3b4";

let active: DrawingPalette = PAPER;
let screen: DrawingPalette = PAPER;

/** Palette in use: the drawing modules read it on every stroke. */
export const palette = (): DrawingPalette => active;

/**
 * The edge to draw round a wire that would otherwise vanish into the dark sheet.
 *
 * Only black and what is nearly black have one, and only on screen in the dark
 * guise: every other colour is already told from the sheet by being itself, and
 * on paper (which is what prints) black needs no help. Null means none.
 */
export function wireHalo(hex: string): string | null {
  return active === DARK && isVeryDark(hex) ? HALO : null;
}

/** Sets the on-screen guise from the interface theme. */
export function setDrawingTheme(theme: "light" | "dark"): void {
  screen = theme === "dark" ? DARK : PAPER;
  active = screen;
}

/**
 * Runs a function in the paper guise whatever the theme, which is what makes
 * export and print independent of how you happen to be working.
 */
export function withPaper<T>(fn: () => T): T {
  const previous = active;
  active = PAPER;
  try {
    return fn();
  } finally {
    active = previous;
  }
}
