import { afterEach, describe, expect, it } from "vitest";
import {
  VIEW_MODES,
  cycleViewMode,
  getViewMode,
  setViewMode,
  showsBoard,
  showsSchematic,
  showsTables,
} from "@/ui/viewmode";

afterEach(() => setViewMode("board"));

describe("which view is on screen", () => {
  it("shows in each mode what its name says and nothing else", () => {
    const shown = VIEW_MODES.map((mode) => {
      setViewMode(mode);
      return [mode, showsBoard(), showsSchematic(), showsTables()];
    });
    expect(shown).toEqual([
      ["board", true, false, false],
      ["schematic", false, true, false],
      ["split", true, true, false],
      ["tables", false, false, true],
    ]);
  });

  it("goes round all of them and back to the first", () => {
    const seen = VIEW_MODES.map(() => {
      cycleViewMode();
      return getViewMode();
    });
    expect(seen).toEqual(["schematic", "split", "tables", "board"]);
  });
});
