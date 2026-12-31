import { expect, it } from "vitest";
import { cell, tableColumns } from "@/core/cavity";
import { findTable } from "@/core/doc";
import type { HarnessDoc } from "@/core/types";
import type { Mutate } from "./driver";
import { drawing, DRAWINGS } from "./drawings";
import { problems } from "./problems";

const node = (doc: HarnessDoc, id: string): HarnessDoc["nodes"][number] =>
  doc.nodes.find((n) => n.id === id)!;
/** Writes into the row of one pin and nowhere else. */
const put =
  (
    table: string,
    cavity: string,
    what: Partial<Record<keyof ReturnType<typeof tableColumns>, string>>,
  ): Mutate =>
  (doc) => {
    const own = findTable(doc, table)!;
    const cols = tableColumns(own);
    const row = own.rows.find((r) => cell(r, cols.cavity) === cavity)!;
    for (const [column, value] of Object.entries(what)) row[cols[column as keyof typeof cols]!] = value;
  };
const twin = <T>(list: T[], more: Partial<T> = {}): void =>
  void list.push({ ...structuredClone(list[0]!), ...more });

it.each<[string, RegExp, Mutate]>([
  ["connectors of one name", /two connectors are called ecu/, (d) => void (node(d, "nPDM").name = "ecu")],
  ["tables of one name", /two tables are called ecu/, (d) => void (findTable(d, "tPDM")!.title = "ECU")],
  ["nets of one name", /two nets are called pwr/, (d) => twin(d.nets!, { color: "" })],
  ["cables of one name", /two cables are called bus/, (d) => twin(d.cables!)],
  ["nodes of one id", /two nodes \(by id\)/, (d) => twin(d.nodes, { name: "other" })],
  ["branches of one id", /two branches \(by id\)/, (d) => twin(d.segments, { a: "nAUX" })],
  ["tables of one id", /two tables \(by id\)/, (d) => twin(d.tables, { title: "other" })],
  ["a branch drawn twice", /two branches \(by their ends\)/, (d) => twin(d.segments, { id: "other" })],
  [
    "two title blocks",
    /two title blocks or catalogues are called title/,
    (d) => void d.tables.push({ ...structuredClone(findTable(d, "tTitle")!), id: "other" }),
  ],
  [
    "a row that is there twice",
    /two rows \(by mark\)/,
    (d) => void findTable(d, "tNotes")!.rows.push([...findTable(d, "tNotes")!.rows[0]!]),
  ],
  ["a branch to nowhere", /ends at node gone, which is gone/, (d) => void (d.segments[0]!.a = "gone")],
  ["a label on nothing", /label i1 is on branch gone/, (d) => void (d.inlines[0]!.seg = "gone")],
  ["a table of nothing", /table tECU is of node gone/, (d) => void (findTable(d, "tECU")!.node = "gone")],
  [
    "a socket that holds nothing",
    /socket k1 holds node gone/,
    (d) => void (d.modules![0]!.sockets[0]!.node = "gone"),
  ],
  [
    "a connector in two sockets",
    /node nDASH is plugged in twice/,
    (d) => void (d.modules![0]!.sockets[1]!.node = "nDASH"),
  ],
  ["half a pair", /mate of nAUX does not answer/, (d) => void delete node(d, "nAUX2").mate],
  [
    "half a wire",
    /half a wire: <nECU>\.8 goes to <nPDM>\.3/,
    put("tECU", "8", { dest: "PDM", destPin: "3" }),
  ],
  [
    "a wire to no pin",
    /<nPDM>\.77, and there is no such pin/,
    put("tECU", "8", { dest: "PDM", destPin: "77" }),
  ],
  [
    "a wire to no connector",
    /goes to "GONE.*which is not on the drawing/,
    put("tECU", "8", { dest: "GONE", destPin: "1" }),
  ],
  ["a net that is not listed", /is on net GONE, which/, put("tECU", "8", { net: "GONE" })],
  ["a cable that is not listed", /is in cable GONE, which/, put("tECU", "8", { cable: "GONE" })],
  ["a contact that is not listed", /has contact GONE, which/, put("tECU", "8", { termination: "GONE" })],
  [
    "a housing that is not listed",
    /table tPDM has housing GONE/,
    (d) => void (findTable(d, "tPDM")!.housing = "GONE"),
  ],
  [
    "a fixed connector short of a pin",
    /has lost pin 6 of its/,
    (d) => void findTable(d, "tDASH")!.rows.pop(),
  ],
  [
    "a fixed connector with a pin of its own",
    /has pin 9, which a microfit-6 has not/,
    put("tDASH", "6", { cavity: "9" }),
  ],
  ["what the check of the app finds", /^check: /m, (d) => void (node(d, "nPDM").name = "ecu")],
])("sees %s", (_what, like, mutate) => {
  const doc = structuredClone(drawing("everything"));
  const before = problems(doc);
  mutate(doc);
  expect([...problems(doc)].filter((problem) => !before.has(problem)).join("\n")).toMatch(like);
});

it("finds nothing that points nowhere in the drawings it starts from", () => {
  for (const name of DRAWINGS) {
    expect(
      [...problems(drawing(name))].filter((p) => /which is gone/.test(p)),
      name,
    ).toEqual([]);
  }
});
