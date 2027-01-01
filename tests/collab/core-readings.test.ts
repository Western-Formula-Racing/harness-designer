/**
 * Edits that are read from something besides the place they are written in: the
 * number of a note, the length of a branch, the module a net is taken from. Each
 * has its opposite, two edits that look much the same and are both fine.
 */
import { describe, expect, it } from "vitest";
import { setGround, setWireCable } from "@/core/cables";
import { cavityTables, destLabel } from "@/core/cavity";
import { addLineNodes, canTrunks, spliceLine, wireLines, type LineNode } from "@/core/cansplice";
import { writeCell } from "@/core/celledit";
import { copySelection, pasteClipping } from "@/core/clipboard";
import { isLineSplice } from "@/core/doc";
import { routedWireList } from "@/core/factories";
import { addInline, moveNode, renameNode, spliceNode, splitSegment } from "@/core/graphedit";
import { placeOn } from "@/core/lineplace";
import { fillFromModule, plugIn, setPin, unplug } from "@/core/modules";
import { movePin } from "@/core/movepin";
import { renameNet } from "@/core/nets";
import { connectEnds, deleteFromSheet, moveWireEnd } from "@/core/rewire";
import { addTableRow, importTableRows, insertTableColumn } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { parseCsv, wireListRows } from "@/core/wirelist";
import { t } from "@/i18n";
import { workshop } from "./core-drawings";
import { Project, quiet, Someone } from "./core-people";

type Doing = (doc: HarnessDoc) => unknown;

const [CAVITY, FUNCTION, NET, COLOUR, LENGTH, TO] = [0, 1, 2, 3, 7, 8];
const tableOf = (doc: HarnessDoc, id: string) => doc.tables.find((table) => table.id === id)!;

function two(doc = workshop()): { project: Project; ada: Someone; bo: Someone } {
  const project = new Project(doc);
  return { project, ada: new Someone(project, "Ada"), bo: new Someone(project, "Bo") };
}

/**
 * Whether the second of two edits goes in after the first: when they cross on
 * their way, and when the second was begun before the first arrived.
 */
function goesIn(first: Doing, second: Doing, start: () => HarnessDoc): boolean[] {
  return [false, true].map((held) => {
    const { project, ada, bo } = two(start());
    const since = bo.live.moment;
    ada.do((d) => void first(d));
    if (held) quiet(project);
    const outcome = bo.do((d) => void second(d), { since });
    quiet(project);
    expect(ada.refusals).toEqual([]);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
    return outcome.ok && !bo.refusals.length;
  });
}

const IN = [true, true];
const OUT = [false, false];
/** Not when it was made without knowing of the other, and then it is about what is there by now. */
const NOT_ACROSS = [false, true];

/** Two edits of which only one can go in, whichever comes first. */
function excludes(what: string, one: Doing, other: Doing, start = workshop): void {
  it(what, () => {
    expect(goesIn(one, other, start)).toEqual(OUT);
    expect(goesIn(other, one, start)).toEqual(OUT);
  });
}

/** Two edits that have nothing to do with each other. */
function allows(what: string, one: Doing, other: Doing, start = workshop): void {
  it(what, () => {
    expect(goesIn(one, other, start)).toEqual(IN);
    expect(goesIn(other, one, start)).toEqual(IN);
  });
}

describe("a CAN bus that only the functions tell H from L on", () => {
  const start = (): HarnessDoc => {
    const doc = workshop();
    expect(connectEnds(doc, "C4.2", "C5.2").ok).toBe(true);
    setWireCable(doc, ["C4.2", "C5.2"], "W1");
    writeCell(doc, "tC4", 0, FUNCTION, "CAN_H");
    writeCell(doc, "tC4", 1, FUNCTION, "CAN_L");
    return doc;
  };
  const splice: Doing = (d) => {
    const at = { segment: "s3", share: 0.5, lengths: ["50", "50"] as [string, string] };
    // as it was in the window, whatever the functions say by now
    expect(spliceLine(d, t, at, canTrunks(start(), "s3")[0]!, []).ok).toBe(true);
  };
  excludes(
    "is not spliced while H and L change places",
    splice,
    (d) => {
      for (const id of ["tC4", "tC5"]) {
        writeCell(d, id, 0, FUNCTION, "CAN_L");
        writeCell(d, id, 1, FUNCTION, "CAN_H");
      }
    },
    start,
  );
  allows(
    "is, while a function gets other words",
    splice,
    (d) => writeCell(d, "tC4", 2, FUNCTION, "fan"),
    start,
  );
});

