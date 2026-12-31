/** Drawings made up for the tests of live editing. */
import { catalogTable, notesTable } from "@/core/factories";
import { normalizeDoc } from "@/core/normalize";
import { adoptNets } from "@/core/nets";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";

export const HEAD = [
  "Cavity",
  "Function",
  "Net",
  "Colour",
  "Section",
  "Termination",
  "Cable",
  "Length",
  "To",
  "PIN",
];

type Pin = Partial<Record<(typeof HEAD)[number], string>>;

/** A connector with its table: the pins are numbered, and what is said of them is by heading. */
export function connector(name: string, count: number, said: Record<number, Pin> = {}, at = 0) {
  return {
    node: { id: `n${name}`, x: at * 200, y: 0, kind: "connector", name, style: "plug" },
    table: {
      id: `t${name}`,
      x: at * 200,
      y: 300,
      kind: "table",
      title: name,
      node: `n${name}`,
      head: HEAD,
      rows: Array.from({ length: count }, (_, i) =>
        HEAD.map((heading) => (heading === "Cavity" ? String(i + 1) : (said[i + 1]?.[heading] ?? ""))),
      ),
    },
  };
}

/**
 * Six connectors of six pins on one bundle, with two wires, a splice, nets, a
 * cable, a mated pair, a module, terminations and a table of notes.
 */
export function workshop(): HarnessDoc {
  const parts = [
    connector("C1", 6, { 1: { To: "C2", PIN: "1", Net: "5V" }, 2: { To: "S1", Net: "GND" } }, 0),
    connector("C2", 6, { 1: { To: "C1", PIN: "1", Net: "5V" }, 2: { To: "S1", Net: "GND" } }, 1),
    connector("C3", 6, { 6: { Function: "spare" } }, 2),
    connector("C4", 6, { 1: { To: "C5", PIN: "1", Cable: "W1" } }, 3),
    connector("C5", 6, { 1: { To: "C4", PIN: "1", Cable: "W1" } }, 4),
    connector("C6", 6, { 1: { Termination: "T-pin" } }, 5),
  ];
  const nodes = [
    ...parts.map((part) => part.node),
    { id: "nS1", x: 500, y: 100, kind: "connector", name: "S1", style: "splice" },
    ...parts.map((_, i) => ({ id: `j${i}`, x: i * 200, y: 150, kind: "junction" })),
  ];
  const terminations = catalogTable(t, "terminations", 0, 900);
  terminations.id = "tT";
  const width = terminations.head!.length;
  terminations.rows = ["T-pin", "T-soc"].map((name) => [name, ...new Array<string>(width - 1).fill("")]);
  const notes = notesTable(t, 600, 900);
  notes.id = "tN";
  const doc = normalizeDoc({
    lengthsMoved: true,
    wireUnit: "mm2",
    nodes,
    segments: [
      ...parts.map((part, i) => ({ id: `s${i}`, a: part.node.id, b: `j${i}`, len: "100 mm" })),
      ...parts.slice(1).map((_, i) => ({ id: `b${i}`, a: `j${i}`, b: `j${i + 1}`, len: "200 mm" })),
      { id: "sS", a: "nS1", b: "j2", len: "10 mm" },
    ],
    inlines: [{ id: "i1", seg: "b1", t: 0.5, text: "tape", color: "#e8942a" }],
    tables: [...parts.map((part) => part.table), terminations, notes],
    nets: [
      { name: "5V", color: "RD", join: "splice" },
      { name: "GND", color: "BK", join: "splice" },
      { name: "SIG", color: "", join: "daisy" },
    ],
    cables: [{ name: "W1", twisted: true, shielded: false, cores: 2 }],
    modules: [
      {
        id: "m1",
        x: 1500,
        y: 0,
        name: "ECU",
        sockets: [
          { id: "k1", name: "J1", type: "", pins: [{ pin: "1", net: "5V" }] },
          { id: "k2", name: "J2", type: "", pins: [{ pin: "1", net: "" }] },
        ],
      },
    ],
  });
  adoptNets(doc);
  return doc;
}

/** A drawing of `tables` connectors with `rows` pins each, most of them wired, coloured and on a net. */
export function large(tables = 60, rows = 40): HarnessDoc {
  const parts = Array.from({ length: tables }, (_, i) => {
    const other = i % 2 ? i - 1 : i + 1;
    const said: Record<number, Pin> = {};
    for (let pin = 1; pin <= rows; pin++) {
      if (other >= tables || pin % 10 === 0) continue;
      const spliced = pin === 1;
      said[pin] = {
        Function: `signal ${pin}`,
        Net: spliced ? "GND" : `N${Math.min(i, other)}-${pin}`,
        Colour: spliced ? "BK" : "RD/WH",
        Section: "0.5",
        To: spliced ? "S1" : `K${other}`,
        PIN: spliced ? "" : String(pin),
      };
    }
    return connector(`K${i}`, rows, said, i);
  });
  const doc = normalizeDoc({
    lengthsMoved: true,
    wireUnit: "mm2",
    nodes: [
      ...parts.map((part) => part.node),
      ...parts.map((_, i) => ({ id: `j${i}`, x: i * 200, y: 150, kind: "junction" })),
      { id: "nS1", x: 100, y: 400, kind: "connector", name: "S1", style: "splice" },
    ],
    segments: [
      ...parts.map((part, i) => ({ id: `s${i}`, a: part.node.id, b: `j${i}`, len: "100 mm" })),
      ...parts.slice(1).map((_, i) => ({ id: `b${i}`, a: `j${i}`, b: `j${i + 1}`, len: "200 mm" })),
      { id: "sS", a: "nS1", b: "j0", len: "10 mm" },
    ],
    tables: parts.map((part) => part.table),
  });
  adoptNets(doc);
  return doc;
}
