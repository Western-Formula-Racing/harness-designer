/** The drawings the bench works on, all made up here. */
import { setNetSize } from "@/core/filldefaults";
import { adoptNets } from "@/core/nets";
import { normalizeDoc } from "@/core/normalize";
import { sampleDoc } from "@/core/sample";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";
import { asStore, markRows } from "./marks";

type Row = {
  cav: string;
  net?: string;
  color?: string;
  size?: string;
  length?: string;
  to?: string;
  pin?: string;
  cable?: string;
  contact?: string;
  note?: string;
};

const HEAD = ["Cavity", "Net", "Colour", "Section", "Length", "To", "PIN", "Cable", "Termination", "Notes"];

const pinOut = (
  name: string,
  rows: readonly Row[],
  more: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `t${name}`,
  x: 0,
  y: 0,
  kind: "table",
  title: name,
  node: `n${name}`,
  head: [...HEAD],
  rows: rows.map((r) => [
    r.cav,
    r.net ?? "",
    r.color ?? "",
    r.size ?? "",
    r.length ?? "",
    r.to ?? "",
    r.pin ?? "",
    r.cable ?? "",
    r.contact ?? "",
    r.note ?? "",
  ]),
  ...more,
});

const plug = (
  name: string,
  x: number,
  y: number,
  more: Record<string, unknown> = {},
): Record<string, unknown> => ({
  id: `n${name}`,
  x,
  y,
  kind: "connector",
  name,
  style: "plug",
  refs: "",
  ...more,
});

const junction = (name: string, x: number, y: number): Record<string, unknown> => ({
  id: name,
  x,
  y,
  kind: "junction",
  name: "",
  style: "plug",
  refs: "",
});

const branch = (a: string, b: string, len: string): Record<string, unknown> => ({
  id: `s${a}${b}`,
  a,
  b,
  len,
  refs: "",
});

const settled = (input: unknown): HarnessDoc =>
  asStore(normalizeDoc({ lengthsMoved: true, meta: { date: "1 Jan" }, ...(input as object) }));

/**
 * Small, with one of everything: five connectors, one of them with fixed pins, a mated
 * pair, a splice, a CAN pair in a cable, a second wire in one pin, both catalogues
 * and a module with a connector in it.
 */
