import { HDP20 } from "./hdp20";
import type { TableConnector } from "./types";

/**
 * The connectors a cavity table can be set to: which pins each has, what they
 * are called, and where they sit in its face.
 *
 * Everything here is data. A connector is added by adding an entry to `TYPES`;
 * nothing else in the program knows any of them by name.
 *
 * **Every face is seen from the wire side**, where the wires go in, because that
 * is the side in front of whoever is crimping and inserting them. The two halves
 * of a connector seen that way are mirror images of each other, so one of the
 * two is written down and the other worked out from it.
 *
 * Positions come from the makers' drawings and never from memory: a pin drawn in
 * the wrong place is a harness wired wrong. The units are whatever the drawing
 * used, since a face is scaled to the table it is shown in.
 */

export interface FacePin {
  label: string;
  x: number;
  y: number;
  r: number;
}

/** One line of the drawing. `shell` is filled as the body, `detail` only drawn. */
export interface FaceShape {
  d: string;
  part: "shell" | "detail";
  /** the colour of a housing that is known by it, such as a red Powerpole */
  tint?: string;
}

export interface Face {
  shapes: readonly FaceShape[];
  pins: readonly FacePin[];
  box: { x: number; y: number; w: number; h: number };
}

/** Which half of a connector a type is, as its series calls it. */
export type Half = "plug" | "receptacle" | "female" | "male" | "sockets" | "pins";

export interface ConnectorType {
  /** kept in the drawings: never changed once it has been used */
  id: string;
  /** what the connector is called, the same in every language */
  name: string;
  half?: Half;
  /** the way it is keyed, where the same connector is made with several */
  key?: string;
  /** what to order */
  part: string;
  /** its maker, and with an arrow the part it plugs into */
  also?: string;
  /** the type that plugs into it, where that is one of these too */
  mates?: string;
  /** message key of something to know when wiring it */
  note?: string;
  /** the colour of wire a cavity is meant for, where it is called after one */
  wires?: Readonly<Record<string, string>>;
  /** cavities, in the order their rows are listed */
  labels: readonly string[];
  face: Face;
}

/* ============================ drawing ============================ */

const n = (v: number): number => Math.round(v * 1000) / 1000;

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const [x2, y2] = [n(x + w), n(y + h)];
  return (
    `M${n(x + r)},${n(y)}H${n(x2 - r)}A${r},${r} 0 0 1 ${x2},${n(y + r)}V${n(y2 - r)}` +
    `A${r},${r} 0 0 1 ${n(x2 - r)},${y2}H${n(x + r)}A${r},${r} 0 0 1 ${n(x)},${n(y2 - r)}V${n(y + r)}` +
    `A${r},${r} 0 0 1 ${n(x + r)},${n(y)}Z`
  );
}

const circle = (x: number, y: number, r: number): string =>
  `M${n(x - r)},${n(y)}A${r},${r} 0 1 0 ${n(x + r)},${n(y)}A${r},${r} 0 1 0 ${n(x - r)},${n(y)}Z`;

/** A body centred on the origin. */
const body = (w: number, h: number, r: number): FaceShape => ({
  d: roundRect(-w / 2, -h / 2, w, h, r),
  part: "shell",
});

const shell = (d: string): FaceShape => ({ d, part: "shell" });
const detail = (d: string): FaceShape => ({ d, part: "detail" });

/**
 * A row of contacts, evenly spaced and centred on `cx`, from left to right.
 * `labels` is written the way a drawing reads: "1 2 3".
 */
function row(labels: string, y: number, pitch: number, r: number, cx = 0): FacePin[] {
  const names = labels.split(" ");
  return names.map((label, i) => ({ label, x: n(cx + (i - (names.length - 1) / 2) * pitch), y, r }));
}

const mirrored = (pins: readonly FacePin[]): FacePin[] => pins.map((p) => ({ ...p, x: -p.x + 0 }));

/** `1` to `count`, as rows list them whatever order the face has them in. */
const numbered = (count: number): string[] => Array.from({ length: count }, (_, i) => String(i + 1));

const box = (x: number, y: number, w: number, h: number): Face["box"] => ({ x, y, w, h });

/* ============================ Deutsch DTM ============================ */

/**
 * Drawn from the pin-out drawings "rear view of connector", which agree with the
 * Deutsch DT manual for the receptacles. The plug holds sockets, the receptacle pins.
 */
