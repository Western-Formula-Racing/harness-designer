import { describe, expect, it } from "vitest";
import type { Outcome } from "@/collab/livedoc";
import { insertTableRow } from "@/core/tableops";
import { writeCell } from "@/core/celledit";
import { moveNode } from "@/core/graphedit";
import { assignNet } from "@/core/nets";
import { connectEnds, deleteFromSheet, moveWireEnd } from "@/core/rewire";
import { sampleDoc } from "@/core/sample";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { workshop } from "./core-drawings";
import type { Doing } from "./core-operations";
import { Project, quiet, Someone } from "./core-people";

const [FUNCTION, COLOUR, TO] = [1, 3, 8];
const text = JSON.stringify;

const word =
  (pin: string, what: string): Doing =>
  (d) => {
    const [name, cavity] = pin.split(".");
    const table = d.tables.find((x) => x.title === name)!;
    void writeCell(
      d,
      table.id,
      table.rows.findIndex((row) => row[0] === cavity),
      FUNCTION,
      what,
    );
  };
const wire =
  (from: string, to: string): Doing =>
  (d) =>
    void connectEnds(d, from, to);
const cell = (doc: HarnessDoc, pin: string, col = FUNCTION): string => {
  const [name, cavity] = pin.split(".");
  return doc.tables.find((x) => x.title === name)?.rows.find((row) => row[0] === cavity)?.[col] ?? "";
};
const said = (outcome: Outcome): string =>
  outcome.ok ? (outcome.changed ? "done" : "nothing") : outcome.refusal.what;

function two(doc = workshop()): [Project, Someone, Someone] {
  const project = new Project(doc);
  return [project, new Someone(project, "Ada"), new Someone(project, "Bo")];
}

/** Everything has arrived, and everybody sees the same. */
function settled(project: Project): void {
  quiet(project);
  for (const person of project.people) {
    if (!person.online) continue;
    expect(person.live.waiting).toBe(0);
    expect(text(person.doc)).toBe(text(project.doc));
  }
}

describe("two people", () => {
  it("see each other's edits", () => {
    const [project, ada, bo] = two(sampleDoc(t));
    ada.do((d) => void (d.nodes[0]!.x += 5));
    bo.do((d) => void (d.meta.title = "ours"));
    settled(project);
    expect(project.seq).toBe(2);
  });

  it("send one edit at a time, the next when it is answered", () => {
    const [project, ada, bo] = two();
    for (const what of ["a", "b", "c"]) ada.do(word("C3.1", what));
    expect([ada.out.length, ada.live.waiting]).toEqual([1, 3]);
    ada.sends();
    expect([ada.out.length, project.seq]).toEqual([0, 1]);
    ada.hears();
    expect([ada.out.length, ada.live.waiting]).toEqual([1, 2]);
    settled(project);
    expect(cell(bo.doc, "C3.1")).toBe("c");
  });

  it("say nothing when nothing has changed", () => {
    const [, ada] = two();
    expect(ada.do(() => undefined)).toEqual({ ok: true, changed: false });
    expect(ada.do((d) => void writeCell(d, "tC1", 0, FUNCTION, ""))).toEqual({ ok: true, changed: false });
    expect(ada.out).toEqual([]);
  });

  it("are told of a gap in the list", () => {
    const [project, ada, bo] = two();
    ada.do(word("C3.1", "a"));
    ada.do(word("C3.1", "b"));
    quiet(project);
    const late = new Someone(new Project(workshop()), "Cy");
    expect(() => late.live.receive(project.edits[1]!)).toThrow(/edit 2 arrived/);
    expect(() => bo.live.receive(project.edits[1]!)).toThrow(/edit 2 arrived/);
  });
});

