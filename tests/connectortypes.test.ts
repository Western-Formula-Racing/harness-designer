import { describe, expect, it } from "vitest";
import { connectorType, connectorTypes } from "@/core/connectortypes";
import type { ConnectorType, FacePin } from "@/core/connectortypes";
import { en } from "@/i18n/en";
import { it as italian } from "@/i18n/it";

const get = (id: string): ConnectorType => {
  const type = connectorType(id);
  if (!type) throw new Error(`no type ${id}`);
  return type;
};

/** The face as a person reads it: rows from the top, each from left to right. */
function reading(type: ConnectorType): string[] {
  const rows = new Map<number, FacePin[]>();
  for (const pin of type.face.pins) rows.set(pin.y, [...(rows.get(pin.y) ?? []), pin]);
  return [...rows]
    .sort(([a], [b]) => a - b)
    .map(([, pins]) =>
      pins
        .sort((a, b) => a.x - b.x)
        .map((p) => p.label)
        .join(" "),
    );
}

/**
 * Written out from the makers' drawings and not from the data: a pin in the
 * wrong place is a harness wired wrong, so both have to be wrong the same way
 * for it to get past here. All seen from the wire side.
 */
const DRAWN: Record<string, string[]> = {
  "superseal-26": ["1 2 3 4 5 6 7", "8 9 10 11 12 13", "14 15 16 17 18 19", "20 21 22 23 24 25 26"],
  "superseal-34": [
    "1 2 3 4 5 6 7 8 9",
    "10 11 12 13 14 15 16 17",
    "18 19 20 21 22 23 24 25",
    "26 27 28 29 30 31 32 33 34",
  ],
  "microfit-2": ["2", "1"],
  "microfit-2m": ["2", "1"],
  "microfit-6": ["6 5 4", "3 2 1"],
  "microfit-6m": ["4 5 6", "1 2 3"],
  "microfit-12": ["12 11 10 9 8 7", "6 5 4 3 2 1"],
  "microfit-12m": ["7 8 9 10 11 12", "1 2 3 4 5 6"],
  "microfit-24": ["24 23 22 21 20 19 18 17 16 15 14 13", "12 11 10 9 8 7 6 5 4 3 2 1"],
  "microfit-1x3": ["3 2 1"],
  "microfit-1x3m": ["1 2 3"],
  "ultrafit-4": ["1 2", "3 4"],
  "ultrafit-6": ["1 2 3", "4 5 6"],
  "ultrafit-6m": ["3 2 1", "6 5 4"],
  "ultrafit-16m": ["8 7 6 5 4 3 2 1", "16 15 14 13 12 11 10 9"],
  "ultrafit-1x4": ["1 2 3 4"],
  "ultrafit-1x4m": ["4 3 2 1"],
  "ultrafit-16": ["1 2 3 4 5 6 7 8", "9 10 11 12 13 14 15 16"],
  "cmc-48": [
    "A1 B1 C1 D1 E1 F1 G1 H1 J1 K1 L1 M1",
    "A2 B2 C2 D2 E2 F2 G2 H2 J2 K2 L2 M2",
    "A3 B3 C3 D3 E3 F3 G3 H3 J3 K3 L3 M3",
    "A4 B4 C4 D4 E4 F4 G4 H4 J4 K4 L4 M4",
  ],
  "cmc-48-black": [
    "A1 B1 C1 D1 E1 F1 G1 H1 J1 K1 L1 M1",
    "A2 B2 C2 D2 E2 F2 G2 H2 J2 K2 L2 M2",
    "A3 B3 C3 D3 E3 F3 G3 H3 J3 K3 L3 M3",
    "A4 B4 C4 D4 E4 F4 G4 H4 J4 K4 L4 M4",
  ],
  "dtm-2s": ["1 2"],
  "dtm-2p": ["2 1"],
  "dtm-3s": ["1 2 3"],
  "dtm-3p": ["3 2 1"],
  "dtm-4s": ["4 1", "3 2"],
  "dtm-4p": ["1 4", "2 3"],
  "dtm-6s": ["6 1", "5 2", "4 3"],
  "dtm-6p": ["1 6", "2 5", "3 4"],
  "dtm-8s-a": ["1 2 3 4", "8 7 6 5"],
  "dtm-8p-a": ["4 3 2 1", "5 6 7 8"],
  "dtm-12s-a": ["1 2 3 4 5 6", "12 11 10 9 8 7"],
  "dtm-12p-a": ["6 5 4 3 2 1", "7 8 9 10 11 12"],
  "m12-a5-f": ["4 3", "5", "1 2"],
  "m12-a5-m": ["3 4", "5", "2 1"],
  "db9-f": ["1 2 3 4 5", "6 7 8 9"],
  "db9-m": ["5 4 3 2 1", "9 8 7 6"],
  "powerpole-2": ["RED BLK"],
};