describe("a splice put into a wire", () => {
  const to = (connector: string, pin: string): LineNode => ({ connector, pins: { "1": pin }, stub: "" });
  /** As it was in the window, whatever the wire is by now. */
  const splice =
    (nodes: LineNode[] = []): Doing =>
    (d) => {
      const seen = workshop();
      const line = wireLines(seen, "b0").find(({ wires }) => wires["1"]!.includes("C1.1"))!;
      const at = placeOn(seen, line, { segment: "b0", share: 0.5 }, null)!;
      expect(spliceLine(d, t, at, line, nodes).ok).toBe(true);
    };
  const spliced = (): HarnessDoc => {
    const doc = workshop();
    splice()(doc);
    return doc;
  };
  const spliceIn = (doc: HarnessDoc) => doc.nodes.find(isLineSplice);
  const join =
    (...nodes: LineNode[]): Doing =>
    (d) =>
      expect(addLineNodes(d, t, spliceIn(d)!.id, nodes).ok).toBe(true);
  const remove: Doing = (d) => deleteFromSheet(d, "node", spliceIn(d)!.id);
  /** Where the wires of a connector go, by its rows. */
  const goTo = (doc: HarnessDoc, name: string): string[] => {
    const { table, cols } = cavityTables(doc).find(({ owner }) => owner === name)!;
    return table.rows.map((row) => `${row[cols.cavity]} ${destLabel(row, cols)}`.trim());
  };
  const joined = (doc: HarnessDoc): string[] => goTo(doc, spliceIn(doc)!.name);

  excludes("does not take a length that is typed for it", splice(), (d) =>
    writeCell(d, "tC1", 0, LENGTH, "300"),
  );
  excludes("does not take a colour that is given to it", splice(), (d) =>
    writeCell(d, "tC2", 0, COLOUR, "GN"),
  );
  excludes("does not go to a pin that has another number by now", splice([to("C3", "2")]), (d) =>
    writeCell(d, "tC3", 1, CAVITY, "9"),
  );
  excludes("is not connected twice at once", join(to("C3", "2")), join(to("C6", "2")), spliced);
  allows("does not mind a wire between others", splice([to("C3", "2")]), (d) =>
    connectEnds(d, "C5.3", "C4.3"),
  );
  allows(
    "does not mind it once it is there",
    join(to("C3", "2")),
    (d) => connectEnds(d, "C5.3", "C4.3"),
    spliced,
  );

  it("is taken out whole by an undo, and what others did stays", () => {
    const { project, ada, bo } = two();
    const before = JSON.stringify(project.doc);
    ada.do((d) => void splice([to("C3", "2"), to("C6", "2")])(d));
    quiet(project);
    expect(joined(project.doc)).toEqual(["1 C1.1", "1 C2.1", "1 C3.2", "1 C6.2"]);
    bo.do((d) => void writeCell(d, "tC5", 3, FUNCTION, "fan"));
    quiet(project);
    expect(ada.live.undo().ok).toBe(true);
    quiet(project);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
    bo.live.undo();
    quiet(project);
    expect(JSON.stringify(project.doc)).toBe(before);
  });

  it("stays when an undo would take it from under a wire that somebody else put on it", () => {
    for (const arrived of [true, false]) {
      const { project, ada, bo } = two();
      ada.do((d) => void splice()(d));
      quiet(project);
      bo.do((d) => void join(to("C3", "2"))(d));
      bo.sends();
      if (arrived) quiet(project);
      const undone = ada.live.undo();
      quiet(project);
      expect(undone.ok && !ada.refusals.length).toBe(false);
      expect(joined(project.doc)).toEqual(["1 C1.1", "1 C2.1", "1 C3.2"]);
      expect(JSON.stringify(ada.doc)).toBe(JSON.stringify(bo.doc));
    }
  });

  it("does not come back with an undo when its wire is another one by now", () => {
    const { project, ada, bo } = two(spliced());
    ada.do((d) => void remove(d));
    quiet(project);
    expect(goTo(project.doc, "C1")[0]).toBe("1 C2.1");
    bo.do((d) => void moveWireEnd(d, ["C1.1", "C2.1"], 1, "C2.4"));
    quiet(project);
    expect(ada.live.undo().ok).toBe(false);
    expect(spliceIn(project.doc)).toBeUndefined();
    expect(goTo(project.doc, "C1")[0]).toBe("1 C2.4");
    expect(JSON.stringify(ada.doc)).toBe(JSON.stringify(bo.doc));
  });
});

