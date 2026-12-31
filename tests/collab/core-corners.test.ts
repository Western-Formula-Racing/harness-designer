/**
 * Two people in different corners of a drawing do not get in each other's way.
 * Turning an edit down is always safe, so nothing else notices when it is done
 * for no reason, and people would only find it tiresome.
 */
import { expect, it } from "vitest";
import { addCable, setWireCable } from "@/core/cables";
import { writeCell } from "@/core/celledit";
import {
  addInline,
  connectNodes,
  mateConnectors,
  moveNode,
  renameNode,
  spliceNode,
  splitSegment,
} from "@/core/graphedit";
import { plugIn, setPin } from "@/core/modules";
import { movePin } from "@/core/movepin";
import { addNet, adoptNets, assignNet, findNet } from "@/core/nets";
import { normalizeDoc } from "@/core/normalize";
import { connectEnds, deleteFromSheet, disconnectWire } from "@/core/rewire";
import { addTableRow } from "@/core/tableops";
import type { HarnessDoc } from "@/core/types";
import { connector } from "./core-drawings";
import { Project, quiet, Someone } from "./core-people";

type Doing = (doc: HarnessDoc) => unknown;

const [FUNCTION, NET, COLOUR, LENGTH, TO] = [1, 2, 3, 7, 8];
/** Four connectors, a splice, two nets, a cable and a module for each of two people, on one bundle. */
const CORNERS = [0, 1];

function start(): HarnessDoc {
  const parts = Array.from({ length: 8 }, (_, i) => {
    const [corner, other] = [Math.floor(i / 4), i % 2 ? i : i + 2];
    return connector(
      `C${i + 1}`,
      8,
      {
        1: { To: `C${other}`, PIN: "1", Net: `N${Math.floor(i / 2)}` },
        2: { To: `S${corner}`, Net: `G${corner}` },
      },
      i,
    );
  });
  const doc = normalizeDoc({
    lengthsMoved: true,
    wireUnit: "mm2",
    nodes: [
      ...parts.map((part) => part.node),
      ...parts.map((_, i) => ({ id: `j${i}`, x: i * 200, y: 150, kind: "junction" })),
      ...CORNERS.map((k) => ({
        id: `nS${k}`,
        x: k * 800,
        y: 100,
        kind: "connector",
        name: `S${k}`,
        style: "splice",
      })),
    ],
    segments: [
      ...parts.map((part, i) => ({ id: `s${i}`, a: part.node.id, b: `j${i}`, len: "100 mm" })),
      ...parts.slice(1).map((_, i) => ({ id: `b${i}`, a: `j${i}`, b: `j${i + 1}`, len: "200 mm" })),
      ...CORNERS.map((k) => ({ id: `sS${k}`, a: `nS${k}`, b: `j${k * 4}`, len: "10 mm" })),
    ],
    inlines: [],
    tables: parts.map((part) => part.table),
    nets: [
      ...[0, 1, 2, 3].map((i) => ({ name: `N${i}`, color: "RD", join: "daisy" })),
      ...CORNERS.map((k) => ({ name: `G${k}`, color: "BK", join: "splice" })),
    ],
    cables: CORNERS.map((k) => ({ name: `W${k}`, twisted: true, shielded: false, cores: 2 })),
    modules: CORNERS.map((k) => ({
      id: `m${k}`,
      x: 3000 + k * 300,
      y: 0,
      name: `ECU${k}`,
      sockets: [{ id: "k", name: "J", type: "", pins: [{ pin: "1", net: `N${k * 2}` }] }],
    })),
  });
  adoptNets(doc);
  return doc;
}

