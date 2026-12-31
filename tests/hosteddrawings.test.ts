/** A file that is made a project of. */
import { beforeEach, expect, it, vi } from "vitest";
import { drawingFromFile } from "@/hosted/drawings";
import { t } from "@/i18n";

beforeEach(() => {
  vi.stubGlobal(
    "FileReader",
    class {
      result = "";
      onload?: () => void;
      readAsText(file: File): void {
        void file.text().then((text) => {
          this.result = text;
          this.onload?.();
        });
      }
    },
  );
});

const wide = (columns: number): File => {
  const row = [...new Array<string>(columns - 1).fill("x"), "last"];
  const table = { id: "t1", x: 0, y: 0, kind: "table", title: "Notes", head: row, rows: [row] };
  const doc = { nodes: [], segments: [], inlines: [], tables: [table] };
  return new File([JSON.stringify(doc)], "Car.json");
};

it("is not cut off without a word when a table in it has more columns than a project can", async () => {
  const { name, state } = await drawingFromFile(wide(2000));
  expect(name).toBe("Car");
  expect(state.filter(([, value]) => value === "last")).toHaveLength(1);
  await expect(drawingFromFile(wide(2001))).rejects.toThrow(t("live.problem.tooWide"));
});