interface Dtm {
  size: number;
  w: number;
  h: number;
  corner: number;
  /** the latch is on top of the small ones and at both sides of the 8 and the 12 */
  sideLatch: boolean;
  /** contacts of the plug, from the wire side */
  pins: FacePin[];
}

const DTM: readonly Dtm[] = [
  { size: 2, w: 248, h: 170, corner: 24, sideLatch: false, pins: row("1 2", 0, 114, 26) },
  { size: 3, w: 324, h: 170, corner: 24, sideLatch: false, pins: row("1 2 3", 0, 98, 26) },
  {
    size: 4,
    w: 230,
    h: 180,
    corner: 50,
    sideLatch: false,
    pins: [...row("4 1", -29, 100, 24), ...row("3 2", 29, 100, 24)],
  },
  {
    size: 6,
    w: 198,
    h: 216,
    corner: 34,
    sideLatch: false,
    pins: [...row("6 1", -56, 86, 24), ...row("5 2", 0, 86, 24), ...row("4 3", 56, 86, 24)],
  },
  {
    size: 8,
    w: 288,
    h: 210,
    corner: 40,
    sideLatch: true,
    pins: [...row("1 2 3 4", -49, 56, 24), ...row("8 7 6 5", 49, 56, 24)],
  },
  {
    size: 12,
    w: 400,
    h: 210,
    corner: 40,
    sideLatch: true,
    pins: [...row("1 2 3 4 5 6", -49, 56, 24), ...row("12 11 10 9 8 7", 49, 56, 24)],
  },
];

const DTM_KEYS = ["A", "B", "C", "D"] as const;

function dtmFace(dtm: Dtm, plug: boolean): Face {
  const { w, h, corner } = dtm;
  const shapes = [body(w, h, corner)];
  const latchW = dtm.sideLatch ? 46 : 112;
  if (dtm.sideLatch) {
    for (const side of [-1, 1]) {
      const x = side < 0 ? -w / 2 - latchW : w / 2;
      shapes.unshift(shell(roundRect(x, -46, latchW, 92, 8)));
      // the plug's latch is a lever with a bar to press, the receptacle's a plain tab
      if (plug) shapes.push(detail(`M${side * (w / 2 + latchW - 14)},-26V26`));
    }
  } else {
    shapes.unshift(shell(roundRect(-latchW / 2, -h / 2 - 46, latchW, 54, 8)));
    if (plug) shapes.push(detail(`M-30,${-h / 2 - 32}H30`));
  }
  const across = dtm.sideLatch ? w + latchW * 2 : w;
  const top = dtm.sideLatch ? -h / 2 : -h / 2 - 46;
  return {
    shapes,
    pins: plug ? dtm.pins : mirrored(dtm.pins),
    box: box(-across / 2, top, across, h / 2 - top),
  };
}

const dtmTypes = DTM.flatMap((dtm) =>
  (dtm.sideLatch ? DTM_KEYS : [undefined]).flatMap((key) => {
    const { size } = dtm;
    const id = (half: "s" | "p"): string => `dtm-${size}${half}${key ? `-${key.toLowerCase()}` : ""}`;
    const part = (body: string, contact: string): string =>
      `${body}-${key ? String(size).padStart(2, "0") : size}${contact}${key ?? ""}`;
    const common = { name: `DTM ${size}`, ...(key ? { key } : {}), also: "Deutsch", labels: numbered(size) };
    return [
      {
        ...common,
        id: id("s"),
        half: "plug",
        part: part("DTM06", "S"),
        mates: id("p"),
        face: dtmFace(dtm, true),
      },
      {
        ...common,
        id: id("p"),
        half: "receptacle",
        part: part("DTM04", "P"),
        mates: id("s"),
        face: dtmFace(dtm, false),
      },
    ] satisfies ConnectorType[];
  }),
);

/* ============================ TE Superseal 1.0 ============================ */

