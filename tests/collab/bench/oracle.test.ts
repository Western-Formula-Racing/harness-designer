import { describe, expect, it } from "vitest";
import { cell, tableColumns } from "@/core/cavity";
import { writeCell } from "@/core/celledit";
import { setConnectorType } from "@/core/connectorpins";
import { findTable } from "@/core/doc";
import { connectNodes, deleteEntity, moveNode } from "@/core/graphedit";
import { assignNet, setNetColor } from "@/core/nets";
import { renameConnector } from "@/core/renameconnector";
import { connectEnds, deleteConnector, moveWireEnd } from "@/core/rewire";
import { deleteTableRow } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { setWireUnit } from "@/core/wiresize";
import type { Did, Mutate, Notice } from "./driver";
import { drawing } from "./drawings";
import { asStore } from "./marks";
import { judge, type Act, type Evidence } from "./oracle";

/*
 * One story for each thing the oracle looks at. In all of them somebody else's edit is
 * in between, so that the drawing cannot simply be compared with the author's screen.
 */

const copy = (doc: HarnessDoc): HarnessDoc => JSON.parse(JSON.stringify(doc)) as HarnessDoc;
const after = (doc: HarnessDoc, mutate: Mutate): HarnessDoc => asStore(copy(doc), mutate);

const revision: Mutate = (doc) => void (doc.meta.revision = "Z");
const wire =
  (from: string, to: string): Mutate =>
  (doc) =>
    void connectEnds(doc, from, to);

const act = (by: number, id: string, before: HarnessDoc, now: HarnessDoc, more: Partial<Act> = {}): Act => ({
  by,
  kind: "edit",
  words: id,
  did: { did: "made", id },
  before,
  after: now,
  known: 0,
  offline: false,
  screen: { before: "a", after: "b" },
  ...more,
});

interface Story {
  /** what somebody else did first */
  first?: Mutate;
  mine: Mutate;
  /** what became of mine; left out, the same thing done on the newer drawing */
  landed?: (doc: HarnessDoc) => void;
  /** the worked-out values are not brought in step */
  raw?: boolean;
}

const start = drawing("everything");

function verdict({ first = revision, mine, landed = mine, raw }: Story): string[] {
  const one = after(start, first);
  const two = copy(one);
  if (raw) landed(two);
  else asStore(two, landed);
  return judge({
    start,
    acts: [act(0, "first", start, one), act(1, "mine", start, after(start, mine))],
    log: [
      { seq: 1, id: "first", doc: () => one },
      { seq: 2, id: "mine", doc: () => two },
    ],
    notices: [[], []],
  });
}

const row = (doc: HarnessDoc, table: string, cavity: string): string[] => {
  const own = findTable(doc, table)!;
  return own.rows.find((r) => cell(r, tableColumns(own).cavity) === cavity)!;
};
const type =
  (table: string, cavity: string, column: "color" | "section" | "net" | "dest", value: string): Mutate =>
  (doc) => {
    const own = findTable(doc, table)!;
    writeCell(doc, table, own.rows.indexOf(row(doc, table, cavity)), tableColumns(own)[column]!, value);
  };
const house =
  (table: string): Mutate =>
  (doc) =>
    void (findTable(doc, table)!.housing = "BOX 9");