const HDP_COUNTS: Record<string, number> = {
  "18-6": 6,
  "18-8": 8,
  "18-14": 14,
  "18-20": 20,
  "18-21": 21,
  "24-7": 7,
  "24-9": 9,
  "24-14": 14,
  "24-16": 16,
  "24-18": 18,
  "24-19": 19,
  "24-21": 21,
  "24-23": 23,
  "24-29": 29,
  "24-31": 31,
  "24-33": 33,
  "24-35": 35,
  "24-47": 47,
  "24-91": 9,
};

describe("connector faces", () => {
  it.each(Object.entries(DRAWN))("%s has its pins where the drawing has them", (id, rows) => {
    expect(reading(get(id))).toEqual(rows);
  });

  it("has every HDP20 arrangement, with sockets and with pins", () => {
    for (const [size, count] of Object.entries(HDP_COUNTS)) {
      expect(get(`hdp-${size}s`).labels).toHaveLength(count);
      expect(get(`hdp-${size}p`).labels).toHaveLength(count);
    }
    expect(connectorTypes().filter((t) => t.id.startsWith("hdp-"))).toHaveLength(38);
  });

  it("has every size of Micro-Fit and Ultra-Fit, with the part number of each", () => {
    const sizes = (start: string): string[] =>
      connectorTypes()
        .filter((t) => t.id.startsWith(start) && t.half === "female")
        .map((t) => t.id.slice(start.length));
    const count = (from: number, to: number, step: number, one = ""): string[] =>
      Array.from({ length: (to - from) / step + 1 }, (_, i) => `${one}${from + i * step}`);
    expect(sizes("microfit-")).toEqual([...count(2, 24, 2), ...count(2, 12, 1, "1x")]);
    expect(sizes("ultrafit-")).toEqual([...count(4, 16, 2), ...count(2, 8, 1, "1x")]);
    expect(
      ["microfit-6", "microfit-12m", "microfit-1x3", "microfit-1x11m", "ultrafit-16", "ultrafit-1x4m"].map(
        (id) => get(id).part,
      ),
    ).toEqual([
      "Molex 43025-0600",
      "Molex 43020-1201 / 43020-1200",
      "Molex 43645-0300",
      "Molex 43640-1101 / 43640-1100",
      "Molex 172258-3116 / 172258-4116",
      "Molex 202569-3004 / 202569-4004",
    ]);
  });

  it("is keyed A to D in the 8 and the 12 way DTM and in no other", () => {
    const keyed = connectorTypes().filter((t) => t.key);
    expect(keyed.map((t) => t.id).sort()).toEqual(
      ["8s", "8p", "12s", "12p"].flatMap((s) => ["a", "b", "c", "d"].map((k) => `dtm-${s}-${k}`)).sort(),
    );
    expect(get("dtm-8s-b").part).toBe("DTM06-08SB");
    expect(get("dtm-12p-d").part).toBe("DTM04-12PD");
    expect(get("dtm-6s").part).toBe("DTM06-6S");
  });
});

describe("every type", () => {
  const all = connectorTypes().map((t) => [t.id, t] as const);

  it("has an id of its own, and no two read the same in the list", () => {
    expect(new Set(all.map(([id]) => id)).size).toBe(all.length);
    expect(new Set(all.map(([, t]) => `${t.name}|${t.key}|${t.half}`)).size).toBe(all.length);
  });

  it.each(all)("%s lists each cavity once and draws exactly those", (_id, type) => {
    expect(new Set(type.labels).size).toBe(type.labels.length);
    expect(type.face.pins.map((p) => p.label).sort()).toEqual([...type.labels].sort());
    // a destination is written C1.A1, and is read back only when made of these
    for (const label of type.labels) expect(label).toMatch(/^[A-Za-z0-9]+$/);
  });

  it.each(all)("%s has no pin on another or outside its box", (_id, type) => {
    const { pins, box } = type.face;
    pins.forEach((a, i) => {
      for (const b of pins.slice(0, i)) {
        expect(Math.hypot(a.x - b.x, a.y - b.y), `${a.label}/${b.label}`).toBeGreaterThan(a.r + b.r);
      }
      expect(a.x - a.r).toBeGreaterThanOrEqual(box.x);
      expect(a.x + a.r).toBeLessThanOrEqual(box.x + box.w);
      expect(a.y - a.r).toBeGreaterThanOrEqual(box.y);
      expect(a.y + a.r).toBeLessThanOrEqual(box.y + box.h);
    });
  });

  it.each(all.filter(([, t]) => t.mates))("%s mates both ways, and its mate is its mirror", (_id, type) => {
    const mate = get(type.mates!);
    expect(mate.mates).toBe(type.id);
    expect(mate.labels).toEqual(type.labels);
    expect(mate.key).toBe(type.key);
    if (mate === type) return;
    for (const pin of type.face.pins) {
      const other = mate.face.pins.find((p) => p.label === pin.label)!;
      expect(other.x).toBeCloseTo(-pin.x);
      expect(other.y).toBeCloseTo(pin.y);
    }
  });

  it.each(all)("%s has its words in both languages", (_id, type) => {
    const keys = [type.half && `connector.half.${type.half}`, type.note].filter((k) => k !== undefined);
    for (const key of keys) {
      expect(en).toHaveProperty([key]);
      expect(italian).toHaveProperty([key]);
    }
  });
});