/** The two connectors that plug into the header 6437288-3: wire side, latch on top, from the Ecumaster EMU PRO pin-out. */
function superseal(rows: readonly [string, string, string, string]): Face {
  const pitch = 3;
  const long = (rows[0].split(" ").length - 1) * pitch;
  const w = long + 9;
  const h = 17.5;
  return {
    shapes: [
      shell(roundRect(-6, -h / 2 - 3.4, 12, 5, 0.8)),
      shell(roundRect(-3.6, h / 2 - 1, 7.2, 3, 0.6)),
      body(w, h, 3.4),
      detail(`M-4,${-h / 2 - 1.6}H4`),
      detail(roundRect(-long / 2 - 2.2, -7.2, long + 4.4, 14.4, 1.2)),
    ],
    pins: rows.flatMap((labels, i) => row(labels, n(-5.1 + i * 3.4), pitch, 1.3)),
    box: box(-w / 2, -h / 2 - 3.4, w, h + 5.4),
  };
}

const span = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i)).join(" ");

const supersealTypes: ConnectorType[] = [
  {
    id: "superseal-26",
    name: "Superseal 1.0, 26",
    part: "TE 3-1437290-7",
    also: "AMP ↔ 6437288-3",
    labels: numbered(26),
    face: superseal([span(1, 7), span(8, 13), span(14, 19), span(20, 26)]),
  },
  {
    id: "superseal-34",
    name: "Superseal 1.0, 34",
    part: "TE 4-1437290-0",
    also: "AMP ↔ 6437288-3",
    labels: numbered(34),
    face: superseal([span(1, 9), span(10, 17), span(18, 25), span(26, 34)]),
  },
];

/* ============================ Molex ============================ */

/**
 * Micro-Fit 3.0 and Ultra-Fit: a crimp housing with a latch, its male half for
 * joining two harnesses, and the headers of a board that take the first. Drawn
 * with the latch on top.
 *
 * The two series are numbered differently, so neither can be worked out from the
 * other. From the wire side of the housing with sockets, circuit 1 is
 * - in Micro-Fit, on the right of the row **away** from the latch, with the
 *   second row starting over it (drawings 43025 and 43645, which show the mating
 *   side; the row ends are numbered in assembly drawing 214756, which says so);
 * - in Ultra-Fit, on the left of the row **by** the latch, with the second row
 *   starting under it (drawings 172258 and 172256, which show both sides).
 */
interface Fit {
  id: string;
  name: string;
  /** distance between columns, and between the two rows */
  pitch: number;
  rows: number;
  /** what the body adds to its columns, and how tall it is with one row and with two */
  end: number;
  h: readonly [one: number, two: number];
  r: number;
  /** width and rise of the latch, and of what it hooks on to on the male half */
  latch: readonly [number, number];
  keeper: readonly [number, number];
  /** the contacts in rows from the latch down, seen from the wire side of the housing with sockets */
  grid: (columns: number, dual: boolean) => string[];
  sizes: { one: readonly number[]; two: readonly number[] };
  parts: (circuits: string, dual: boolean) => { female: string; male: string; headers: string[] };
  note?: string;
}

const range = (from: number, to: number, step = 1): number[] =>
  Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const reversed = (labels: string): string => labels.split(" ").reverse().join(" ");

const FITS: readonly Fit[] = [
  {
    id: "microfit",
    name: "Micro-Fit 3.0",
    pitch: 3,
    rows: 3,
    end: 0.85,
    h: [3.86, 6.85],
    r: 1.25,
    latch: [3.86, 2.4],
    keeper: [1.4, 1.4],
    grid: (c, dual) => (dual ? [reversed(span(c + 1, 2 * c)), reversed(span(1, c))] : [reversed(span(1, c))]),
    sizes: { one: range(2, 12), two: range(2, 24, 2) },
    parts: (nn, dual) => {
      const [female, male, header] = dual ? ["43025", "43020", "43045"] : ["43645", "43640", "43650"];
      // right angle and upright, each in tin and in the two thicknesses of gold
      const styles = ["00", dual ? "12" : "15", "01", "02", ...(dual ? ["13", "14"] : ["16", "17"])];
      return {
        female: `${female}-${nn}00`,
        male: `${male}-${nn}01 / ${male}-${nn}00`,
        headers: styles.map((style) => `${header}-${nn}${style}`),
      };
    },
  },
  {
    id: "ultrafit",
    name: "Ultra-Fit",
    pitch: 3.5,
    rows: 4.6,
    end: 1,
    h: [5.5, 10.1],
    r: 1.45,
    latch: [8, 2.4],
    keeper: [7.8, 1.6],
    grid: (c, dual) => (dual ? [span(1, c), span(c + 1, 2 * c)] : [span(1, c)]),
    sizes: { one: range(2, 8), two: range(4, 16, 2) },
    parts: (nn, dual) => {
      const [female, male] = dual ? ["172258", "216945"] : ["172256", "202569"];
      // the first digit is the colour, and which one it is changes from series to series
      const headers: [string, string][] = dual
        ? [
            ["172298", "123478"],
            ["172299", "12"],
            ["172316", "34"],
          ]
        : [
            ["172287", "12"],
            ["172286", "12"],
            ["172310", "34"],
          ];
      return {
        female: `${female}-31${nn} / ${female}-41${nn}`,
        male: `${male}-30${nn} / ${male}-40${nn}`,
        headers: headers.flatMap(([series, colours]) =>
          ["1", "2", "3"].flatMap((plating) => [...colours].map((c) => `${series}-${c}${plating}${nn}`)),
        ),
      };
    },
    note: "connector.note.ultrafit",
  },
];

