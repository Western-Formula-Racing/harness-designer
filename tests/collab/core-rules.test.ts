/** Every rule has a case that goes wrong without it, and the last look at the result catches it all the same. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Outcome } from "@/collab/livedoc";
import { rules } from "@/collab/rebase";
import { settle } from "@/core/settled";
import { between } from "@/collab/state";
import { addCable, deleteCable, renameCable } from "@/core/cables";
import { writeCell } from "@/core/celledit";
import { setConnectorType } from "@/core/connectorpins";
import { secondWireRow } from "@/core/doublecrimp";
import { mergeNodes, moveNode } from "@/core/graphedit";
import { assignNet, setNetColor } from "@/core/nets";
import { renameConnector } from "@/core/renameconnector";
import { connectEnds, deleteFromSheet, moveWireEnd } from "@/core/rewire";
import { deleteTableRow, importTableRows, insertTableRow, moveTableRow } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { connector, workshop } from "./core-drawings";
import type { Doing } from "./core-operations";
import { Project, quiet, Someone } from "./core-people";

const [CAVITY, FUNCTION, COLOUR, SIZE, CONTACT, LENGTH, TO, PIN] = [0, 1, 3, 4, 5, 7, 8, 9];

vi.mock("@/core/settled", async (original) => {
  const actual = await original<{ settle: typeof settle }>();
  return { settle: vi.fn(actual.settle) };
});

afterEach(() => void vi.restoreAllMocks());

type Rule = keyof typeof rules;

function without(...names: Rule[]): void {
  for (const name of names) {
    if (name === "audit") {
      vi.spyOn(rules, name).mockImplementation((m, merged) => ({
        changes: between(
          m.to.state,
          merged.state,
          m.mine.map(({ key }) => key),
        ),
        result: merged,
      }));
    } else vi.spyOn(rules, name).mockReturnValue([]);
  }
}

/** What a pin says in one column. */
function cellOf({ doc }: { doc: HarnessDoc }, pin: string, col: number): string {
  const [name, cavity] = pin.split(".");
  const table = doc.tables.find((x) => x.title === name);
  return table?.rows.find((row) => row[0] === cavity)?.[col] ?? "";
}

const said = (outcome: Outcome): string => (outcome.ok ? "ok" : outcome.refusal.what);

/** Two people at the same moment, and what happens to the second. */
function second(first: Doing, then: Doing): { project: Project; what: string } {
  const project = new Project(workshop());
  const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
  expect(said(ada.do(first))).toBe("ok");
  expect(said(bo.do(then))).toBe("ok");
  ada.sends();
  quiet(project);
  expect(project.edits[0]?.by.name).toBe("Ada");
  expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(project.doc));
  const [refusal] = bo.refusals;
  if (refusal) expect(refusal.by?.name).toBe("Ada");
  return { project, what: refusal?.what ?? "ok" };
}

const cases: {
  rule: Rule;
  name: string;
  first: Doing;
  then: Doing;
  what: string;
  wrong: (p: Project) => void;
}[] = [
  {
    rule: "sameKey",
    name: "both write in one cell",
    first: (d) => void writeCell(d, "tC1", 2, FUNCTION, "fan"),
    then: (d) => void writeCell(d, "tC1", 2, FUNCTION, "pump"),
    what: "changed",
    wrong: (p) => expect(cellOf(p, "C1.3", FUNCTION)).toBe("pump"),
  },
  {
    rule: "gone",
    name: "a table is deleted that somebody has just written in",
    first: (d) => void writeCell(d, "tC3", 1, FUNCTION, "fan"),
    then: (d) => void deleteFromSheet(d, "table", "tC3"),
    what: "gone",
    wrong: (p) => expect(cellOf(p, "C3.2", FUNCTION)).toBe(""),
  },
  {
    rule: "neighbourhood",
    name: "a wire gets its size while its other end is moved",
    first: (d) => void moveWireEnd(d, ["C1.1", "C2.1"], 1, "C2.4"),
    then: (d) => void writeCell(d, "tC1", 0, SIZE, "2.5"),
    what: "changed",
    wrong: (p) => {
      // the size is on the pin the wire has left, and at one end of the wire only
      expect(cellOf(p, "C2.1", SIZE)).toBe("2.5 mm²");
      expect(cellOf(p, "C2.4", SIZE)).toBe("");
    },
  },
  {
    rule: "structure",
    name: "a connector gets a name that somebody has just written as text",
    first: (d) => void writeCell(d, "tC1", 2, TO, "C9"),
    then: (d) => void renameConnector(d, "nC3", "C9"),
    what: "changed",
    // the text did not mean that connector, which was called C3
    wrong: (p) => expect([cellOf(p, "C1.3", TO), p.doc.nodes[2]?.name]).toEqual(["C9", "C9"]),
  },
];

