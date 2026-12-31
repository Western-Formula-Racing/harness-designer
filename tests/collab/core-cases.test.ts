/**
 * The cases that went wrong in the study, each in both orders of arrival. That
 * the second edit is not applied is always fine; that a wire is anywhere else
 * than on the screen of whoever made it never is.
 */
import { describe, expect, it } from "vitest";
import { copyOf, look, changedRows } from "./core-oracle";
import { setWireCable } from "@/core/cables";
import { writeCell, writeHeading } from "@/core/celledit";
import { setConnectorType } from "@/core/connectorpins";
import { secondWireRow } from "@/core/doublecrimp";
import { connectNodes, mateConnectors, spliceNode } from "@/core/graphedit";
import { plugIn } from "@/core/modules";
import { assignNet, renameNet, setNetColor } from "@/core/nets";
import { renameConnector } from "@/core/renameconnector";
import { connectEnds, deleteFromSheet, disconnectWire } from "@/core/rewire";
import {
  deleteTableRow,
  importTableRows,
  insertTableColumn,
  insertTableRow,
  linkTable,
} from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { setWireUnit } from "@/core/wiresize";
import { connector, workshop } from "./core-drawings";
import type { Doing } from "./core-operations";
import { Project, quiet, Someone } from "./core-people";

const [FUNCTION, NET, COLOUR, SIZE, TO, PIN] = [1, 2, 3, 4, 8, 9];

const write =
  (table: string, row: number, col: number, text: string): Doing =>
  (d) =>
    void writeCell(d, table, row, col, text);
const wire =
  (from: string, to: string): Doing =>
  (d) =>
    void connectEnds(d, from, to);
const remove =
  (kind: "node" | "table" | "segment", id: string): Doing =>
  (d) =>
    void deleteFromSheet(d, kind, id);
const all =
  (...doings: Doing[]): Doing =>
  (d) =>
    doings.forEach((doing) => doing(d));
const adds =
  (id: string, name: string, style = "plug"): Doing =>
  (d) => {
    const made = connector(name, 3);
    d.nodes.push({ ...made.node, id: `n${id}`, kind: "connector", style, refs: "" });
    if (style === "plug") d.tables.push({ ...made.table, id: `t${id}`, node: `n${id}`, kind: "table" });
  };
const crimp =
  (from: string, to: string, table: string, row: number): Doing =>
  (d) =>
    void connectEnds(d, from, to, undefined, secondWireRow(d, table, row)!);
const csv: Doing = (d) => {
  const { head, rows } = d.tables.find((table) => table.id === "tC1")!;
  void importTableRows(d, "tC1", [
    head!,
    ...rows.map((row, i) => row.map((cell, col) => (col === FUNCTION ? `f${i}` : cell))),
  ]);
};

type Fate = "both" | "one";
interface Case {
  name: string;
  a: Doing;
  b: Doing;
  fate: Fate;
  start?: Doing;
}