/** The parts of a board that are headers of the types below, bare of dashes, with the type that plugs into each. */
export const BOARD_HEADERS = new Map<string, string>();

const fitTypes: ConnectorType[] = FITS.flatMap((fit) =>
  [
    ...fit.sizes.two.map((circuits) => ({ circuits, dual: true })),
    ...fit.sizes.one.map((circuits) => ({ circuits, dual: false })),
  ].flatMap(({ circuits, dual }): ConnectorType[] => {
    const columns = dual ? circuits / 2 : circuits;
    const w = n(columns * fit.pitch + fit.end);
    const h = fit.h[dual ? 1 : 0];
    const parts = fit.parts(String(circuits).padStart(2, "0"), dual);
    const id = `${fit.id}-${dual ? "" : "1x"}${circuits}`;
    for (const header of parts.headers) BOARD_HEADERS.set(header.replace("-", ""), id);
    const sockets = fit
      .grid(columns, dual)
      .flatMap((labels, i) => row(labels, dual ? (i - 0.5) * fit.rows : 0, fit.pitch, fit.r));
    const face = (pins: readonly FacePin[], [lw, rise]: readonly [number, number]): Face => {
      const top = n(-h / 2 - rise);
      return {
        shapes: [
          // it runs on a little into the body, which is drawn over it
          shell(roundRect(-lw / 2, top, lw, rise + 1, 0.5)),
          body(w, h, 0.8),
          detail(`M${n(-lw * 0.32)},${n(top + rise / 2)}H${n(lw * 0.32)}`),
          ...(dual ? [detail(`M${n(-w / 2)},0H${n(w / 2)}`)] : []),
        ],
        pins,
        box: box(-Math.max(w, lw) / 2, top, Math.max(w, lw), h + rise),
      };
    };
    const common = {
      name: `${fit.name} ${dual ? "" : "1x"}${circuits}`,
      labels: numbered(circuits),
      ...(fit.note ? { note: fit.note } : {}),
    };
    return [
      {
        ...common,
        id,
        half: "female",
        part: `Molex ${parts.female}`,
        also: `↔ ${parts.headers.slice(0, 2).join(" / ")}`,
        mates: `${id}m`,
        face: face(sockets, fit.latch),
      },
      {
        ...common,
        id: `${id}m`,
        half: "male",
        part: `Molex ${parts.male}`,
        mates: id,
        face: face(mirrored(sockets), fit.keeper),
      },
    ];
  }),
);

/** Drawn from Molex sales drawing 64320: wire side, the four rows and the two columns of large contacts. */
const CMC_COLUMNS: readonly (readonly [string, number])[] = [
  ["A", 635],
  ["B", 682],
  ["C", 729],
  ["D", 776],
  ["E", 823],
  ["F", 870],
  ["G", 917],
  ["H", 964],
  ["J", 1011],
  ["K", 1058],
  ["L", 1124],
  ["M", 1193],
];
const CMC_ROWS = [428, 507, 586, 665];

const cmcPins: FacePin[] = CMC_ROWS.flatMap((y, r) =>
  CMC_COLUMNS.map(([column, x]) => ({
    label: `${column}${r + 1}`,
    x: x - 914.5,
    y: y - 546.5,
    r: column === "L" || column === "M" ? 29 : 21,
  })),
);