describe("the end of a wire to a splice, in hand while others work", () => {
  const moved: Doing = (d) => moveWireEnd(d, ["C2.2", "S1"], 0, "C3.5");
  /** What Bo does with it goes in or not, when it is done at the end and when it is in the drawing from the start. */
  const dropped = (meanwhile: Doing): boolean[] =>
    [true, false].map((atOnce) => {
      const { project, ada, bo } = two();
      const since = bo.live.moment;
      if (!atOnce) moved(bo.doc);
      expect(ada.do((d) => void meanwhile(d))).toEqual({ ok: true, changed: true });
      quiet(project);
      const { ok } = bo.do((d) => void (atOnce && moved(d)), { since, atOnce });
      quiet(project);
      expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
      expect(tableOf(project.doc, "tC3").rows[4]![TO]).toBe(ok ? "S1" : "");
      return ok;
    });

  it("is not put anywhere when the wire was spliced, or goes somewhere else", () => {
    const seen = workshop();
    const line = wireLines(seen, "s1").find(({ wires }) => wires["1"]!.includes("C2.2"))!;
    const at = placeOn(seen, line, { segment: "s1", share: 0.5 }, null)!;
    expect(dropped((d) => spliceLine(d, t, at, line, []))).toEqual(OUT);
    expect(dropped((d) => moveWireEnd(d, ["C2.2", "S1"], 1, "C6.3"))).toEqual(OUT);
    expect(dropped((d) => deleteFromSheet(d, "node", "nC2"))).toEqual(OUT);
  });
  it("is, when the splice got another wire or a wire of it another word", () => {
    expect(dropped((d) => connectEnds(d, "C6.3", "S1"))).toEqual(IN);
    expect(dropped((d) => writeCell(d, "tC1", 1, FUNCTION, "fan"))).toEqual(IN);
  });
});

describe("a shield grounded at a table that has no connector any more", () => {
  const start = (): HarnessDoc => {
    const doc = workshop();
    Object.assign(doc.cables![0]!, { shielded: true, grounds: [{ end: "C4", to: "" }] });
    expect(connectEnds(doc, "C4.2", "S1").ok).toBe(true);
    spliceNode(doc, "nC4");
    return doc;
  };
  const ground: Doing = (d) => setGround(d, "W1", "C4", "C4.2");
  excludes("is not left behind by its wire", ground, (d) => movePin(d, "tC4", "2", "3"), start);
  allows("does not mind another wire", ground, (d) => connectEnds(d, "C3.3", "C6.3"), start);
});

describe("nets that are filled in from a module", () => {
  const start = (): HarnessDoc => {
    const doc = workshop();
    expect(plugIn(doc, "nC3", "m1", "k1")).toBe(true);
    return doc;
  };
  const fill: Doing = (d) => fillFromModule(d, "m1", "k1", "Net");
  const unplugged: Doing = (d) => {
    unplug(d, "nC3");
    expect(plugIn(d, "nC6", "m1", "k1")).toBe(true);
  };
  const otherNet: Doing = (d) => setPin(d.modules![0]!.sockets[0]!.pins[0]!, { net: "GND" });

  it("do not go to a connector that is not in the socket any more, nor from what the pin was for", () => {
    expect(goesIn(unplugged, fill, start)).toEqual(NOT_ACROSS);
    expect(goesIn(otherNet, fill, start)).toEqual(NOT_ACROSS);
  });
  it("do not stay when the plug was changed before they were done", () => {
    const { project, ada, bo } = two(start());
    const since = bo.live.moment;
    fill(bo.doc);
    ada.do((d) => void unplugged(d));
    quiet(project);
    expect(bo.do(() => undefined, { since, atOnce: false }).ok).toBe(false);
    expect(tableOf(bo.doc, "tC3").rows[0]![2]).toBe("");
  });
  allows("do, while another socket is used", fill, (d) => plugIn(d, "nC6", "m1", "k2"), start);
  allows("do not mind a wire between others", unplugged, (d) => connectEnds(d, "C5.3", "C2.3"), start);
});