describe.each(cases)("$rule: $name", ({ rule, first, then, what, wrong }) => {
  it("is refused", () => {
    expect(second(first, then).what).toBe(what);
  });
  it("is still found in the result when nothing else asks", () => {
    without(rule);
    expect(second(first, then).what).toBe("clash");
  });
  it("goes wrong without the rule and the last look", () => {
    without(rule, "audit");
    const { project, what } = second(first, then);
    expect(what).toBe("ok");
    wrong(project);
  });
});

describe("the last look at the result", () => {
  const adds =
    (id: string): Doing =>
    (d) => {
      const made = connector("C7", 3);
      d.nodes.push({ ...made.node, id: `n${id}`, kind: "connector", style: "plug", refs: "" });
      d.tables.push({ ...made.table, id: `t${id}`, node: `n${id}`, kind: "table" });
    };

  it("refuses two connectors of one name, which no rule is about", () => {
    const { project, what } = second(adds("a"), adds("b"));
    expect(what).toBe("clash");
    expect(project.doc.nodes.filter((node) => node.name === "C7")).toHaveLength(1);
  });
  const only = (first: Doing, then: Doing): string => {
    without("sameKey", "gone", "neighbourhood", "structure");
    return second(first, then).what;
  };
  it("refuses what would be worked out differently by now", () => {
    // the pin was given the colour the net had a moment ago
    const put: Doing = (d) => void assignNet(d, "tC3", 0, "GND");
    expect(only((d) => setNetColor(d, "GND", "VT"), put)).toBe("clash");
  });
  it("refuses to write over what somebody else has just done, on a pin or not", () => {
    expect(
      only(
        (d) => setNetColor(d, "SIG", "VT"),
        (d) => setNetColor(d, "SIG", "OG"),
      ),
    ).toBe("clash");
  });
  it("refuses to write on something that is gone", () => {
    const drag: Doing = (d) => moveNode(d, "nC3", { x: 5, y: 5 });
    expect(only((d) => void deleteFromSheet(d, "node", "nC3"), drag)).toBe("clash");
  });
  it("refuses a drawing that does not come to rest", () => {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do((d) => void writeCell(d, "tC1", 2, FUNCTION, "fan"));
    bo.do((d) => void writeCell(d, "tC1", 3, FUNCTION, "pump"));
    ada.sends();
    vi.mocked(settle).mockReturnValueOnce(false);
    quiet(project);
    expect(bo.refusals.map(({ what }) => what)).toEqual(["clash"]);
  });

  it("is what does it", () => {
    without("audit");
    const { project, what } = second(adds("a"), adds("b"));
    expect(what).toBe("ok");
    expect(project.doc.nodes.filter((node) => node.name === "C7")).toHaveLength(2);
  });
});