const cmc = {
  note: "connector.note.cmc",
  // by column, as the cavities are lettered: A1 A2 A3 A4 B1 …
  labels: CMC_COLUMNS.flatMap(([column]) => [1, 2, 3, 4].map((r) => `${column}${r}`)),
  face: {
    shapes: [
      body(789, 380, 26),
      detail(roundRect(-318, -156, 488, 312, 14)),
      detail(roundRect(175, -156, 159, 312, 14)),
    ],
    pins: cmcPins,
    box: box(-394.5, -190, 789, 380),
  },
} satisfies Partial<ConnectorType>;

/** The colour is the coding: each goes only into the header of its own. */
const cmcTypes: ConnectorType[] = [
  {
    ...cmc,
    id: "cmc-48",
    name: "CMC 48 brown",
    part: "Molex 64320-1319 / 64320-3319",
    also: "↔ 500762-0483",
  },
  {
    ...cmc,
    id: "cmc-48-black",
    name: "CMC 48 black",
    part: "Molex 64320-3311 / 64320-1311",
    also: "↔ 560083-4801, Cascadia CM200DZ / CM200DX",
  },
];

/* ============================ M12 and D-sub ============================ */

/**
 * M12 A-coded, from the pin-out drawings of Phoenix Contact 1424686 and 1424689
 * (IEC 61076-2-101). Those show the mating side; the wire side of the male is
 * what the female looks like from the front, and the other way round.
 */
function m12(pins: readonly FacePin[]): Face {
  return {
    shapes: [shell(circle(0, 0, 100)), shell(circle(0, 0, 82)), detail("M-17,80A17,17 0 0 1 17,80")],
    pins,
    box: box(-100, -100, 200, 200),
  };
}

const m12Male: FacePin[] = [
  ...row("3 4", -34, 68, 17),
  { label: "5", x: 0, y: 0, r: 17 },
  ...row("2 1", 34, 68, 17),
];

const m12Types: ConnectorType[] = [
  {
    id: "m12-a5-f",
    name: "M12 A-coded, 5",
    half: "female",
    part: "IEC 61076-2-101",
    also: "TE",
    mates: "m12-a5-m",
    labels: numbered(5),
    face: m12(mirrored(m12Male)),
  },
  {
    id: "m12-a5-m",
    name: "M12 A-coded, 5",
    half: "male",
    part: "IEC 61076-2-101",
    also: "TE",
    mates: "m12-a5-f",
    labels: numbered(5),
    face: m12(m12Male),
  },
];

/** D-sub 9: contacts 2.76 mm apart in rows 2.84 mm apart (IEC 60807-3), wide row on top. */
function dsub9(pins: readonly FacePin[]): Face {
  const d =
    "M-7.4,-4.2H7.4A1.4,1.4 0 0 1 8.77,-2.5L7.5,3.1A1.4,1.4 0 0 1 6.13,4.2H-6.13" +
    "A1.4,1.4 0 0 1 -7.5,3.1L-8.77,-2.5A1.4,1.4 0 0 1 -7.4,-4.2Z";
  return {
    shapes: [
      shell(roundRect(-15.4, -6.25, 30.8, 12.5, 1.2)),
      shell(d),
      detail(circle(-12.5, 0, 1.55)),
      detail(circle(12.5, 0, 1.55)),
    ],
    pins,
    box: box(-15.4, -6.25, 30.8, 12.5),
  };
}

const db9Female: FacePin[] = [...row("1 2 3 4 5", -1.42, 2.76, 1.12), ...row("6 7 8 9", 1.42, 2.76, 1.12)];

const db9Types: ConnectorType[] = [
  {
    id: "db9-f",
    name: "DB9",
    half: "female",
    part: "DE-9S",
    also: "D-sub",
    mates: "db9-m",
    labels: numbered(9),
    face: dsub9(db9Female),
  },
  {
    id: "db9-m",
    name: "DB9",
    half: "male",
    part: "DE-9P",
    also: "D-sub",
    mates: "db9-f",
    labels: numbered(9),
    face: dsub9(mirrored(db9Female)),
  },
];

/* ============================ Anderson ============================ */

/**
 * Two Powerpole housings side by side, the same face for 15, 30 and 45 A. The
 * cavities are called by colour because nothing else tells them apart, and
 * because the two can be slid together either way round. It mates with itself.
 */