describe("the oracle on an edit that went in", () => {
  it.each<[string, Story]>([
    ["a wire, after a word in the title block", { mine: wire("ECU.8", "PDM.3") }],
    [
      "a wire, after its connector got another name",
      {
        first: (doc) => void renameConnector(doc, "nPDM", "FUSES"),
        mine: wire("ECU.8", "PDM.3"),
        landed: wire("ECU.8", "FUSES.3"),
      },
    ],
    ["two wires far apart", { first: wire("ECU.8", "PDM.3"), mine: wire("SENS.3", "AUX.2") }],
    [
      "the same colour picked twice",
      { first: type("tECU", "8", "color", "pink"), mine: type("tECU", "8", "color", "pink") },
    ],
    ["two more wires at one splice", { first: wire("ECU.8", "S1"), mine: wire("SENS.3", "S1") }],
    [
      "a node dragged by two people",
      {
        first: (doc) => moveNode(doc, "J", { x: 1, y: 1 }),
        mine: (doc) => moveNode(doc, "J", { x: 9, y: 9 }),
      },
    ],
  ])("has nothing against %s", (_what, story) => {
    expect(verdict(story)).toEqual([]);
  });

  it.each<[string, RegExp, Story]>([
    [
      "a wire on the pin next to it",
      /goes to is '<nPDM>\.4', and its author made it '<nPDM>\.3'/,
      { mine: wire("ECU.8", "PDM.3"), landed: wire("ECU.8", "PDM.4") },
    ],
    [
      "a wire written at one end",
      /half a wire: <nECU>\.8/,
      {
        mine: wire("ECU.8", "PDM.3"),
        landed: (doc) => {
          wire("ECU.8", "PDM.3")(doc);
          const far = row(doc, "tPDM", "3");
          far[5] = far[6] = "";
        },
      },
    ],
    [
      "a cell nobody touched",
      /text extra: \+1, and 0/,
      {
        mine: wire("ECU.8", "PDM.3"),
        landed: (doc) => {
          wire("ECU.8", "PDM.3")(doc);
          row(doc, "tSENS", "3")[9] = "extra";
        },
      },
    ],
    [
      "a colour that goes over one its author never saw",
      /was 'pink' and is written over by somebody who saw nothing/,
      { first: type("tECU", "8", "color", "pink"), mine: type("tECU", "8", "color", "grey") },
    ],
    [
      "a row deleted with somebody's new wire in it",
      /goes to went from '<nPDM>\.3' to nothing, which its author did not do/,
      { first: wire("ECU.8", "PDM.3"), mine: (doc) => deleteTableRow(doc, "tECU", 7) },
    ],
    [
      "a colour on a wire that goes elsewhere by now",
      /goes to '<nPDM>\.3', and for its author it was '<nSENS>\.1'/,
      {
        first: (doc) => void moveWireEnd(doc, ["ECU.5", "SENS.1"], 1, "PDM.3"),
        mine: type("tECU", "5", "color", "pink"),
        landed: (doc) => {
          row(doc, "tECU", "5")[2] = "pink";
        },
      },
    ],
    [
      "a wire to a connector that is of another type now",
      /joins connectors of the types '\|microfit-1x3', and for its author it was '\|'/,
      { first: (doc) => void setConnectorType(doc, "tSENS", "microfit-1x3"), mine: wire("ECU.8", "SENS.3") },
    ],
    [
      "another type for a connector with a wire its author never saw",
      /with wires its author had not seen/,
      { first: wire("ECU.8", "SENS.3"), mine: (doc) => void setConnectorType(doc, "tSENS", "microfit-1x3") },
    ],
    [
      "a pin put on a net of another colour",
      /net of colour and size 'pink\|', and for its author it was 'black\|'/,
      {
        first: (doc) => setNetColor(doc, "GND", "pink"),
        mine: (doc) => void assignNet(doc, "tECU", 7, "GND"),
        landed: (doc) => {
          Object.assign(row(doc, "tECU", "8"), { 1: "GND", 2: "black" });
        },
      },
    ],
    [
      "another colour for a net with a pin on it its author never saw",
      /net GND gets another colour or size, with pins on it/,
      {
        first: (doc) => void assignNet(doc, "tECU", 7, "GND"),
        mine: (doc) => setNetColor(doc, "GND", "pink"),
      },
    ],
    [
      "a wire in a pin that got one meanwhile",
      /<nPDM>\.3 gets a wire and also has '<nSENS>\.3', where its author saw ''/,
      {
        first: wire("SENS.3", "PDM.3"),
        mine: wire("ECU.8", "PDM.3"),
        landed: (doc) => {
          Object.assign(row(doc, "tECU", "8"), { 5: "PDM", 6: "3" });
        },
      },
    ],
    [
      "a size in the unit of before",
      /section is '4 \(awg\)'/,
      { first: (doc) => void setWireUnit(doc, "awg"), mine: type("tECU", "8", "section", "4") },
    ],
    [
      "a branch to a node that is gone",
      /ends at node nSENS, which is gone/,
      {
        first: (doc) => deleteEntity(doc, "node", "nSENS"),
        mine: (doc) => void connectNodes(doc, "nSENS", "nECU"),
        landed: (doc) => {
          doc.segments.push({ id: "sNew", a: "nSENS", b: "nECU", len: "", refs: "" });
        },
      },
    ],
    [
      "a wire to a connector that is gone",
      /which is not on the drawing/,
      {
        first: (doc) => void deleteConnector(doc, "SENS", "nSENS"),
        mine: wire("ECU.8", "SENS.3"),
        landed: (doc) => {
          Object.assign(row(doc, "tECU", "8"), { 5: "SENS", 6: "3" });
        },
      },
    ],
    [
      "two connectors of one name",
      /two connectors are called new/,
      {
        first: (doc) => void renameConnector(doc, "nPDM", "NEW"),
        mine: (doc) => void renameConnector(doc, "nSENS", "NEW"),
        landed: (doc) => {
          doc.nodes.find((n) => n.id === "nSENS")!.name = "NEW";
        },
      },
    ],
    [
      "a pin that a fixed connector lost",
      /has lost pin 6 of its microfit-6/,
      {
        mine: (doc) => void (doc.meta.title = "x"),
        landed: (doc) => {
          doc.meta.title = "x";
          findTable(doc, "tDASH")!.rows.pop();
        },
      },
    ],
    [
      "counts that were not worked out again",
      /out of date/,
      { first: house("tSENS"), mine: house("tAUX"), raw: true, landed: house("tAUX") },
    ],
    [
      "a node moved by nobody",
      /node\/J\/x moved, and its author did not move it/,
      {
        first: (doc) => void delete doc.modules,
        mine: revision,
        landed: (doc) => {
          revision(doc);
          doc.nodes.find((n) => n.id === "J")!.x = 77;
        },
      },
    ],
  ])("sees %s", (_what, like, story) => {
    expect(verdict(story).join("\n")).toMatch(like);
  });

  it("says how much it leaves out when an edit is wrong all over", () => {
    const wrong = verdict({
      mine: revision,
      first: wire("ECU.8", "PDM.3"),
      landed: (doc) => void (doc.tables = []),
    });
    expect(wrong.join("\n")).toMatch(/#2 client 1 "mine": and \d+ more like it/);
  });

  it("wants the very same drawing when nobody else was there", () => {
    const mine = after(start, wire("ECU.8", "PDM.3"));
    const landed = copy(mine);
    // the rows say the same, and one array is longer than it was on the screen
    findTable(landed, "tNotes")!.rows[0]!.push("");
    const wrong = judge({
      start,
      acts: [act(0, "mine", start, mine)],
      log: [{ seq: 1, id: "mine", doc: () => landed }],
      notices: [[]],
    });
    expect(wrong.join()).toMatch(/is not what was on the screen/);
  });
});

describe("the oracle on undo", () => {
  const done = after(start, wire("ECU.8", "PDM.3"));
  const theirs = after(done, type("tSENS", "3", "color", "pink"));
  const undone = (now: HarnessDoc): string[] =>
    judge({
      start,
      acts: [
        act(0, "wire", start, done),
        act(1, "colour", done, theirs),
        act(0, "undo", theirs, now, { kind: "undo" }),
      ],
      log: [done, theirs, now].map((doc, i) => ({
        seq: i + 1,
        id: ["wire", "colour", "undo"][i]!,
        doc: () => doc,
      })),
      notices: [[], []],
    });

  it("lets it take back that person's own edit", () => {
    const right = copy(theirs);
    for (const [table, cavity] of [
      ["tECU", "8"],
      ["tPDM", "3"],
    ] as const) {
      const was = row(start, table, cavity);
      row(right, table, cavity).splice(0, was.length, ...was);
    }
    expect(undone(right)).toEqual([]);
  });

  it("sees it take back somebody else's", () => {
    expect(undone(start).join()).toMatch(/something else than one of this person's own edits/);
  });
});

describe("the oracle on what became of an edit", () => {
  const mine = after(start, wire("ECU.8", "PDM.3"));
  const outcome = (more: Partial<Act>, log: string[] = [], notices: Notice[][] = [[], []]): string => {
    const evidence: Evidence = {
      start,
      acts: [act(0, "mine", start, mine, more)],
      log: log.map((id, i) => ({ seq: i + 1, id, doc: () => mine })),
      notices,
    };
    return judge(evidence).join("\n");
  };
  const refused: Did = { did: "refused", id: "mine" };
  const notice: Notice = { edit: "mine", text: "Not applied" };
  const still = { before: "a", after: "a" };

  it.each<[string, RegExp, () => string]>([
    ["vanished", /not in the drawing, and its author was not told/, () => outcome({})],
    ["went in twice", /went in twice/, () => outcome({}, ["mine", "mine"])],
    ["was made by nobody", /nobody made it/, () => outcome({}, ["mine", "other"])],
    [
      "went in and was said not to",
      /was told that an edit did not go in, and it did/,
      () => outcome({}, ["mine"], [[notice], []]),
    ],
    [
      "was told to somebody else",
      /told about an edit that is not theirs/,
      () => outcome({}, [], [[], [notice]]),
    ],
    [
      "was turned down without a word",
      /got a notice that says nothing/,
      () => outcome({}, [], [[{ ...notice, text: " " }], []]),
    ],
    [
      "was turned down at once and nobody told",
      /was turned down, and nobody was told/,
      () => outcome({ did: refused, screen: still }),
    ],
    [
      "was turned down and is on the screen",
      /was turned down and changed the drawing/,
      () => outcome({ did: refused }, [], [[notice], []]),
    ],
    [
      "was turned down and went in",
      /went in after it was turned down/,
      () => outcome({ did: refused, screen: still }, ["mine"], [[notice], []]),
    ],
    [
      "did nothing and said nothing",
      /did nothing, and nobody was told/,
      () => outcome({ did: { did: "nothing" }, screen: still }),
    ],
    [
      "was turned down for no reason",
      /turned down, and nobody else had done anything/,
      () => outcome({}, [], [[notice], []]),
    ],
    [
      "was made without a connection",
      /changed the drawing without a connection/,
      () => outcome({ offline: true }),
    ],
    [
      "changed the drawing while editing was paused",
      /changed the drawing while editing was paused/,
      () => outcome({ did: { did: "paused" }, offline: true }),
    ],
    [
      "changed the drawing and said it did nothing",
      /changed the drawing and said it did not/,
      () => outcome({ did: { did: "nothing" } }),
    ],
    ["was turned down twice", /was turned down 2 times/, () => outcome({}, [], [[notice, notice], []])],
    [
      "was held back for no reason",
      /held back though the connection was there/,
      () => outcome({ did: { did: "paused" }, screen: still }),
    ],
  ])("sees one that %s", (_what, like, run) => {
    expect(run()).toMatch(like);
  });

  it("sees a number left out of the list", () => {
    const log = [{ seq: 2, id: "mine", doc: () => mine }];
    const wrong = judge({ start, acts: [act(0, "mine", start, mine)], log, notices: [[]] });
    expect(wrong.join()).toMatch(/has number 2 and is number 1 in the list/);
  });

  // somebody else's edit went in, without which there is no reason to turn anything down
  const beaten = (more: Partial<Act>): string => {
    const other = after(start, revision);
    return judge({
      start,
      acts: [act(1, "other", start, other), act(0, "mine", start, mine, more)],
      log: [{ seq: 1, id: "other", doc: () => other }],
      notices: [[notice], []],
    }).join("\n");
  };

  it("has nothing against one that was turned down with a word", () => {
    expect(beaten({})).toBe("");
    expect(beaten({ did: refused, screen: still })).toBe("");
  });

  it("has nothing against one that somebody else did at the same moment", () => {
    const wrong = judge({
      start,
      acts: [act(0, "one", start, mine), act(1, "two", start, mine)],
      log: [{ seq: 1, id: "one", doc: () => mine }],
      notices: [[], []],
    });
    expect(wrong).toEqual([]);
  });
});