function everything(): HarnessDoc {
  return settled({
    nodes: [
      junction("J", 0, 0),
      junction("K", 400, 0),
      plug("ECU", -300, 0),
      plug("PDM", 0, 300),
      plug("DASH", 700, 0),
      plug("SENS", 400, 300),
      plug("AUX", 400, -300),
      plug("AUX2", 400, -380, { mate: "nAUX" }),
      plug("S1", 100, -200, { style: "splice" }),
    ].map((n) => (n["name"] === "AUX" ? { ...n, mate: "nAUX2" } : n)),
    segments: [
      branch("nECU", "J", "300 mm"),
      branch("nPDM", "J", "300 mm"),
      branch("J", "K", "400 mm"),
      branch("nDASH", "K", "300 mm"),
      branch("nSENS", "K", "300 mm"),
      branch("nAUX", "K", "300 mm"),
      branch("nS1", "J", "100 mm"),
    ],
    schematic: { ECU: { x: 40, y: 40 }, DASH: { x: 500, y: 40 } },
    inlines: [{ id: "i1", seg: "sJK", t: 0.5, text: "Bulkhead", color: "#e8942a" }],
    nets: [
      { name: "PWR", color: "red", join: "splice", type: "PWR_24V" },
      { name: "GND", color: "black", join: "daisy", order: ["ECU", "DASH"] },
      { name: "CAN_H", color: "yellow", join: "daisy" },
      { name: "CAN_L", color: "green", join: "daisy" },
      { name: "SIG", color: "", join: "separate", from: "ECU.5" },
    ],
    cables: [
      { name: "BUS", twisted: true, shielded: true, cores: 2, grounds: [{ end: "ECU", to: "ECU.6" }] },
      { name: "SPARE", twisted: false, shielded: false, cores: 3 },
    ],
    tables: [
      pinOut("ECU", [
        { cav: "1", net: "PWR", color: "red", to: "S1", contact: "socket 20" },
        { cav: "2", net: "GND", color: "black", to: "DASH", pin: "2", length: "900" },
        { cav: "3", net: "CAN_H", color: "yellow", to: "DASH", pin: "3", cable: "BUS" },
        { cav: "4", net: "CAN_L", color: "green", to: "DASH", pin: "4", cable: "BUS" },
        { cav: "5", net: "SIG", color: "blue", to: "SENS", pin: "1", length: "1000", note: "check" },
        { cav: "6" },
        { cav: "7", net: "SIG" },
        { cav: "8" },
      ]),
      pinOut(
        "PDM",
        [
          { cav: "1", net: "PWR", color: "red", to: "S1" },
          { cav: "2", net: "PWR", color: "red", to: "AUX", pin: "1" },
          { cav: "2", net: "PWR", color: "white", to: "SENS", pin: "2" },
          { cav: "3" },
          { cav: "4", net: "GND" },
        ],
        { housing: "BOX 5" },
      ),
      pinOut(
        "DASH",
        [
          { cav: "1", net: "PWR", color: "red", to: "S1" },
          { cav: "2", net: "GND", color: "black", to: "ECU", pin: "2", length: "900" },
          { cav: "3", net: "CAN_H", color: "yellow", to: "ECU", pin: "3", cable: "BUS" },
          { cav: "4", net: "CAN_L", color: "green", to: "ECU", pin: "4", cable: "BUS" },
          { cav: "5" },
          { cav: "6" },
        ],
        { connector: { type: "microfit-6" } },
      ),
      pinOut(
        "SENS",
        [
          { cav: "1", net: "SIG", color: "blue", to: "ECU", pin: "5", length: "1000" },
          { cav: "2", net: "PWR", color: "white", to: "PDM", pin: "2" },
          { cav: "3" },
        ],
        { connector: { type: "" } },
      ),
      pinOut(
        "AUX",
        [{ cav: "1", net: "PWR", color: "red", to: "PDM", pin: "2" }, { cav: "2" }, { cav: "3" }],
        { connector: { type: "microfit-1x3" } },
      ),
      pinOut(
        "AUX2",
        [
          { cav: "1", net: "PWR" },
          { cav: "2", net: "CAN_H" },
          { cav: "3", net: "CAN_L" },
        ],
        {
          connector: { type: "microfit-1x3m" },
        },
      ),
      {
        id: "tNotes",
        x: 0,
        y: 600,
        kind: "table",
        title: "Notes",
        head: ["No", "Note"],
        rows: [
          ["1", "Tape it"],
          ["2", "Test it"],
        ],
      },
      {
        id: "tHousings",
        x: 0,
        y: 700,
        kind: "housings",
        title: "Housings",
        head: [],
        rows: [
          ["BOX 5", "5"],
          ["BOX 9", "9"],
        ],
        symbols: {},
      },
      {
        id: "tContacts",
        x: 0,
        y: 800,
        kind: "terminations",
        title: "Terminations",
        head: [],
        rows: [
          ["socket 20", "S20"],
          ["pin 20", "P20"],
        ],
      },
      { id: "tTitle", x: 0, y: 900, kind: "title", rows: [] },
    ],
    modules: [
      {
        id: "m1",
        x: 760,
        y: -200,
        name: "Cluster",
        partNumber: "",
        revision: "",
        maker: "",
        notes: "",
        sockets: [
          {
            id: "k1",
            name: "J1",
            type: "microfit-6",
            node: "nDASH",
            pins: ["1", "2", "3", "4", "5", "6"].map((pin) => ({
              pin,
              net: pin === "1" ? "PWR" : pin === "5" ? "SIG" : "",
            })),
          },
          {
            id: "k2",
            name: "J2",
            type: "",
            pins: [
              { pin: "1", net: "" },
              { pin: "2", net: "GND" },
            ],
          },
        ],
      },
    ],
  });
}

