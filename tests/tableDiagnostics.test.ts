import { expect, it } from "vitest";
import { tableDiagnostics } from "@/render/tableDiagnostics";
import { star } from "./nethelpers";

it("keeps wire conflicts in exports and leaves out interactive pin details", () => {
  const doc = star({
    A: [{ cav: "1", color: "red" }],
    B: [{ cav: "1", color: "red" }],
    C: [{ cav: "1", color: "red" }],
  });
  const editor = tableDiagnostics(doc);
  const paper = tableDiagnostics(doc, true);
  expect(editor.wireErrors.get("tA")).toEqual(new Set([0]));
  expect(paper.wireErrors).toEqual(editor.wireErrors);
  expect(editor.marksFor("tA").info?.(doc.tables[0]!, "1").ends).toEqual([]);
  expect(paper.marksFor("tA")).toEqual({});
});