const cases: Case[] = [
  {
    name: "different pins in one table",
    a: write("tC1", 2, FUNCTION, "fan"),
    b: wire("C1.4", "C3.1"),
    fate: "both",
  },
  {
    name: "wires between different pins of the same two connectors",
    a: wire("C1.4", "C3.1"),
    b: wire("C1.5", "C3.2"),
    fate: "both",
  },
  { name: "the same cell", a: write("tC1", 0, COLOUR, "GN"), b: write("tC1", 0, COLOUR, "YE"), fate: "one" },
  {
    name: "the same value in the same cell",
    a: write("tC1", 2, FUNCTION, "fan"),
    b: write("tC1", 2, FUNCTION, "fan"),
    fate: "both",
  },
  {
    name: "a row added above one that is edited",
    a: (d) => insertTableRow(d, "tC1", 0),
    b: write("tC1", 3, FUNCTION, "fan"),
    fate: "both",
  },
  {
    name: "a row added above one that is wired",
    a: (d) => insertTableRow(d, "tC1", 0),
    b: wire("C1.4", "C3.1"),
    fate: "both",
  },
  {
    name: "a row deleted while it is edited",
    a: (d) => deleteTableRow(d, "tC1", 3),
    b: write("tC1", 3, FUNCTION, "fan"),
    fate: "one",
  },
  {
    name: "a row deleted while it is wired",
    a: (d) => deleteTableRow(d, "tC3", 0),
    b: wire("C1.4", "C3.1"),
    fate: "one",
  },
  {
    name: "a connector deleted while it is wired to",
    a: remove("node", "nC3"),
    b: wire("C1.4", "C3.1"),
    fate: "one",
  },
  {
    name: "a table deleted while it is wired to",
    a: remove("table", "tC3"),
    b: wire("C1.4", "C3.1"),
    fate: "one",
  },
  {
    name: "a connector deleted while a branch is drawn to it",
    a: remove("node", "nC3"),
    b: (d) => void connectNodes(d, "nC3", "j5"),
    fate: "one",
  },
  {
    name: "a connector deleted while it is mated",
    a: remove("node", "nC3"),
    b: (d) => void mateConnectors(d, "nC3", "nC6"),
    fate: "one",
  },
  {
    name: "a connector deleted while it is put in a module",
    a: remove("node", "nC3"),
    b: (d) => void plugIn(d, "nC3", "m1", "k2"),
    fate: "one",
  },
  {
    name: "a connector renamed while it is wired to",
    a: (d) => void renameConnector(d, "nC3", "C9"),
    b: wire("C1.4", "C3.1"),
    fate: "one",
  },
  {
    name: "two connectors renamed so that one has the other's name",
    a: all(
      (d) => void renameConnector(d, "nC2", "C7"),
      (d) => void renameConnector(d, "nC3", "C2"),
    ),
    b: wire("C1.4", "C2.4"),
    fate: "one",
  },
  {
    name: "a net renamed while a pin is put on it",
    a: (d) => void renameNet(d, "SIG", "PWR"),
    b: (d) => void assignNet(d, "tC3", 0, "SIG"),
    fate: "one",
  },
  {
    name: "a net coloured while a pin is put on it",
    a: (d) => setNetColor(d, "GND", "VT"),
    b: (d) => void assignNet(d, "tC3", 0, "GND"),
    fate: "one",
  },
  {
    name: "two nets for one pin",
    a: (d) => void assignNet(d, "tC3", 0, "GND"),
    b: (d) => void assignNet(d, "tC3", 0, "5V"),
    fate: "one",
  },
  {
    name: "a net for a pin that gets a second wire of another net",
    a: (d) => void assignNet(d, "tC4", 0, "5V"),
    b: all((d) => void assignNet(d, "tC3", 1, "GND"), crimp("C4.1", "C3.2", "tC4", 0)),
    fate: "one",
  },
  {
    name: "two wires of one pin, one coloured and the other given a word",
    start: crimp("C4.1", "C3.2", "tC4", 0),
    a: write("tC4", 0, COLOUR, "GN"),
    b: write("tC4", 1, FUNCTION, "fan"),
    fate: "both",
  },
  {
    name: "two wires of one pin, one coloured and the other given a size",
    start: crimp("C4.1", "C3.2", "tC4", 0),
    a: write("tC4", 0, COLOUR, "GN"),
    b: write("tC4", 1, SIZE, "4"),
    fate: "one",
  },
  {
    name: "a connector made a splice while its pin is wired",
    a: (d) => void spliceNode(d, "nC3"),
    b: wire("C1.4", "C3.5"),
    fate: "one",
  },
  {
    name: "a connector mated while a branch is drawn to it",
    a: (d) => void mateConnectors(d, "nC4", "nC6"),
    b: (d) => void connectNodes(d, "nC4", "j0"),
    fate: "one",
  },
  {
    name: "a table linked to another connector while a pin of it is wired",
    a: (d) => void linkTable(d, "tC3", "nC6"),
    b: wire("C1.4", "C3.2"),
    fate: "one",
  },
  {
    name: "a column that becomes the nets while somebody types in it",
    start: (d) => insertTableColumn(d, "tC1", 10, "Remarks"),
    a: (d) => void writeHeading(d, "tC1", 10, "Net"),
    b: write("tC1", 3, 10, "5V"),
    fate: "one",
  },
  {
    name: "a connector put in a module while it is mated",
    a: (d) => void plugIn(d, "nC3", "m1", "k2"),
    b: (d) => void mateConnectors(d, "nC3", "nC6"),
    fate: "one",
  },
  {
    name: "a socket deleted while a connector is put in it",
    a: (d) => void d.modules![0]!.sockets.pop(),
    b: (d) => void plugIn(d, "nC3", "m1", "k2"),
    fate: "one",
  },
  {
    name: "a wire to a name nobody has while somebody makes that connector",
    a: adds("X", "C9"),
    b: all(write("tC1", 3, TO, "C9"), write("tC1", 3, PIN, "1")),
    fate: "one",
  },
  {
    // one net with two pins that nothing joins, which the check of the drawing reports and neither of them saw
    name: "the same new net",
    a: (d) => void assignNet(d, "tC3", 0, "NEW"),
    b: (d) => void assignNet(d, "tC6", 1, "NEW"),
    fate: "one",
  },
  { name: "one pin wired to two places", a: wire("C1.3", "C3.1"), b: wire("C1.3", "C6.2"), fate: "one" },
  { name: "two pins wired to one", a: wire("C1.3", "C3.1"), b: wire("C6.2", "C3.1"), fate: "one" },
  {
    name: "the connector and the pin of one destination",
    a: write("tC1", 0, TO, "C3"),
    b: write("tC1", 0, PIN, "4"),
    fate: "one",
  },
  { name: "two connectors of one name", a: adds("X", "C7"), b: adds("Y", "C7"), fate: "one" },
  {
    name: "two splices of one name, both wired",
    a: all(adds("X", "S2", "splice"), wire("C1.4", "S2")),
    b: all(adds("Y", "S2", "splice"), wire("C3.1", "S2")),
    fate: "one",
  },
  {
    name: "a splice deleted and made again while a wire is put on it",
    a: all(remove("node", "nS1"), adds("X", "S1", "splice")),
    b: wire("C3.1", "S1"),
    fate: "one",
  },
  {
    name: "the unit switched while a size is typed",
    a: (d) => void setWireUnit(d, "awg"),
    b: write("tC1", 0, SIZE, "2"),
    fate: "one",
  },
  {
    name: "a column inserted while a pin is wired",
    a: (d) => insertTableColumn(d, "tC1", 1, "Remarks"),
    b: wire("C1.4", "C3.1"),
    fate: "one",
  },
  {
    name: "a type with fewer pins while a pin it has not is wired",
    a: (d) => void setConnectorType(d, "tC3", "m12-a5-f", true),
    b: wire("C1.4", "C3.6"),
    fate: "one",
  },
  {
    name: "a file read into a table that somebody edits",
    a: csv,
    b: write("tC1", 3, FUNCTION, "fan"),
    fate: "one",
  },
  { name: "a file read into a table that somebody wires", a: csv, b: wire("C1.4", "C3.1"), fate: "one" },
  {
    name: "a heading and a type of one table",
    a: (d) => void writeHeading(d, "tC3", 1, "Remarks"),
    b: (d) => void setConnectorType(d, "tC3", "m12-a5-f", true),
    fate: "one",
  },
  {
    name: "a wire taken out while it is coloured",
    a: (d) => void disconnectWire(d, ["C1.1", "C2.1"]),
    b: write("tC2", 0, COLOUR, "GN"),
    fate: "one",
  },
  {
    name: "a wire put in a cable while the cable is taken off another",
    a: (d) => void setWireCable(d, ["C1.1", "C2.1"], "W1"),
    b: (d) => void setWireCable(d, ["C4.1", "C5.1"], ""),
    fate: "one",
  },
  {
    name: "a net used where somebody clears its last pin",
    start: write("tC3", 0, NET, "SIG"),
    a: write("tC3", 0, NET, ""),
    b: write("tC6", 2, NET, "SIG"),
    fate: "both",
  },
];