/** Two connectors on one CAN trunk with a third beside it, a splice of the bus and one of a wire to all three already made, and the scale on. */
function bus(): HarnessDoc {
  return settled({
    scale: { on: true, mmPerSquare: 20 },
    defaults: { color: "white", size: "0.5" },
    wireUnit: "mm2",
    nodes: [
      junction("J", 0, 0),
      junction("K", 300, 0),
      plug("A", -300, 0),
      plug("B", 600, 0),
      plug("C", 0, 300),
      plug("D", 300, 300),
      plug("CS1", 300, -100, { style: "cansplice" }),
      plug("WS1", 0, -100, { style: "wiresplice" }),
    ],
    segments: [
      branch("nA", "J", "300 mm"),
      branch("J", "K", "300 mm"),
      branch("nB", "K", "300 mm"),
      branch("nC", "J", "200 mm"),
      branch("nD", "K", "200 mm"),
      branch("nCS1", "K", "0 mm"),
      branch("nWS1", "J", "0 mm"),
    ],
    nets: [
      { name: "CAN_H", color: "yellow", join: "daisy" },
      { name: "CAN_L", color: "green", join: "daisy" },
      { name: "PWR", color: "red", join: "splice" },
    ],
    cables: [
      { name: "C-A", twisted: true, shielded: false, cores: 2 },
      { name: "C-B", twisted: true, shielded: false, cores: 2 },
    ],
    tables: [
      pinOut("A", [
        { cav: "1", net: "CAN_H", color: "yellow", to: "CS1", pin: "H", cable: "C-A" },
        { cav: "2", net: "CAN_L", color: "green", to: "CS1", pin: "L", cable: "C-A" },
        { cav: "3" },
        { cav: "4", net: "PWR", color: "red", to: "WS1", pin: "1" },
      ]),
      pinOut("B", [
        { cav: "1", net: "CAN_H", color: "yellow", to: "CS1", pin: "H", cable: "C-B" },
        { cav: "2", net: "CAN_L", color: "green", to: "CS1", pin: "L", cable: "C-B" },
        { cav: "3" },
        { cav: "4", net: "PWR", color: "red", to: "WS1", pin: "1" },
      ]),
      pinOut("C", [
        { cav: "1", net: "CAN_H" },
        { cav: "2", net: "CAN_L" },
        { cav: "3" },
        { cav: "4", net: "PWR", color: "red", to: "WS1", pin: "1" },
      ]),
      pinOut("D", [{ cav: "1" }, { cav: "2" }, { cav: "3" }], { connector: { type: "microfit-1x3" } }),
      pinOut(
        "CS1",
        [
          { cav: "H", net: "CAN_H", color: "yellow", to: "A", pin: "1", cable: "C-A" },
          { cav: "H", net: "CAN_H", color: "yellow", to: "B", pin: "1", cable: "C-B" },
          { cav: "L", net: "CAN_L", color: "green", to: "A", pin: "2", cable: "C-A" },
          { cav: "L", net: "CAN_L", color: "green", to: "B", pin: "2", cable: "C-B" },
        ],
        { collapsed: { x: 60, y: -120 } },
      ),
      pinOut(
        "WS1",
        ["A", "B", "C"].map((to) => ({ cav: "1", net: "PWR", color: "red", to, pin: "4" })),
        { collapsed: { x: -60, y: -120 } },
      ),
    ],
  });
}

/** As drawings were written years ago: `C2.1` in one column, names and nets there twice, a table with no connector. */
function old(): HarnessDoc {
  const head = ["PIN", "Dest", "Function", "Colour", "Section (mm²)", "Wire type"];
  const doc = settled({
    nodes: [
      plug("C1", 0, 0),
      plug("C2", 300, 0),
      plug("C2", 300, 200),
      plug("", 100, 200),
      plug("R1", 0, 200, { style: "ring" }),
    ].map((n, i) => ({ ...n, id: `o${i}` })),
    segments: [
      { id: "s1", a: "o0", b: "o1", len: "500" },
      { id: "s2", a: "o0", b: "o2", len: "" },
    ],
    nets: [
      { name: "12V", color: "red" },
      { name: "GND", color: "" },
    ],
    tables: [
      {
        id: "t1",
        x: 0,
        y: 0,
        kind: "table",
        title: "C1",
        node: "o0",
        head,
        rows: [
          ["1", "C2.1", "Supply", "red", "1.5", "TXL"],
          ["2", "R1", "Ground", "black", "1.5", ""],
          ["3", "—", "", "", "", ""],
          ["4", "C9.1", "Lost", "blue", "", ""],
        ],
      },
      {
        id: "t2",
        x: 300,
        y: 0,
        kind: "table",
        title: "C2 engine side",
        head,
        rows: [
          ["1", "C1.1", "Supply", "red", "1.5", "TXL"],
          ["2", "", "", "", "", ""],
          ["2", "", "", "", "", ""],
        ],
      },
      {
        id: "t3",
        x: 600,
        y: 0,
        kind: "table",
        title: "Loose",
        head,
        rows: [
          ["1", "", "", "", "", ""],
          ["2", "", "", "", "", ""],
        ],
      },
      {
        id: "t4",
        x: 600,
        y: 300,
        kind: "table",
        title: "Loose",
        head: ["Item", "Qty"],
        rows: [
          ["Tape", "2"],
          ["Tape", "2"],
          ["Boot", "1"],
        ],
      },
    ],
  });
  // no file can be opened with these any more, and one that is open may still have them
  doc.nets!.push({ name: "12V", color: "orange", join: "splice" });
  doc.cables = [
    { name: "X", twisted: false, shielded: false, cores: 0 },
    { name: "X", twisted: true, shielded: false, cores: 2 },
  ];
  return asStore(doc);
}