describe("two edits that are each fine alone", () => {
  const twice =
    (to: string): Doing =>
    (d) =>
      void connectEnds(d, "C1.1", to, "start", secondWireRow(d, "tC1", 0)!);

  it("do not put two more wires in a pin that each knew of one", () => {
    expect(second(twice("C3.1"), twice("C4.2")).what).toBe("changed");
  });
  it("do not when one of the wires is written at its far end only", () => {
    const oneEnd: Doing = (d) => {
      Object.assign(d.tables.find((x) => x.id === "tC3")!.rows[0]!, { [TO]: "C2", [PIN]: "1" });
    };
    expect(second(oneEnd, (d) => void writeCell(d, "tC1", 0, CAVITY, "7")).what).toBe("changed");
  });
  it("do not wire a connector that has just become part of another one", () => {
    const merge: Doing = (d) => void mergeNodes(d, ["nC2"], "nC3");
    expect(second(merge, (d) => void connectEnds(d, "C6.2", "C3.4")).what).not.toBe("ok");
  });
  it("do not say of one pin what was meant for another", () => {
    const number: Doing = (d) => void writeCell(d, "tC3", 1, CAVITY, "9");
    expect(second(number, (d) => void writeCell(d, "tC3", 1, FUNCTION, "fan")).what).toBe("changed");
  });
  it("do not bring a deleted row back with a file", () => {
    const file: Doing = (d) => {
      const table = d.tables.find((x) => x.id === "tC3")!;
      importTableRows(d, "tC3", [[...table.head!], ...table.rows.map((row) => [...row])]);
    };
    expect(second((d) => deleteTableRow(d, "tC3", 3), file).what).toBe("gone");
  });
  it("do not bring a deleted cable back under another name", () => {
    const spare: Doing = (d) => void addCable(d, "W9", "multi");
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do(spare);
    quiet(project);
    ada.do((d) => deleteCable(d, "W9"));
    bo.do((d) => void renameCable(d, "W9", "W8"));
    ada.sends();
    quiet(project);
    expect(bo.refusals.map(({ what }) => what)).toEqual(["gone"]);
    expect(project.doc.cables!.map(({ name }) => name)).toEqual(["W1"]);
  });
  it("do not add a pin to a connector that has just got a type with its own", () => {
    const type: Doing = (d) => void setConnectorType(d, "tC3", "microfit-6");
    const row: Doing = (d) => insertTableRow(d, "tC3", 2);
    expect(second(type, row).what).not.toBe("ok");
    expect(second(row, type).what).not.toBe("ok");
  });
  it("do not wire to all of a connector that has just become another type", () => {
    const type: Doing = (d) => void setConnectorType(d, "tC3", "microfit-6");
    const whole: Doing = (d) => void writeCell(d, "tC6", 2, TO, "C3");
    expect(second(type, whole).what).toBe("changed");
    expect(second(type, (d) => void writeCell(d, "tC6", 2, TO, "C4")).what).toBe("ok");
  });
  it("do not give a pin a contact that is called something else by now", () => {
    const rename: Doing = (d) => void (d.tables.find((x) => x.id === "tT")!.rows[1]![0] = "T-new");
    const contact: Doing = (d) => void (d.tables.find((x) => x.id === "tC3")!.rows[3]![CONTACT] = "T-soc");
    expect(second(rename, contact).what).toBe("changed");
  });
  it("do not write in a table that is another connector's by now", () => {
    const link: Doing = (d) => void (d.tables.find((x) => x.id === "tC3")!.node = "nC6");
    expect(second(link, (d) => void writeCell(d, "tC3", 3, FUNCTION, "fan")).what).toBe("changed");
  });
});

describe("an undo that waits together with its edit", () => {
  const red: Doing = (d) => void writeCell(d, "tC3", 3, COLOUR, "red");
  function both(mine: Doing): Someone & { project: Project } {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do(red);
    bo.do(mine);
    expect(said(bo.live.undo())).toBe("ok");
    ada.sends();
    quiet(project);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(project.doc));
    return Object.assign(bo, { project });
  }

  it("leaves what somebody else did as well", () => {
    const bo = both(red);
    expect(cellOf(bo.project, "C3.4", COLOUR)).toBe("red");
    expect([bo.refusals, bo.project.edits.length]).toEqual([[], 1]);
  });
  it("takes back the rest of it", () => {
    const bo = both((d) => {
      red(d);
      writeCell(d, "tC3", 4, FUNCTION, "fan");
    });
    expect(cellOf(bo.project, "C3.4", COLOUR)).toBe("red");
    expect(cellOf(bo.project, "C3.5", FUNCTION)).toBe("");
    expect(bo.refusals).toEqual([]);
  });
});