/** What people do all day, in one of the corners. */
function everyday(corner: number): [string, Doing][] {
  const at = (n: number): string => `C${4 * corner + n}`;
  const node = (d: HarnessDoc, n: number) => d.nodes.find(({ id }) => id === `n${at(n)}`)!;
  const branch = (d: HarnessDoc) => d.segments.find(({ id }) => id === `s${4 * corner}`)!;
  const own = `N${2 * corner}`;
  return [
    ["types what a pin does", (d) => writeCell(d, `t${at(1)}`, 4, FUNCTION, "fan")],
    ["types a colour", (d) => writeCell(d, `t${at(1)}`, 0, COLOUR, "GN")],
    ["types a length", (d) => writeCell(d, `t${at(1)}`, 0, LENGTH, "300")],
    ["types a net", (d) => writeCell(d, `t${at(1)}`, 5, NET, own)],
    ["types a new net", (d) => writeCell(d, `t${at(1)}`, 5, NET, `NEW${corner}`)],
    ["types where a wire goes", (d) => writeCell(d, `t${at(1)}`, 5, TO, `${at(3)}.6`)],
    ["picks a net", (d) => assignNet(d, `t${at(2)}`, 6, own)],
    ["connects two pins", (d) => connectEnds(d, `${at(1)}.4`, `${at(3)}.5`)],
    ["takes a wire out", (d) => disconnectWire(d, [`${at(1)}.1`, `${at(2)}.1`])],
    ["moves a pin", (d) => movePin(d, `t${at(1)}`, "1", "7")],
    ["renames a connector", (d) => renameNode(d, node(d, 1), `X${corner}`)],
    ["colours a net", (d) => (findNet(d, own)!.color = "YE")],
    ["adds a net", (d) => addNet(d, `FRESH${corner}`)],
    ["changes a cable", (d) => (d.cables![corner]!.cores = 5)],
    ["adds a cable", (d) => addCable(d, `CC${corner}`)],
    ["puts a wire in a cable", (d) => setWireCable(d, [`${at(1)}.1`, `${at(2)}.1`], `W${corner}`)],
    [
      "changes a pin of a module",
      (d) => setPin(d.modules![corner]!.sockets[0]!.pins[0]!, { net: `G${corner}` }),
    ],
    ["plugs a connector in", (d) => plugIn(d, `n${at(1)}`, `m${corner}`, "k")],
    ["makes a splice of a connector", (d) => spliceNode(d, `n${at(1)}`)],
    ["mates two connectors", (d) => mateConnectors(d, `n${at(1)}`, `n${at(3)}`)],
    ["cuts a branch in two", (d) => splitSegment(d, branch(d), 0.5)],
    ["types the length of a branch", (d) => (branch(d).len = "700 mm")],
    ["draws a branch", (d) => connectNodes(d, `n${at(1)}`, `n${at(2)}`)],
    ["puts a label on", (d) => addInline(d, `s${4 * corner}`, 0.5, "tape")],
    ["drags a connector", (d) => moveNode(d, `n${at(1)}`, { x: 10 + 800 * corner, y: 40 })],
    ["adds a row", (d) => addTableRow(d, `t${at(1)}`)],
    ["deletes a connector", (d) => deleteFromSheet(d, "node", `n${at(1)}`)],
    ["changes a heading", (d) => (d.tables[4 * corner]!.head![COLOUR] = "Color")],
  ];
}

it("lets both in, whether the edits cross on their way or one was open when the other arrived", () => {
  // each with a third of the others, which comes to every kind of thing; ALL=1 for all of them
  const all = !!process.env["ALL"];
  const refused: string[] = [];
  everyday(0).forEach(([first, one], i) => {
    everyday(1).forEach(([then, other], j) => {
      // the two splices would get the same free name
      if ((!all && (i + j) % 3) || first === then) return;
      for (const held of [false, true]) {
        const project = new Project(start());
        const [ada, bo] = [new Someone(project, "Ada"), new Someone(project, "Bo")];
        const since = bo.live.moment;
        ada.do((d) => void one(d));
        if (held) quiet(project);
        const outcome = bo.do((d) => void other(d), { since });
        quiet(project);
        if (!outcome.ok || ada.refusals.length || bo.refusals.length)
          refused.push(`${then}, ${held ? "begun before" : "while"} somebody ${first}`);
      }
    });
  });
  expect(refused).toEqual([]);
}, 60_000);