/** Half done: a wire written at one end only, nets and cables written down and never listed, sizes of all sorts. */
function untidy(): HarnessDoc {
  const doc = settled({
    nodes: [junction("J", 0, 0), plug("A", -300, 0), plug("B", 300, 0), plug("C", 0, 300)],
    segments: [branch("nA", "J", "300 mm"), branch("nB", "J", "300 mm"), branch("nC", "J", "")],
    defaults: { color: "", size: "1.5" },
    tables: [
      pinOut("A", [
        { cav: "1", net: "PWR", color: "red", size: "4", to: "B", pin: "1", cable: "MAIN" },
        { cav: "2", net: "GND", color: "black", to: "B", pin: "2", cable: "MAIN" },
        { cav: "3", to: "C", pin: "1", length: "600" },
      ]),
      pinOut("B", [{ cav: "1", net: "PWR" }, { cav: "2" }, { cav: "3" }]),
      pinOut("C", [{ cav: "1" }, { cav: "2", net: "PWR", size: "2.5" }]),
    ],
  });
  return doc;
}

/** Many connectors round one trunk, every second pin wired to the next connector. */
function many(connectors: number, pins: number): HarnessDoc {
  const names = Array.from({ length: connectors }, (_, i) => `C${i + 1}`);
  const colours = ["red", "blue", "green", "white", "brown", "violet"];
  const doc = settled({
    nodes: names.flatMap((name, i) => [
      junction(`J${i}`, i * 200, 0),
      plug(name, i * 200, i % 2 ? 300 : -300),
    ]),
    segments: names.flatMap((name, i) => [
      branch(`n${name}`, `J${i}`, "200 mm"),
      ...(i ? [branch(`J${i - 1}`, `J${i}`, "150 mm")] : []),
    ]),
    nets: [
      { name: "PWR", color: "red", join: "separate" },
      { name: "GND", color: "black", join: "daisy" },
    ],
    tables: names.map((name, i) =>
      pinOut(
        name,
        Array.from({ length: pins }, (_, p) => {
          // odd pins go on to the next connector and even ones come from the one before
          const out = p % 4 === 0 ? i + 1 : p % 4 === 1 ? i - 1 : -1;
          const there = names[out];
          const other = p % 4 === 0 ? p + 2 : p;
          return {
            cav: String(p + 1),
            ...(there ? { to: there, pin: String(other), color: colours[Math.floor(p / 4) % 6]! } : {}),
          };
        }),
      ),
    ),
  });
  return doc;
}

/** With and without marks on the rows: a mark helps the bench, and could help the program under test as well. */
const marked = (doc: HarnessDoc): HarnessDoc => {
  let n = 0;
  markRows(doc, () => `~${++n}`);
  return asStore(doc);
};

export type DrawingName = keyof typeof MAKERS;

const MAKERS = {
  everything: () => marked(everything()),
  "everything, no marks": everything,
  bus: () => marked(bus()),
  untidy: () => marked(untidy()),
  "untidy, with nets": () => {
    const doc = untidy();
    adoptNets(doc);
    setNetSize(doc, "PWR", "2.5");
    return marked(asStore(doc));
  },
  old: () => marked(old()),
  "old, no marks": old,
  sample: () => marked(normalizeDoc({ ...sampleDoc(t), lengthsMoved: true })),
  "sample, no marks": () => asStore(normalizeDoc({ ...sampleDoc(t), lengthsMoved: true })),
  medium: () => marked(many(10, 12)),
  large: () => marked(many(60, 40)),
};

export const DRAWINGS = Object.keys(MAKERS) as DrawingName[];

const ready = new Map<DrawingName, string>();

/** A drawing by name, each time a new copy. */
export function drawing(name: DrawingName): HarnessDoc {
  let json = ready.get(name);
  if (!json) ready.set(name, (json = JSON.stringify(MAKERS[name]())));
  return JSON.parse(json) as HarnessDoc;
}