describe("a wire list that is put on the sheet", () => {
  const insert: Doing = (d) => {
    const { headings: head, wires, cables } = routedWireList(t, d);
    const rows = wireListRows(wires, cables);
    d.tables.push({ id: "list", x: 0, y: 2000, kind: "table", title: t("table.title.wirelist"), head, rows });
  };
  const goes = (first: Doing): boolean[] => goesIn(first, insert, workshop);
  it("does not have a wire that has gone to another pin, or a length that has changed", () => {
    expect(goes((d) => moveWireEnd(d, ["C1.1", "C2.1"], 1, "C2.4"))).toEqual(OUT);
    expect(goes((d) => (d.segments[0]!.len = "700 mm"))).toEqual(OUT);
  });
  it("does not mind what is not in it", () => {
    expect(goes((d) => writeCell(d, "tN", 0, 1, "note"))).toEqual(IN);
    expect(goes((d) => addInline(d, "s0", 0.5, "tape"))).toEqual(IN);
  });
});

describe("a copy of a module", () => {
  const copy: Doing = (d) =>
    pasteClipping(d, copySelection(d, [{ type: "module", id: "m1" }]), { x: 0, y: 800 }, true);
  excludes("does not keep the old name of a net", copy, (d) => renameNet(d, "5V", "FIVE"));
  allows("does not mind the name of another net", copy, (d) => renameNet(d, "SIG", "SIGNAL"));
  it("does not mind another module with the same net", () => {
    const change: Doing = (d) => setPin(d.modules![0]!.sockets[1]!.pins[0]!, { net: "5V" });
    expect(goesIn(change, copy, workshop)).toEqual(IN);
  });
});

describe("words in the row of a pin", () => {
  const words: Doing = (d) => writeCell(d, "tC3", 1, FUNCTION, "fan");
  excludes("do not go to another pin", words, (d) => writeCell(d, "tC3", 1, CAVITY, "9"));
  allows("stay when the next pin gets another number", words, (d) => writeCell(d, "tC3", 2, CAVITY, "9"));
});

describe("the number of a note", () => {
  const refer: Doing = (d) => (d.nodes[0]!.refs = "[1]");
  const start = (): HarnessDoc => {
    const doc = workshop();
    tableOf(doc, "tN").rows = [
      ["1", "tape"],
      ["2", "glue"],
    ];
    return doc;
  };
  excludes("is not given to another one", refer, (d) => writeCell(d, "tN", 0, 0, "3"), start);
  excludes("is not left without one", refer, (d) => tableOf(d, "tN").rows.splice(0, 1), start);
  it("is not taken from a list that has been read in again", () => {
    const again: Doing = (d) =>
      importTableRows(d, "tN", [tableOf(d, "tN").head!, ["2", "tape"], ["1", "glue"]]);
    expect(goesIn(again, refer, start)).toEqual(OUT);
  });
  allows("may be said while its words are put right", refer, (d) => writeCell(d, "tN", 0, 1, "Tape"), start);
  allows("may be said while a note is added", refer, (d) => addTableRow(d, "tN"), start);
});

describe("a label on a branch", () => {
  const label: Doing = (d) => addInline(d, "s0", 0.8, "tape here");
  excludes("is not left on one half of it", label, (d) => splitSegment(d, d.segments[0]!, 0.5));
  allows("stays when another branch is cut in two", label, (d) => splitSegment(d, d.segments[1]!, 0.5));
  allows("stays when an end of it is dragged", label, (d) => moveNode(d, "nC1", { x: 40, y: 20 }));
});

it("does not put the box of a connector in the schematic under a name it had", () => {
  const place: Doing = (d) => (d.schematic = { C1: { x: 10, y: 20 } });
  const rename =
    (at: number): Doing =>
    (d) =>
      renameNode(d, d.nodes[at]!, "X");
  expect(goesIn(rename(0), place, workshop)).toEqual(OUT);
  expect(goesIn(rename(1), place, workshop)).toEqual(IN);
});

