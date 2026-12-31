/** Two people where the drawing says something in more than one place, or says it in an unusual way. */
import { describe, expect, it } from "vitest";
import { setGround } from "@/core/cables";
import { addEntry, catalogOf } from "@/core/catalog";
import { writeCell, writeHeading } from "@/core/celledit";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { catalogTable } from "@/core/factories";
import { connectNodes, moveNode, splitSegment } from "@/core/graphedit";
import { movePin } from "@/core/movepin";
import { normalizeDoc } from "@/core/normalize";
import { connectEnds, disconnectWire } from "@/core/rewire";
import { Store } from "@/core/store";
import { importTableRows } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { buildWireList } from "@/core/wirelist";
import { t } from "@/i18n";
import { workshop } from "./core-drawings";
import { Project, quiet, Someone } from "./core-people";

const [FUNCTION, SIZE, TO, PIN] = [1, 4, 8, 9];

function two(doc = workshop()): { project: Project; ada: Someone; bo: Someone } {
  const project = new Project(doc);
  return { project, ada: new Someone(project, "Ada"), bo: new Someone(project, "Bo") };
}

/** What the app has around it: menus and fields that remember when they were opened. */
function storeOf({ live }: Someone): Store {
  const store = new Store();
  store.share(
    {
      get seq() {
        return live.moment;
      },
      paused: false,
      canUndo: false,
      canRedo: false,
      undo: () => false,
      redo: () => false,
      revert: () => live.revert(),
      commit(reason, { since, ...how }) {
        const outcome = live.commit(reason, { since: since ?? live.moment, ...how });
        if (!outcome.ok) return "refused";
        return outcome.changed ? "made" : "nothing";
      },
    },
    live.doc,
  );
  return store;
}

const rowsOf = (doc: HarnessDoc, id: string): string[][] => doc.tables.find((x) => x.id === id)!.rows;
const what = ({ refusals }: Someone): string[] => refusals.map((refusal) => refusal.what);

describe("the ground of a shield", () => {
  function shielded(): HarnessDoc {
    const doc = workshop();
    Object.assign(doc.cables![0]!, { shielded: true, grounds: [{ end: "C4", to: "" }] });
    expect(connectEnds(doc, "C4.2", "S1").ok).toBe(true);
    return doc;
  }
  const ground = (d: HarnessDoc): void => setGround(d, "W1", "C4", "C4.2");
  const move = (d: HarnessDoc): void => void movePin(d, "tC4", "2", "3");

  it("does not stay on a pin whose wire is moved away at that moment", () => {
    const { project, ada, bo } = two(shielded());
    ada.do(ground);
    bo.do(move);
    quiet(project);
    expect([what(ada), what(bo)]).toEqual([[], ["changed"]]);
  });
  it("is not put where the wire has just been", () => {
    const { project, ada, bo } = two(shielded());
    ada.do(ground);
    bo.do(move);
    bo.sends();
    quiet(project);
    expect([what(ada), what(bo)]).toEqual([["changed"], []]);
    expect(project.doc.cables![0]!.grounds).toEqual([{ end: "C4", to: "" }]);
  });
  it("is nobody's business on another pin", () => {
    const { project, ada, bo } = two(shielded());
    ada.do(ground);
    bo.do((d) => void movePin(d, "tC4", "4", "5"));
    bo.do((d) => void writeCell(d, "tC6", 3, FUNCTION, "fan"));
    quiet(project);
    expect([what(ada), what(bo)]).toEqual([[], []]);
  });
});

it("knows a column by the most that can be read in its heading", () => {
  const doc = workshop();
  const table = doc.tables.find((x) => x.id === "tC3")!;
  table.head![FUNCTION] = "Notes";
  // both what the pin is for and where its wire goes
  table.head![PIN] = "Signal PIN";
  table.rows[0]![PIN] = "3";
  const { project, ada, bo } = two(doc);
  const store = storeOf(bo);
  const release = store.hold();
  ada.do((d) => void writeCell(d, "tC3", 0, PIN, "4"));
  quiet(project);
  // Bo saw C2.3 when the field was opened
  store.edit((d) => void writeCell(d, "tC3", 0, TO, "C2"), "cell", { anchored: true });
  release();
  quiet(project);
  expect(store.refused).toBe(true);
  expect(rowsOf(project.doc, "tC2").map((row) => row[TO])).not.toContain("C3");
});

it("does not read a size in another unit because of a heading somewhere else", () => {
  const doc = workshop();
  delete doc.wireUnit;
  const { project, ada, bo } = two(doc);
  const store = storeOf(bo);
  const release = store.hold();
  ada.do((d) => void writeHeading(d, "tC1", SIZE, "AWG"));
  quiet(project);
  store.edit((d) => void writeCell(d, "tC4", 0, SIZE, "16"), "cell", { anchored: true });
  release();
  quiet(project);
  expect(store.refused).toBe(true);
  expect(buildWireList(project.doc).find(({ from }) => from === "C4.1")!.section).toBe("");
});