describe("an edit that is refused while others wait behind it", () => {
  it("takes along what was built on it, and nothing else", () => {
    const [project, ada, bo] = two();
    ada.do(wire("C1.3", "C3.1"));
    bo.do(wire("C1.3", "C6.2"), { label: "wire" });
    bo.do((d) => void writeCell(d, "tC1", 2, COLOUR, "GN"), { label: "colour" });
    bo.do(word("C5.4", "pump"));
    ada.sends();
    bo.hears();
    expect(bo.refusals.map(({ label, what, by }) => [label, what, by?.name])).toEqual([
      ["wire", "changed", "Ada"],
      ["colour", "changed", "Ada"],
    ]);
    expect(bo.refusals[0]!.places).toContain("C1.3");
    // the far pin of the wire that did not get in is free
    expect([cell(bo.doc, "C1.3", TO), cell(bo.doc, "C6.2", TO), cell(bo.doc, "C5.4")]).toEqual([
      "C3",
      "",
      "pump",
    ]);
    settled(project);
    expect(project.edits.map(({ by }) => by.name)).toEqual(["Ada", "Bo"]);
  });

  it("goes quietly when somebody else has just done the same, and leaves the same file", () => {
    const [project, ada, bo] = two();
    const puts =
      (name: string): Doing =>
      (d) =>
        void ((d.schematic ??= {})[name] = { x: 1, y: 2 });
    ada.do(puts("C5"));
    bo.do(puts("C6"));
    bo.do(puts("C5"));
    ada.sends();
    bo.hears();
    expect([bo.live.waiting, bo.refusals.length]).toEqual([1, 0]);
    expect(Object.keys(bo.doc.schematic!)).toEqual(["C5", "C6"]);
    settled(project);
  });

  it("sends the next one when the server will not have the first", () => {
    const [project, ada, bo] = two();
    ada.do(word("C3.1", "bad"));
    ada.do(word("C3.2", "good"));
    ada.do(word("C3.1", "worse"));
    const { id } = ada.out.shift()!;
    ada.live.serverRefused("another one");
    expect(ada.refusals).toEqual([]);
    ada.live.serverRefused(id);
    expect(ada.refusals.map(({ what, by }) => [what, by])).toEqual([
      ["server", null],
      ["changed", null],
    ]);
    expect(ada.refusals[0]!.places).toEqual(["C3.1"]);
    settled(project);
    expect([cell(bo.doc, "C3.1"), cell(bo.doc, "C3.2")]).toEqual(["", "good"]);
  });

  it("blames nobody who only happened to be there", () => {
    const [, ada, bo] = two();
    ada.do(word("C3.1", "bad"));
    ada.do(word("C3.1", "worse"));
    bo.do(word("C6.6", "fan"));
    bo.sends();
    ada.hears();
    // it goes again on the newer drawing, and that one is refused
    ada.sends();
    ada.hears();
    ada.live.serverRefused(ada.out.shift()!.id);
    expect(ada.refusals.map(({ what, by }) => [what, by])).toEqual([
      ["server", null],
      ["changed", null],
    ]);
  });

  it("leaves a menu that was open at that moment with an old drawing", () => {
    const [, ada] = two();
    ada.do((d) => insertTableRow(d, "tC3", 0));
    const since = ada.live.seq;
    ada.live.serverRefused(ada.out.shift()!.id);
    expect(said(ada.do((d) => void writeCell(d, "tC3", 3, FUNCTION, "fan"), { since }))).toBe("moved");
  });

  it("is over once the drawing has been seen without it", () => {
    const [project, ada] = two();
    ada.do(word("C3.1", "bad"));
    ada.live.serverRefused(ada.out.shift()!.id);
    // twice, at the same number: nobody else is there to move it on
    for (const what of ["fan", "pump"]) {
      expect(said(ada.do(word("C3.1", what), { since: ada.live.moment }))).toBe("done");
      ada.live.serverRefused(ada.out.shift()!.id);
    }
    expect(said(ada.do(word("C3.1", "lamp"), { since: ada.live.moment }))).toBe("done");
    settled(project);
    expect(cell(project.doc, "C3.1")).toBe("lamp");
  });
});

describe("a drag", () => {
  it("stays on the screen while others work, and is one edit", () => {
    const [project, ada, bo] = two();
    const since = bo.live.seq;
    const node = bo.doc.nodes[2]!;
    const row = bo.doc.tables[0]!.rows[3]!;
    moveNode(bo.doc, "nC3", { x: 777, y: 5 });
    ada.do(word("C1.4", "fan"));
    ada.do((d) => moveNode(d, "nC1", { x: 1, y: 2 }));
    quiet(project);
    expect([node.x, row[FUNCTION], bo.doc.nodes[0]!.x]).toEqual([777, "fan", 1]);
    expect([bo.doc.nodes[2], bo.doc.tables[0]!.rows[3]]).toEqual([node, row]);
    expect(bo.doc.nodes[2]).toBe(node);
    expect(bo.doc.tables[0]!.rows[3]).toBe(row);
    expect(said(bo.do(() => undefined, { since }))).toBe("done");
    settled(project);
    expect(project.edits.at(-1)!.changes.map(({ key }) => key)).toEqual(["node/nC3/x", "node/nC3/y"]);
  });

  it("leaves what others did when it is dropped", () => {
    const [project, ada, bo] = two();
    moveNode(bo.doc, "nC3", { x: 777, y: 5 });
    ada.do(word("C1.4", "fan"));
    quiet(project);
    bo.live.revert();
    expect(text(bo.doc)).toBe(text(project.doc));
    expect(bo.drawn.at(-1)).toBe("put-back");
    const drawn = bo.drawn.length;
    bo.live.revert();
    expect(bo.drawn).toHaveLength(drawn);
  });

  it("of something that is deleted meanwhile is refused", () => {
    const [project, ada, bo] = two();
    const since = bo.live.seq;
    moveNode(bo.doc, "nC3", { x: 777, y: 5 });
    ada.do((d) => void deleteFromSheet(d, "node", "nC3"));
    quiet(project);
    expect(bo.gone).toContain("nC3");
    expect(said(bo.do(() => undefined, { since }))).toBe("gone");
    settled(project);
  });
});