describe("an edit that waits while somebody does something and takes it back", () => {
  const clear: Doing = (d) => {
    writeCell(d, "tC3", 3, COLOUR, "");
    writeCell(d, "tC3", 3, FUNCTION, "free");
  };
  const paint: Doing = (d) => void writeCell(d, "tC3", 3, COLOUR, "red");
  const blank: Doing = (d) => void writeCell(d, "tC3", 3, COLOUR, "");

  /** Ada makes a pin red, both know it, she clears that and brings it back. Every edit of hers arrives by itself. */
  function meanwhile(mine: (bo: Someone) => void): Project {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do(paint);
    quiet(project);
    ada.do(blank);
    ada.sends();
    mine(bo);
    while (bo.hears());
    ada.hears();
    expect(said(ada.live.undo())).toBe("ok");
    ada.sends();
    quiet(project);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(project.doc));
    expect(bo.refusals).toEqual([]);
    return project;
  }

  it("does all that its author saw it do", () => {
    const project = meanwhile((bo) => void bo.do(clear));
    expect([COLOUR, FUNCTION].map((col) => cellOf(project, "C3.4", col))).toEqual(["", "free"]);
  });
  it("leaves nothing when it was taken back itself", () => {
    const project = meanwhile((bo) => {
      bo.do(clear);
      while (bo.hears());
      expect(said(bo.live.undo())).toBe("ok");
    });
    expect([COLOUR, FUNCTION].map((col) => cellOf(project, "C3.4", col))).toEqual(["red", ""]);
  });
  it("does not keep where a scale put things that is off again", () => {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    const at = project.doc.nodes.map(({ id, x, y }) => [id, x, y]);
    ada.do((d) => void (d.scale = { on: true, mmPerSquare: 20 }));
    bo.do((d) => void (d.segments.find(({ id }) => id === "b1")!.len = "480 mm"));
    ada.sends();
    while (bo.hears());
    ada.hears();
    ada.live.undo();
    ada.sends();
    quiet(project);
    expect(project.doc.segments.find(({ id }) => id === "b1")!.len).toBe("480 mm");
    expect(project.doc.nodes.map(({ id, x, y }) => [id, x, y])).toEqual(at);
  });
});

it("leaves what is gone as it was, for a dialog that is still open on it", () => {
  const project = new Project(workshop());
  const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
  const [cable, node, row] = [bo.doc.cables![0]!, bo.doc.nodes[2]!, bo.doc.tables[2]!.rows[5]!];
  ada.do((d) => {
    renameCable(d, "W1", "W2");
    deleteFromSheet(d, "node", "nC3");
    deleteFromSheet(d, "table", "tC3");
  });
  quiet(project);
  expect(bo.doc.cables!.map(({ name }) => name)).toEqual(["W2"]);
  expect([cable.name, node.name, row[FUNCTION]]).toEqual(["W1", "C3", "spare"]);
});