function meet(first: Doing, then: Doing, start?: Doing): Fate {
  const doc = workshop();
  start?.(doc);
  const project = new Project(doc);
  const before = look(project.doc);
  const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
  for (const [who, doing] of [
    [ada, first],
    [bo, then],
  ] as const)
    expect(who.do(doing)).toEqual({ ok: true, changed: true });
  const screens: HarnessDoc[] = [copyOf(ada.doc), copyOf(bo.doc)];
  ada.sends();
  quiet(project);
  for (const { doc } of [ada, bo]) expect(JSON.stringify(doc)).toBe(JSON.stringify(project.doc));

  const [one, other] = screens.map((screen) => look(screen)) as [typeof before, typeof before];
  const after = look(project.doc);
  if (bo.refusals.length) {
    expect(bo.refusals[0]).toMatchObject({ by: ada.person });
    expect(bo.refusals[0]!.places.length).toBeGreaterThan(0);
    // the edit is off the screen whole, and nothing is left of it at the other end of a wire
    expect(JSON.stringify(bo.doc)).toBe(JSON.stringify(ada.doc));
    expect([...changedRows(one, after)]).toEqual([]);
    return "one";
  }
  const meant = new Map([...changedRows(before, one), ...changedRows(before, other)]);
  expect(changedRows(before, after)).toEqual(meant);
  for (const problem of after.problems) expect([...one.problems, ...other.problems]).toContain(problem);
  return "both";
}

describe.each(cases)("$name", ({ a, b, fate, start }) => {
  it("in the one order", () => expect(meet(a, b, start)).toBe(fate));
  it("and in the other", () => expect(meet(b, a, start)).toBe(fate));
});