describe("an edit that finds nothing to change", () => {
  it("is refused when what it may have been about was deleted or renamed since the menu was opened", () => {
    for (const [theirs, what] of [
      [(d: HarnessDoc) => void deleteFromSheet(d, "node", "nC3"), "gone"],
      [(d: HarnessDoc) => void d.tables.find((x) => x.id === "tC3")!.rows.pop(), "gone"],
      [(d: HarnessDoc) => void (d.nodes.find((n) => n.id === "nC3")!.name = "FAN"), "changed"],
    ] as const) {
      const [project, ada, bo] = two();
      const since = bo.live.seq;
      ada.do(theirs);
      quiet(project);
      expect(said(bo.do(() => undefined, { since }))).toBe(what);
      settled(project);
    }
  });

  it("says nothing when others did something else, or when it began after them", () => {
    const [project, ada, bo] = two();
    const since = bo.live.seq;
    ada.do(word("C1.3", "fan"));
    quiet(project);
    expect(said(bo.do(() => undefined, { since }))).toBe("nothing");
    ada.do((d) => void deleteFromSheet(d, "node", "nC3"));
    quiet(project);
    expect(said(bo.do(() => undefined, { since: bo.live.seq }))).toBe("nothing");
    settled(project);
  });
});

describe("taking back", () => {
  it("goes to the start and to the end again", () => {
    const [project, ada] = two();
    const states = [text(ada.doc)];
    const doings = [
      wire("C1.3", "C3.1"),
      word("C1.3", "fan"),
      (d: HarnessDoc) => void deleteFromSheet(d, "node", "nC2"),
      (d: HarnessDoc) => insertTableRow(d, "tC1", 1),
      (d: HarnessDoc) => void assignNet(d, "tC6", 0, "NEW"),
    ];
    for (const doing of doings) {
      ada.do(doing);
      states.push(text(ada.doc));
      if (states.length % 2) quiet(project);
    }
    expect(new Set(states).size).toBe(6);
    for (const state of states.slice(0, -1).reverse()) {
      expect(said(ada.live.undo())).toBe("done");
      expect(text(ada.doc)).toBe(state);
    }
    expect([ada.live.canUndo, ada.live.canRedo, said(ada.live.undo())]).toEqual([false, true, "nothing"]);
    quiet(project);
    for (const state of states.slice(1)) {
      expect(said(ada.live.redo())).toBe("done");
      expect(text(ada.doc)).toBe(state);
    }
    expect([ada.live.canRedo, said(ada.live.redo())]).toEqual([false, "nothing"]);
    settled(project);
  });

  it("reverses one's own edit and leaves those of others", () => {
    const [project, ada, bo] = two();
    ada.do(word("C1.3", "fan"));
    quiet(project);
    bo.do(word("C1.4", "pump"));
    bo.do(wire("C3.1", "C6.2"));
    quiet(project);
    expect(said(ada.live.undo())).toBe("done");
    settled(project);
    expect([cell(bo.doc, "C1.3"), cell(bo.doc, "C1.4"), cell(bo.doc, "C3.1", TO)]).toEqual([
      "",
      "pump",
      "C6",
    ]);
    expect(bo.live.canUndo).toBe(true);
  });

  it("is refused when somebody has built on it, and the one before goes next", () => {
    const [project, ada, bo] = two();
    ada.do(word("C5.4", "fan"));
    ada.do(wire("C1.3", "C3.1"));
    quiet(project);
    bo.do((d) => void writeCell(d, "tC3", 0, COLOUR, "GN"));
    quiet(project);
    const before = text(ada.doc);
    const outcome = ada.live.undo();
    expect(outcome).toMatchObject({ ok: false, refusal: { what: "changed", by: bo.person } });
    expect(text(ada.doc)).toBe(before);
    expect(said(ada.live.undo())).toBe("done");
    expect([cell(ada.doc, "C5.4"), cell(ada.doc, "C1.3", TO), ada.live.canUndo]).toEqual(["", "C3", false]);
    settled(project);
  });

  it("does not move back what somebody else has moved since", () => {
    const [project, ada, bo] = two();
    ada.do((d) => moveNode(d, "nC3", { x: 10, y: 10 }));
    quiet(project);
    bo.do((d) => moveNode(d, "nC3", { x: 90, y: 90 }));
    quiet(project);
    expect(said(ada.live.undo())).toBe("changed");
    expect(ada.doc.nodes[2]!.x).toBe(90);
  });

  it("does not leave a wire to a splice that goes", () => {
    const [project, ada, bo] = two();
    ada.do(
      (d) =>
        void d.nodes.push({
          id: "nS2",
          x: 0,
          y: 0,
          kind: "connector",
          name: "S2",
          style: "splice",
          refs: "",
        }),
    );
    quiet(project);
    bo.do(wire("C3.1", "S2"));
    quiet(project);
    expect(said(ada.live.undo())).toBe("gone");
    expect(cell(ada.doc, "C3.1", TO)).toBe("S2");
  });

  it("loses to an edit that arrives first", () => {
    const [project, ada, bo] = two();
    ada.do(wire("C1.3", "C3.1"));
    quiet(project);
    bo.do((d) => void moveWireEnd(d, ["C1.3", "C3.1"], 1, "C3.4"));
    expect(said(ada.live.undo())).toBe("done");
    bo.sends();
    quiet(project);
    expect(ada.refusals.map(({ label, what }) => [label, what])).toEqual([["undo", "changed"]]);
    settled(project);
    expect(cell(ada.doc, "C3.4", TO)).toBe("C1");
  });

  it("skips an edit that never got in", () => {
    const [project, ada, bo] = two();
    ada.do(word("C5.4", "one"));
    ada.do(word("C5.5", "two"));
    quiet(project);
    bo.do(word("C1.3", "bo"));
    ada.do(word("C1.3", "ada"));
    bo.sends();
    quiet(project);
    expect(ada.refusals).toHaveLength(1);
    expect([said(ada.live.undo()), said(ada.live.undo()), said(ada.live.undo())]).toEqual([
      "done",
      "done",
      "nothing",
    ]);
    settled(project);
    expect([cell(bo.doc, "C5.4"), cell(bo.doc, "C5.5"), cell(bo.doc, "C1.3")]).toEqual(["", "", "bo"]);
  });

  it("cannot be redone after another edit", () => {
    const [, ada] = two();
    ada.do(word("C5.4", "one"));
    ada.live.undo();
    ada.do(word("C5.5", "two"));
    expect(ada.live.canRedo).toBe(false);
  });
});