describe("a menu that was opened before somebody else's edit", () => {
  /** Bo opens a menu, Ada's edit arrives, and Bo chooses. */
  function chosen(first: Doing, then: Doing, anchored = false): { project: Project; what: string } {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    const since = bo.live.seq;
    ada.do(first);
    quiet(project);
    const before = JSON.stringify(bo.doc);
    const outcome = bo.do(then, { since, anchored });
    if (!outcome.ok) expect(JSON.stringify(bo.doc)).toBe(before);
    quiet(project);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(project.doc));
    return { project, what: said(outcome) };
  }

  const above: Doing = (d) => insertTableRow(d, "tC3", 0);
  const note: Doing = (d) => void writeCell(d, "tC3", 3, FUNCTION, "fan");

  it("is not trusted when the rows have moved", () => {
    expect(chosen(above, note).what).toBe("moved");
    expect(chosen((d) => moveTableRow(d, "tC3", 3, 1), note).what).toBe("moved");
  });
  it("would write on another pin", () => {
    without("positions");
    const { project, what } = chosen(above, note);
    expect(what).toBe("ok");
    expect(cellOf(project, "C3.4", FUNCTION)).toBe("");
  });
  it("is fine when it holds the row and not its number", () => {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    const since = bo.live.seq;
    const row = bo.doc.tables.find((x) => x.id === "tC3")!.rows[3]!;
    ada.do(above);
    quiet(project);
    const table = bo.doc.tables.find((x) => x.id === "tC3")!;
    const outcome = bo.do((d) => void writeCell(d, "tC3", table.rows.indexOf(row), FUNCTION, "fan"), {
      since,
      anchored: true,
    });
    expect(said(outcome)).toBe("ok");
    quiet(project);
    expect(cellOf(project, "C3.4", FUNCTION)).toBe("fan");
  });

  const swap: Doing = (d) => {
    renameConnector(d, "nC2", "C7");
    renameConnector(d, "nC3", "C2");
  };
  const wire: Doing = (d) => void connectEnds(d, "C6.2", "C2.4");
  it("is not trusted when a name it goes by is another one's now", () => {
    expect(chosen(swap, wire).what).toBe("moved");
  });
  it("would wire the pin of another connector", () => {
    without("positions", "gone", "sameKey", "neighbourhood", "structure");
    const { project, what } = chosen(swap, wire);
    expect(what).toBe("ok");
    expect(project.doc.tables.find((x) => x.id === "tC3")?.rows[3]?.[TO]).toBe("C6");
  });

  it("does not wire a table that has been given to a connector and goes by its name now", () => {
    const loose: Doing = (d) => {
      delete d.tables.find((x) => x.id === "tC3")!.node;
      d.tables.find((x) => x.id === "tC3")!.title = "Loose";
    };
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do(loose);
    quiet(project);
    const since = bo.live.seq;
    ada.do((d) => void (d.tables.find((x) => x.id === "tC3")!.node = "nC3"));
    quiet(project);
    const before = JSON.stringify(bo.doc);
    expect(said(bo.do((d) => void connectEnds(d, "C6.2", "Loose.4"), { since }))).toBe("moved");
    expect(JSON.stringify(bo.doc)).toBe(before);
  });

  it("is asked whether what it is about has changed, too", () => {
    const colour: Doing = (d) => void writeCell(d, "tC1", 0, SIZE, "2.5");
    expect(chosen((d) => void moveWireEnd(d, ["C1.1", "C2.1"], 1, "C2.4"), colour).what).toBe("changed");
    expect(chosen((d) => void deleteFromSheet(d, "node", "nC6"), colour).what).toBe("ok");
  });
  it("sees the wiring as it was when it was opened", () => {
    // the far pin is deleted, and nothing is left in today's drawing that says there was one
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    const since = bo.live.seq;
    writeCell(bo.doc, "tC4", 0, LENGTH, "300");
    ada.do((d) => {
      const table = d.tables.find((x) => x.id === "tC5")!;
      table.rows = table.rows.slice(1).map((row) => [...row]);
    });
    quiet(project);
    expect(cellOf(bo, "C4.1", LENGTH)).toBe("300");
    expect(said(bo.do(() => undefined, { since }))).toBe("changed");
    expect(cellOf(bo, "C4.1", LENGTH)).toBe("");
  });
  it("counts an own edit that was dropped meanwhile", () => {
    const project = new Project(workshop());
    const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
    ada.do((d) => insertTableRow(d, "tC1", 0));
    bo.do((d) => {
      insertTableRow(d, "tC3", 0);
      writeCell(d, "tC1", 2, FUNCTION, "fan");
      deleteFromSheet(d, "table", "tC1");
    });
    const since = bo.live.seq;
    ada.sends();
    bo.hears();
    expect(bo.refusals).toHaveLength(1);
    // the fourth row was the third pin when the menu was opened, and is the fourth again
    const outcome = bo.do((d) => void writeCell(d, "tC3", 3, FUNCTION, "pump"), { since });
    expect(said(outcome)).toBe("moved");
  });
  it("is told that it is too old when nobody remembers any more", () => {
    const project = new Project(workshop());
    const bo = new Someone(project, "Bo");
    for (const since of [-1, 1]) expect(said(bo.do(note, { since }))).toBe("moved");
  });
});