const anderson: ConnectorType = {
  id: "powerpole-2",
  name: "Anderson Powerpole 2",
  part: "PP15 / PP30 / PP45",
  mates: "powerpole-2",
  note: "connector.note.powerpole",
  labels: ["RED", "BLK"],
  wires: { RED: "red", BLK: "black" },
  face: {
    shapes: [
      { ...shell(roundRect(-80, -40, 80, 80, 6)), tint: "#c62828" },
      { ...shell(roundRect(0, -40, 80, 80, 6)), tint: "#444444" },
    ],
    pins: row("RED BLK", 0, 80, 27),
    box: box(-80, -40, 160, 80),
  },
};

/* ============================ Deutsch HDP20 ============================ */

/** How big a contact is drawn, from its size: 4 is the largest and 20 the smallest. */
const HDP_CONTACT: Readonly<Record<string, number>> = {
  "4": 0.17,
  "8": 0.14,
  "12": 0.12,
  "16": 0.098,
  "20": 0.082,
};

function hdpPins(arrangement: string): FacePin[] {
  return arrangement.split(" ").map((entry) => {
    const [label = "", x, y, size = ""] = entry.split(",");
    return { label, x: Number(x) / 1000, y: Number(y) / 1000, r: HDP_CONTACT[size] ?? 0.082 };
  });
}

/**
 * The key is at the top of every arrangement in the Deutsch HD30 and HDP20
 * manual, and stays there when the face is mirrored. It does not show 24-7, so
 * that one is drawn without.
 */
const hdpFace = (pins: readonly FacePin[], keyed: boolean): Face => ({
  shapes: [
    shell(circle(0, 0, 1.12)),
    shell(circle(0, 0, 1)),
    ...(keyed ? [shell("M-0.09,-1.115V-0.93H0.09V-1.115")] : []),
  ],
  pins,
  box: box(-1.12, -1.12, 2.24, 2.24),
});

/** The two arrangements sold only with a suffix that changes what is inside, and what to know about them. */
const HDP_SUFFIX: Readonly<Record<string, { suffix: string; note?: string }>> = {
  "24-7": { suffix: "C038", note: "connector.note.hdp247" },
  "24-91": { suffix: "P064", note: "connector.note.hdp2491" },
};

const hdpTypes: ConnectorType[] = Object.entries(HDP20).flatMap(([size, arrangement]) => {
  const sockets = hdpPins(arrangement);
  const { suffix, note } = HDP_SUFFIX[size] ?? {};
  const keyed = size !== "24-7";
  const part = (contact: string): string =>
    ["HDP26", "HDP24"].map((b) => `${b}-${size}${contact}${suffix ? `-${suffix}` : ""}`).join(" / ");
  const common = {
    name: `HDP20 ${size}`,
    also: "Deutsch",
    labels: sockets.map((p) => p.label),
    ...(note ? { note } : {}),
  };
  const id = `hdp-${size}`;
  return [
    {
      ...common,
      id: `${id}s`,
      half: "sockets",
      part: part("S"),
      mates: `${id}p`,
      face: hdpFace(sockets, keyed),
    },
    {
      ...common,
      id: `${id}p`,
      half: "pins",
      part: part("P"),
      mates: `${id}s`,
      face: hdpFace(mirrored(sockets), keyed),
    },
  ] satisfies ConnectorType[];
});

/* ============================ the list ============================ */

const TYPES: readonly ConnectorType[] = [
  ...supersealTypes,
  ...fitTypes,
  ...cmcTypes,
  ...dtmTypes,
  ...m12Types,
  ...db9Types,
  anderson,
  ...hdpTypes,
];

const BY_ID = new Map(TYPES.map((type) => [type.id, type]));

/** Every connector there is, in the order they are offered. */
export const connectorTypes = (): readonly ConnectorType[] => TYPES;

export const connectorType = (id: string | undefined): ConnectorType | undefined =>
  id === undefined ? undefined : BY_ID.get(id);

/** `Table.connector` as a file has it. An id nobody knows is kept: a newer copy of the program may have written it. */
export function normalizeConnector(raw: unknown): TableConnector | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { type, open, only } = raw as Partial<TableConnector>;
  if (typeof type !== "string") return undefined;
  return {
    type: type.trim(),
    ...(open === true ? { open: true } : {}),
    ...(only === true ? { only: true } : {}),
  };
}