describe("an undo", () => {
  it("puts a thing where its edit found it, which somebody else may have moved first", () => {
    const { project, ada, bo } = two();
    ada.do((d) => moveNode(d, "nC1", { x: 200, y: 0 }));
    bo.do((d) => moveNode(d, "nC1", { x: 100, y: 0 }));
    bo.live.undo();
    quiet(project);
    expect(project.doc.nodes[0]!.x).toBe(200);
    bo.live.redo();
    quiet(project);
    expect(project.doc.nodes[0]!.x).toBe(100);
  });

  it("does not take back what somebody else did when nobody can tell whose it is", () => {
    const { project, ada, bo } = two();
    ada.do((d) => writeCell(d, "tC5", 3, FUNCTION, "fan"));
    quiet(project);
    ada.do((d) => void connectEnds(d, "C3.1", "C6.2"));
    ada.drops(false);
    bo.do((d) => void connectEnds(d, "C3.1", "C6.2"));
    quiet(project);
    ada.returns("unknown");
    ada.live.undo();
    quiet(project);
    expect(tableOf(project.doc, "tC3").rows[0]![TO]).toBe("C6");
    // what was done before that, and is known to be her own, can still be taken back
    expect(tableOf(project.doc, "tC5").rows[3]![FUNCTION]).toBe("");
  });
});

describe("a table with too many columns", () => {
  const full = (): HarnessDoc => {
    const doc = workshop();
    const table = tableOf(doc, "tN");
    table.head = new Array<string>(2000).fill("heading");
    table.rows = [new Array<string>(2000).fill("x")];
    return doc;
  };

  it("gets no more, and is as it was before that was tried", () => {
    const { project, ada, bo } = two(full());
    const before = JSON.stringify(ada.doc);
    expect(ada.do((d) => insertTableColumn(d, "tN", 0, "New")).ok).toBe(false);
    expect(JSON.stringify(ada.doc)).toBe(before);
    expect(ada.do((d) => (d.meta.revision = "Z")).ok).toBe(true);
    quiet(project);
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
  });

  it("is not read in with empty cells at the end that nobody else would have", () => {
    const { ada } = two();
    const read = (commas: number): boolean =>
      ada.do((d) => importTableRows(d, "tN", parseCsv(`Note\nkeep${",".repeat(commas)}`))).ok;
    expect([read(2000), read(1999)]).toEqual([false, true]);
  });
});

describe("what is changed while somebody wires something", () => {
  const wire: Doing = (d) => connectEnds(d, "C3.3", "C6.3");
  const rename: Doing = (d) => renameNode(d, d.nodes[0]!, "X");

  excludes("is asked again when it is about the same connector", rename, (d) => {
    connectEnds(d, "C1.3", "C6.3");
  });
  excludes("is asked again when its new name has just been written as text", rename, (d) => {
    writeCell(d, "tC3", 3, TO, "X.2");
  });
  excludes(
    "is asked again when a table that is wired to it is given to another connector",
    (d) => deleteFromSheet(d, "node", "nC1"),
    (d) => (tableOf(d, "tC2").node = "nC4"),
  );
  excludes(
    "is asked again when only the other end says that they are wired",
    (d) => spliceNode(d, "nC2"),
    (d) => (tableOf(d, "tC1").connector = { type: "microfit-6" }),
    () => {
      const doc = workshop();
      doc.tables.find(({ id }) => id === "tC2")!.rows[0]!.fill("", TO, TO + 2);
      return doc;
    },
  );
  it("is asked again when the splice it goes to is on another net by now", () => {
    const toSplice: Doing = (d) => connectEnds(d, "C3.3", "S1");
    const renet: Doing = (d) => {
      for (const id of ["tC1", "tC2"]) writeCell(d, id, 1, NET, "5V");
    };
    expect(goesIn(renet, toSplice, workshop)).toEqual(OUT);
    expect(goesIn((d) => connectEnds(d, "C4.3", "S1"), toSplice, workshop)).toEqual(IN);
  });
  it("is asked again when it is the unit that a size is read in", () => {
    const start = (): HarnessDoc => {
      const doc = workshop();
      delete doc.wireUnit;
      return doc;
    };
    const size: Doing = (d) => writeCell(d, "tC4", 0, 4, "16");
    const heading: Doing = (d) => (d.tables[0]!.head![4] = "AWG");
    expect(goesIn(size, heading, start)).toEqual(OUT);
  });

  it("is not trusted when half of it was done before the wire was there", () => {
    const { project, ada, bo } = two();
    const since = bo.live.moment;
    // as in a drag, which changes the drawing all the time and is done when it is let go of
    rename(bo.doc);
    ada.do((d) => void wire(d));
    quiet(project);
    expect(bo.do(() => undefined, { since, atOnce: false }).ok).toBe(false);
    expect(project.doc.nodes[0]!.name).toBe("C1");
  });
});