describe("the length of a branch", () => {
  const split = (d: HarnessDoc): void =>
    void splitSegment(
      d,
      d.segments.find(({ id }) => id === "s0")!,
      0.5,
    );
  const measure = (d: HarnessDoc): void => void (d.segments.find(({ id }) => id === "s0")!.len = "700 mm");
  function unmeasured(): HarnessDoc {
    const doc = workshop();
    doc.segments.find(({ id }) => id === "s0")!.len = "";
    return doc;
  }

  it("is not given to the half that is left of it", () => {
    for (const [first, second] of [
      [split, measure],
      [measure, split],
    ] as const) {
      const { project, ada, bo } = two(unmeasured());
      ada.do(first);
      bo.do(second);
      quiet(project);
      expect([what(ada), what(bo)]).toEqual([[], ["changed"]]);
    }
  });
  it("is fine when another branch is split", () => {
    const { project, ada, bo } = two(unmeasured());
    ada.do(
      (d) =>
        void splitSegment(
          d,
          d.segments.find(({ id }) => id === "s1")!,
          0.5,
        ),
    );
    bo.do(measure);
    quiet(project);
    expect(project.doc.segments.find(({ id }) => id === "s0")!.len).toBe("700 mm");
  });
});

describe("what a file can have only one of", () => {
  it("is not made twice, or the second would be gone when it is opened again", () => {
    const { project, ada, bo } = two();
    for (const who of [ada, bo]) {
      who.do((d) => {
        const table = catalogTable(t, "housings", 0, 0);
        d.tables.push(table);
        addEntry(table, { name: who.person.name });
      });
    }
    quiet(project);
    expect(what(bo)).toEqual(["clash"]);
    expect(catalogOf(normalizeDoc(project.doc), "housings")!.rows.map((row) => row[0])).toContain("Ada");
  });
  it("is one branch between two points", () => {
    const { project, ada, bo } = two();
    for (const who of [ada, bo]) who.do((d) => void connectNodes(d, "nC1", "nC3"));
    quiet(project);
    expect(what(bo)).toEqual(["changed"]);
    expect(normalizeDoc(project.doc).segments).toHaveLength(project.doc.segments.length);
  });
});

it("does not take a table with more columns than the others would get", () => {
  const { project, ada, bo } = two();
  const before = JSON.stringify(ada.doc);
  const wide = (last: string): string[] => [...new Array<string>(2000).fill(""), last];
  const outcome = ada.do((d) => void importTableRows(d, "tN", [wide("Last"), wide("keep")]));
  expect(outcome.ok ? "taken" : outcome.refusal.what).toBe("server");
  expect(JSON.stringify(ada.doc)).toBe(before);
  ada.do((d) => void importTableRows(d, "tN", [wide("Last").slice(1), wide("keep").slice(1)]));
  quiet(project);
  expect(bo.doc.tables.at(-1)!.rows[0]!.at(-1)).toBe("keep");
  expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
});

it("does not take back a move that somebody has moved on from while the undo was on its way", () => {
  const { project, ada, bo } = two();
  bo.do((d) => moveNode(d, "nC1", { x: 100, y: 0 }));
  quiet(project);
  ada.do((d) => moveNode(d, "nC1", { x: 200, y: 0 }));
  bo.live.undo();
  quiet(project);
  expect(project.doc.nodes[0]!.x).toBe(200);
  expect(what(bo)).toEqual(["changed"]);
});

it("does not send an edit again that may have been in and taken out since", () => {
  const { project, ada, bo } = two();
  ada.do((d) => void connectEnds(d, "C3.1", "C6.2"));
  ada.drops(true);
  bo.do((d) => void writeCell(d, "tC5", 3, FUNCTION, "fan"));
  quiet(project);
  bo.do((d) => void disconnectWire(d, ["C3.1", "C6.2"]));
  quiet(project);
  ada.returns("unknown");
  quiet(project);
  expect(rowsOf(project.doc, "tC3")[0]![TO]).toBe("");
  expect(what(ada)).toEqual(["changed"]);
  expect(ada.live.waiting).toBe(0);
});

it("does not take half a drag along with something else that is done meanwhile", () => {
  const { project, bo } = two();
  const store = storeOf(bo);
  const clip = copySelection(store.doc, [{ type: "table", id: "tN" }]);
  store.beginLive();
  store.live((d) => void (d.tables[0]!.x = 160), "move");
  store.edit((d) => void pasteClipping(d, clip, { x: 0, y: 2000 }, true), "paste");
  store.live((d) => void (d.tables[0]!.x = 180), "move");
  store.cancelLive();
  quiet(project);
  expect([project.doc.tables[0]!.x, project.doc.tables.length]).toEqual([0, workshop().tables.length + 1]);
});