describe("a connection that drops", () => {
  const ways = ["edits", "state", "unknown"] as const;

  it.each(ways)("keeps what was made meanwhile, told by %s", (how) => {
    const [project, ada, bo] = two();
    ada.drops();
    ada.do(word("C5.4", "ada"));
    bo.do(word("C5.5", "bo"));
    quiet(project);
    expect(ada.out).toEqual([]);
    ada.returns(how);
    settled(project);
    expect([cell(bo.doc, "C5.4"), cell(ada.doc, "C5.5")]).toEqual(["ada", "bo"]);
    expect(said(ada.live.undo())).toBe("done");
    settled(project);
    expect(cell(bo.doc, "C5.4")).toBe("");
  });

  it.each(ways)("does not make an edit twice that had arrived, told by %s", (how) => {
    const [project, ada, bo] = two();
    ada.do((d) => insertTableRow(d, "tC3", 0));
    ada.do(word("C3.4", "ada"));
    ada.drops(true);
    bo.hears();
    bo.do((d) => insertTableRow(d, "tC3", 6));
    quiet(project);
    ada.returns(how);
    settled(project);
    expect([project.seq, ada.refusals.length]).toEqual([3, 0]);
    expect(bo.doc.tables[2]!.rows).toHaveLength(8);
    expect(cell(bo.doc, "C3.4")).toBe("ada");
  });

  it.each(ways)("drops an edit that no longer fits, told by %s", (how) => {
    const [project, ada, bo] = two();
    ada.do(wire("C1.3", "C3.1"));
    ada.drops(false);
    bo.do(wire("C1.3", "C6.2"));
    quiet(project);
    ada.returns(how);
    expect(ada.refusals.map(({ what, by }) => [what, by?.name])).toEqual([
      ["changed", how === "edits" ? "Bo" : undefined],
    ]);
    settled(project);
    expect([cell(ada.doc, "C1.3", TO), cell(ada.doc, "C3.1", TO)]).toEqual(["C6", ""]);
  });

  it("takes an earlier drawing that was put back, with its own numbers", () => {
    const [project, ada, bo] = two();
    ada.do(word("C5.4", "ada"));
    bo.do(word("C5.5", "bo"));
    quiet(project);
    const old = new Project(workshop());
    ada.live.disconnected();
    ada.live.rejoin({ seq: 0, state: [...old.state] });
    expect([ada.live.seq, ada.live.canUndo]).toEqual([0, false]);
    expect(text(ada.doc)).toBe(text(old.doc));
  });

  it("is told when the edits do not lead to where the drawing is", () => {
    const [, ada] = two();
    expect(() => ada.live.rejoin({ seq: 3, edits: [] })).toThrow(/at 0 after joining/);
  });
});
