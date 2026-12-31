import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { cell, tableColumns } from "@/core/cavity";
import { emptyDoc, findTable } from "@/core/doc";
import { normalizeDoc } from "@/core/normalize";
import { sampleDoc } from "@/core/sample";
import { Store } from "@/core/store";
import type { HarnessDoc } from "@/core/types";
import { moveNotesToLength, type MovedLengths } from "@/core/wirelengths";
import { getLocale, setLocale, t } from "@/i18n";
import { SAFE_KEY, createAutosave } from "@/io/autosave";
import type { FileHandleLike } from "@/io/diskfile";
import { exportXlsxFile } from "@/io/exporters";
import { serializeDoc } from "@/io/file";
import { LINK_KEY, fingerprint, followLink } from "@/io/filelink";
import { createFileSession } from "@/io/filesession";
import { DOC_KEY } from "@/io/storage";
import { Renderer } from "@/render/renderer";
import { addLengthColumns, movedLengthsMessage } from "@/ui/lengths";
import { widenerFor } from "@/ui/separate";
import { FakeElement, fakeDocument } from "./fakedom";

vi.mock("@/io/filelink", async (original) => ({
  ...(await original<typeof import("@/io/filelink")>()),
  followLink: vi.fn(),
}));

/** A drawing from before there were Length columns, whose wires have their lengths in Notes. */

type Row = [cavity: string, to: string, pin: string, notes?: string, length?: string];
interface Pins {
  rows: Row[];
  /** has a Length column */
  length?: boolean;
  autoLink?: boolean;
  x?: number;
}

/** As the main branch writes it: with nothing that says its lengths were moved. */
function old(tables: Record<string, Row[] | Pins>, nodes: object[] = [], segments: object[] = []) {
  const doc = normalizeDoc({
    nodes: [
      ...Object.keys(tables).map((name, i) => ({
        id: `n${name}`,
        x: i * 900,
        y: 900,
        kind: "connector",
        name,
      })),
      ...nodes,
    ],
    segments,
    tables: Object.entries(tables).map(([name, given]) => {
      const { rows, length, autoLink, x = 0 }: Pins = Array.isArray(given) ? { rows: given } : given;
      return {
        id: `t${name}`,
        x,
        kind: "table",
        title: name,
        node: `n${name}`,
        head: ["Cavity", ...(length ? ["Length (mm)"] : []), "To", "PIN", "Notes"],
        rows: rows.map(([cavity, to, pin, notes = "", mm = ""]) => [
          cavity,
          ...(length ? [mm] : []),
          to,
          pin,
          notes,
        ]),
        ...(autoLink === false ? { autoLink } : {}),
      };
    }),
  });
  delete doc.lengthsMoved;
  return doc;
}
const splice = (name: string): object => ({
  id: "nS",
  x: 300,
  y: 300,
  kind: "connector",
  name,
  style: "splice",
});
const whole = (): HarnessDoc => old({ A: [["1", "B", "1", "970"]], B: [["1", "A", "1"]] });

const at = (doc: HarnessDoc, name: string, row = 0): [length: string, notes: string] => {
  const table = findTable(doc, `t${name}`)!;
  return [
    cell(table.rows[row], tableColumns(table).length),
    cell(table.rows[row], table.head!.indexOf("Notes")),
  ];
};
const hasColumn = (doc: HarnessDoc): boolean[] =>
  doc.tables.map((table) => tableColumns(table).length !== undefined);
const counts = (some: Partial<MovedLengths>): MovedLengths => ({
  moved: 0,
  spliced: 0,
  differ: 0,
  unclear: 0,
  ...some,
});
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Opens drawings in one window, and keeps what it said each time. */
function window_() {
  const store = new Store();
  const told: (MovedLengths | undefined)[] = [];
  store.on("load", ({ lengths }) => told.push(lengths));
  return { store, told };
}
const note = (store: Store, name: string, text: string): void =>
  void store.edit((doc) => {
    const table = findTable(doc, `t${name}`)!;
    table.rows[0]![table.head!.indexOf("Notes")] = text;
  });

/** The browser's storage as the last page left it. */
function leftBehind(doc: string, safe = "", link = "") {
  const kept = new Map([
    [DOC_KEY, doc],
    [SAFE_KEY, safe],
    [LINK_KEY, link],
  ]);
  return {
    kept,
    storage: {
      get: (key: string) => kept.get(key) ?? null,
      set: (key: string, value: string) => {
        kept.set(key, value);
        return "ok" as const;
      },
      remove: (key: string) => void kept.delete(key),
    },
  };
}
const nobody = { link: () => null, safe: () => undefined, onSaved: () => {}, onFailed: () => {} };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an older drawing is gone through once", () => {
  it("and a number written in Notes after that stays there, whatever is done with the drawing", () => {
    // nothing to move in the first, everything in the second
    for (const doc of [old({ A: [["1", "B", "1"]], B: [["1", "A", "1"]] }), whole()]) {
      const { store, told } = window_();
      store.load(doc);
      note(store, "A", "330");
      const as = at(store.doc, "A");
      expect(as[1]).toBe("330");

      const saved = serializeDoc(store.doc);
      store.load(JSON.parse(saved));
      const { storage } = leftBehind(saved);
      store.load(createAutosave({ storage, doc: () => store.doc, ...nobody }).restore().doc);
      store.load(normalizeDoc(copy(store.doc)));
      store.load(JSON.parse(saved), { reason: "reload", resetHistory: false });
      expect(at(store.doc, "A")).toEqual(as);
      store.undo();
      store.load(copy(store.doc));
      expect(at(store.doc, "A")).toEqual(as);
      expect(told.slice(1)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it("so the whole run in a note is not given to another wire once its own is taken off a splice", () => {
    const { store } = window_();
    store.load(old({ A: [["1", "S1", "", "970"]], C: [["1", "", ""]] }, [splice("S1")]));
    store.edit((doc) => {
      const table = findTable(doc, "tA")!;
      const { dest, destPin } = tableColumns(table);
      table.rows[0]![dest!] = "C";
      table.rows[0]![destPin!] = "1";
    });
    store.load(copy(store.doc));
    expect(at(store.doc, "A")).toEqual(["", "970"]);
  });

  it("and says so in a place that opening it again does not change", () => {
    const { store } = window_();
    for (const doc of [whole(), old({ A: [["1", "", ""]] })]) {
      store.load(doc);
      expect(store.doc.lengthsMoved).toBe(true);
      expect(serializeDoc(normalizeDoc(copy(store.doc)))).toBe(serializeDoc(store.doc));
      expect(store.edit(() => {})).toBe(false);
    }
  });

  it("also when it was left in the browser, or saved, by a version without lengths", () => {
    const { storage } = leftBehind(JSON.stringify(whole()));
    const left = createAutosave({ storage, doc: emptyDoc, ...nobody }).restore().doc;
    for (const doc of [left, JSON.parse(serializeDoc(whole()))]) {
      const { store, told } = window_();
      store.load(doc);
      store.load(copy(store.doc));
      expect(told).toEqual([counts({ moved: 1 }), undefined]);
      expect(at(store.doc, "A")).toEqual(["970", ""]);
    }
  });

  it("and a new drawing or the sample is not one", () => {
    const { store, told } = window_();
    const table = whole().tables[0]!;
    store.load({ ...emptyDoc(), tables: [table] });
    expect(store.doc.tables[0]!.head).toEqual(table.head);
    const sample = sampleDoc(t);
    store.load(sample);
    expect(store.doc.tables).toEqual(sample.tables);
    expect(told).toEqual([undefined, undefined]);
  });

  it("is not for the copy the workbook is drawn from", async () => {
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi.spyOn(Store.prototype, "load");
    const doc = whole();
    const toast = { show: vi.fn(), error: vi.fn() };
    // there is no canvas here, so it goes no further than the drawing
    await exportXlsxFile({ doc, t, toast } as unknown as AppContext);
    expect(load).toHaveBeenCalledTimes(1);
    const drawn = (load.mock.contexts[0] as Store).doc;
    expect(hasColumn(drawn)).toEqual([false, false]);
    expect(at(drawn, "A")[1]).toBe("970");
  });
});

describe("what is left in Notes", () => {
  it("is told, and the columns are there to type it in, when nothing could be moved", () => {
    const { store, told } = window_();
    store.load(old({ A: [["1", "S1", "", "970"]], B: [["1", "", ""]] }, [splice("S1")]));
    expect(told).toEqual([counts({ spliced: 1 })]);
    expect(hasColumn(store.doc)).toEqual([true, true]);
    const say = (lengths: MovedLengths): string => movedLengthsMessage((key) => key, lengths);
    expect(say(told[0]!)).toBe("toast.lengthsSpliced");
    expect(say({ moved: 1, spliced: 1, differ: 1, unclear: 1 })).toBe(
      "toast.lengthsMoved toast.lengthsSpliced toast.lengthsDiffer toast.lengthsUnclear",
    );
  });

  it("is a note that contradicts a Length typed at either end, which stands", () => {
    const far = old({
      A: [["1", "B", "1", "970"]],
      B: { length: true, rows: [["1", "A", "1", "", "500"]] },
    });
    expect(moveNotesToLength(far)).toEqual(counts({ differ: 1 }));
    expect([at(far, "A"), at(far, "B")]).toEqual([
      ["", "970"],
      ["500", ""],
    ]);
    const same = old({
      A: [["1", "B", "1", "0.5 m"]],
      B: { length: true, rows: [["1", "A", "1", "", "500"]] },
    });
    expect(moveNotesToLength(same)).toEqual(counts({ moved: 1 }));
    expect([at(same, "A"), at(same, "B")]).toEqual([
      ["0.5 m", ""],
      ["500", ""],
    ]);
  });

  it("is a length whose other end says another, however it is put", () => {
    for (const other of ["790", "approx 700", "1,200", "0,500", "3", "~970"]) {
      const doc = old({ A: [["1", "B", "1", "500"]], B: [["1", "A", "1", other]] });
      expect([other, moveNotesToLength(doc)]).toEqual([other, counts({ differ: 1 })]);
      expect([at(doc, "A"), at(doc, "B")]).toEqual([
        ["", "500"],
        ["", other],
      ]);
    }
    const remark = old({ A: [["1", "B", "1", "500"]], B: [["1", "A", "1", "see note 3"]] });
    expect(moveNotesToLength(remark)).toEqual(counts({ moved: 1 }));
    expect(at(remark, "B")).toEqual(["500", "see note 3"]);
  });

  it("is the run to a splice, whatever the splice is called and however the wire says so", () => {
    for (const [name, to, pin] of [
      ["S1", "S1", ""],
      ["S/1", "S/1", ""],
      ["S 1", "S 1", ""],
      ["SP#1", "SP#1", "2"],
      ["S 1", "S 1.2", ""],
      ["S/1", "S/1 → W1", ""],
      ["S 1", "s 1", ""],
      ["S1", "S1->W1.1", ""],
      ["S1", "S1 --> W1", ""],
      ["S.1", "S.1", "H"],
    ] as const) {
      const doc = old({ A: [["1", to, pin, "970"]] }, [splice(name)]);
      expect([to, moveNotesToLength(doc)]).toEqual([to, counts({ spliced: 1 })]);
      expect(at(doc, "A")).toEqual(["", "970"]);
    }
    for (const name of ["S10", "S1-B"]) {
      const other = old({ A: [["1", name, "1", "970"]] }, [splice("S1")]);
      expect(moveNotesToLength(other)).toEqual(counts({ moved: 1 }));
    }
  });

  it("is counted once for a wire to a splice with a note in both tables", () => {
    for (const [to, pin] of [
      ["S 1", ""],
      ["S 1", "1"],
    ] as const) {
      const doc = old({ A: [["1", to, pin, "970"]] }, [splice("S 1")]);
      doc.tables.push({ ...copy(doc.tables[0]!), id: "tS", node: "nS", title: "S 1" });
      findTable(doc, "tS")!.rows = [["1", "A", "1", "970"]];
      expect(moveNotesToLength(doc)).toEqual(counts({ spliced: 1 }));
    }
  });

  it("is a number that does not plainly give a length, and it is counted", () => {
    for (const text of [
      "~990",
      "approx 830",
      "1.200",
      "0,500",
      "1,200,000",
      "3",
      "9.5",
      "1 200",
      "0.8 m max",
    ]) {
      const doc = old({ A: [["1", "B", "1", text]], B: [["1", "A", "1"]] });
      expect([text, moveNotesToLength(doc)]).toEqual([text, counts({ unclear: 1 })]);
      expect([at(doc, "A"), at(doc, "B")]).toEqual([
        ["", text],
        ["", ""],
      ]);
    }
    for (const text of ["970", "10", "1,200", "1,200 mm", "1.25 m", "38.5 in"])
      expect(moveNotesToLength(old({ A: [["1", "B", "1", text]] }))).toEqual(counts({ moved: 1 }));
  });

  it("is a length the pin at the other end contradicts, though its row does not say where the wire goes", () => {
    for (const back of ["", "A"])
      for (const [notes, length] of [
        ["790", ""],
        ["", "790"],
        ["cut-to-790mm", ""],
      ] as const) {
        const doc = old({
          A: [["1", "B", "1", "500"]],
          B: { length: true, rows: [["1", back, "", notes, length]] },
        });
        expect(moveNotesToLength(doc)).toEqual(counts({ differ: 1 }));
        expect(at(doc, "A")).toEqual(["", "500"]);
        expect(at(doc, "B")).toEqual([length, notes]);
      }
    // with nothing against it the length is moved, and not to a pin that says nothing of the wire
    const doc = old({ A: [["1", "B", "1", "500"]], B: [["1", "", "", "0.5 m"]] });
    expect(moveNotesToLength(doc)).toEqual(counts({ moved: 1 }));
    expect([at(doc, "A"), at(doc, "B")]).toEqual([
      ["500", ""],
      ["", "0.5 m"],
    ]);
  });

  it("is a length whose other end is typed in another case, or with a space, and says another", () => {
    const doc = old({ A: [["1", "b", "1", "970"]], B: [["1", "A ", "1", "790"]] });
    expect(moveNotesToLength(doc)).toEqual(counts({ differ: 1 }));
    expect([at(doc, "A"), at(doc, "B")]).toEqual([
      ["", "970"],
      ["", "790"],
    ]);
  });

  it("is that of a connector with the name of another, since nobody can tell whose it is", () => {
    const spare = { id: "nZ", x: 0, y: 0, kind: "connector", name: "a" };
    const doc = old({ A: [["1", "B", "1", "970"]], B: [["1", "A", "1"]] }, [spare]);
    expect(moveNotesToLength(doc)).toEqual(counts({ unclear: 1 }));
    expect([at(doc, "A"), at(doc, "B")]).toEqual([
      ["", "970"],
      ["", ""],
    ]);
  });

  it("is not what says nothing of a length", () => {
    for (const text of ["see note 3", "goes by C1.12", "fuse 10 A", "20 AWG", "0.35 mm²", "DR-25", "-"])
      expect([text, moveNotesToLength(old({ A: [["1", "B", "1", text]] }))]).toEqual([text, null]);
    expect(moveNotesToLength(old({ A: [["1", "", "", "970"]] }))).toBeNull();
  });

  it("is the note of a row with no cavity", () => {
    const doc = old({ A: [["", "B", "1", "970"]] });
    expect(moveNotesToLength(doc)).toEqual(counts({ unclear: 1 }));
    expect(at(doc, "A")).toEqual(["", "970"]);
  });

  it("is the note of a wire across a mated pair, whose far end is another wire", () => {
    const mated = (mates: boolean): HarnessDoc =>
      old(
        { A: [["1", "D", "1", "970"]], D: [["1", "A", "1"]] },
        [
          { id: "p", x: 200, y: 0, kind: "connector", name: "P", ...(mates ? { mate: "q" } : {}) },
          { id: "q", x: 220, y: 0, kind: "connector", name: "Q", ...(mates ? { mate: "p" } : {}) },
        ],
        [
          { id: "1", a: "nA", b: "p" },
          { id: "2", a: "q", b: "nD" },
        ],
      );
    const doc = mated(true);
    expect(moveNotesToLength(doc)).toEqual(counts({ unclear: 1 }));
    expect([at(doc, "A"), at(doc, "D")]).toEqual([
      ["", "970"],
      ["", ""],
    ]);
    expect(moveNotesToLength(mated(false))).toEqual(counts({ moved: 1 }));
  });
});

describe("where a length goes", () => {
  it("is a Length column nobody has written in as well, but not one in use", () => {
    const doc = old({
      A: { length: true, rows: [["1", "B", "1", "970"]] },
      B: { length: true, rows: [["1", "A", "1"]] },
      C: {
        length: true,
        rows: [
          ["1", "A", "2", "", "400"],
          ["2", "A", "3", "330"],
        ],
      },
    });
    expect(moveNotesToLength(doc)).toEqual(counts({ moved: 1 }));
    expect([at(doc, "A"), at(doc, "B"), at(doc, "C", 1)]).toEqual([
      ["970", ""],
      ["970", ""],
      ["", "330"],
    ]);
  });

  it("is not a table with tracking off, nor the far end of one", () => {
    const into = old({
      A: [["1", "B", "1", "970"]],
      B: { autoLink: false, rows: [["1", "A", "1"]] },
    });
    expect(moveNotesToLength(into)).toEqual(counts({ moved: 1 }));
    expect([at(into, "A")[0], at(into, "B")[0]]).toEqual(["970", ""]);
    const from = old({
      A: { autoLink: false, rows: [["1", "B", "1", "970"]] },
      B: [["1", "A", "1"]],
    });
    moveNotesToLength(from);
    expect([at(from, "A")[0], at(from, "B")[0]]).toEqual(["970", ""]);
  });

  it("is headed as a new table is, in the language of the table and not of who opens it", () => {
    const before = getLocale();
    const heads = (): (string | undefined)[] => {
      const doc = old({ A: [["1", "B", "1", "970"]], B: [["1", "A", "1"]] });
      doc.tables[1]!.head = ["Cavità", "Verso", "PIN", "Note"];
      moveNotesToLength(doc);
      return doc.tables.map((table) => table.head![tableColumns(table).length!]);
    };
    try {
      setLocale("it");
      const italian = t("table.head.wireLength");
      const opened = heads();
      setLocale("en");
      expect(opened).toEqual([t("table.head.wireLength"), italian]);
      expect(heads()).toEqual(opened);
    } finally {
      setLocale(before);
    }
  });
});

it("leaves the last drawing, and all that goes with it, when one cannot be converted", () => {
  const { store, told } = window_();
  store.load(whole());
  store.edit((doc) => void (doc.meta.title = "mine"));
  const mine = store.doc;
  store.select({ type: "table", id: "tA" });
  store.setWidener(() => {
    throw new Error("no room");
  });
  for (const resetHistory of [true, false]) {
    expect(() => store.load(old({ C: [["1", "D", "1", "500"]] }), { resetHistory })).toThrow("no room");
    expect(store.doc).toBe(mine);
    expect(store.selection).toEqual({ type: "table", id: "tA" });
  }
  expect(told).toHaveLength(1);
  store.undo();
  expect(store.doc.meta.title).not.toBe("mine");
  expect(store.canUndo).toBe(false);
});

describe("the room for the new columns", () => {
  beforeEach(() => {
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal("requestAnimationFrame", () => 1);
  });

  /** A store that can measure as the one in the window does. */
  const sheet = () => {
    const store = new Store();
    const page = { x: 0, y: 0, left: 0, top: 0, width: 800, height: 600 };
    const svg = Object.assign(new FakeElement("svg"), { getBoundingClientRect: () => page });
    const world = new FakeElement("g") as unknown as SVGGElement;
    const renderer = new Renderer({ store, t, svg: svg as unknown as SVGSVGElement, world });
    store.setWidener(widenerFor(renderer, store));
    const box = (name: string) => renderer.entityBBox({ type: "table", id: `t${name}` })!;
    store.load(whole(), { keepNotes: true });
    return { store, renderer, box, width: box("A").w };
  };
  /** Two tables with a hair between them. */
  const side = () => {
    const on = sheet();
    const right = on.width + 10;
    const doc = old({ A: [["1", "B", "1", "970"]], B: { x: right, rows: [["1", "A", "1"]] } });
    return { ...on, doc, right };
  };
  /** A branch from one point to another, that nothing is said about. */
  const branch = (doc: HarnessDoc, id: string, from: [number, number], to: [number, number]): void => {
    for (const [end, [x, y]] of [
      ["a", from],
      ["b", to],
    ] as const)
      doc.nodes.push({ id: id + end, x, y, kind: "junction", name: "", style: "plug", refs: "" });
    doc.segments.push({ id, a: `${id}a`, b: `${id}b`, len: "", refs: "" });
  };
  const place = (store: Store, name: string): [number, number] => {
    const { x, y } = findTable(store.doc, `t${name}`)!;
    return [x, y];
  };
  const told = (store: Store): (number | undefined)[] => {
    const out: (number | undefined)[] = [];
    store.on("load", ({ stuck }) => out.push(stuck));
    return out;
  };

  it("is made as the drawing is opened, with no undo step, and kept by the browser", () => {
    const { store, box, doc, right } = side();
    const kept: string[] = [];
    store.setPersister((now) => kept.push(serializeDoc(now)));
    store.load(doc);
    expect(at(store.doc, "A")[0]).toBe("970");
    expect(findTable(store.doc, "tB")!.x).toBeGreaterThan(right);
    expect(box("B").x).toBeGreaterThanOrEqual(box("A").x + box("A").w);
    expect(store.canUndo).toBe(false);
    expect(kept).toEqual([serializeDoc(store.doc)]);
    expect(serializeDoc(normalizeDoc(copy(store.doc)))).toBe(kept[0]);
  });

  it("is not made in a drawing that has nothing to move", () => {
    const { store, doc, right } = side();
    findTable(doc, "tA")!.rows[0]![3] = "";
    findTable(doc, "tB")!.x = right - 60;
    store.load(doc);
    expect(findTable(store.doc, "tB")!.x).toBe(right - 60);
  });

  it("is clear of the branches where there is such a place, and the other tables stay", () => {
    for (const x of ["A", "B"]) {
      const { store, box, doc, width, right } = side();
      const stuck = told(store);
      // past the wider one, or past the one it would push: there is room on the left
      const line = x === "A" ? width + 5 : right + width + 5;
      if (x === "A") findTable(doc, "tB")!.x = right + 600;
      branch(doc, "s", [line, -300], [line, 300]);
      const b = findTable(doc, "tB")!.x;
      store.load(doc);
      expect(stuck).toEqual([0]);
      for (const name of ["A", "B"]) {
        const { x: from, w } = box(name);
        expect([name, from < line && line < from + w]).toEqual([name, false]);
      }
      if (x === "A") expect(place(store, "B")).toEqual([b, 0]);
      expect(place(store, "A")).not.toEqual([0, 0]);
    }
  });

  it("counts the wires suggested in grey, which are on the tables from the first drawing on", () => {
    const { store, renderer, box } = sheet();
    const far = "SENSOR_POWER_SUPPLY";
    const doc = old({ A: [["1", "B", "1", "500"]], B: [["1", "A", "1"]], [far]: [["1", "", ""]] });
    for (const table of doc.tables) {
      table.head!.push("Net");
      table.rows.forEach((row) => row.push(""));
    }
    findTable(doc, "tA")!.rows.push(["2", "", "", "", "X"]);
    findTable(doc, `t${far}`)!.rows[0]![4] = "X";
    doc.nets = [{ name: "X", color: "red", join: "splice" }];
    findTable(doc, `t${far}`)!.x = 3000;
    store.load(copy({ ...doc, lengthsMoved: true }));
    renderer.redrawNow();
    findTable(doc, "tB")!.x = Math.ceil(box("A").w) + 12;
    store.load(copy(doc));
    renderer.redrawNow();
    expect(box("A").x + box("A").w).toBeLessThanOrEqual(box("B").x);
  });

  it("is not looked for beside a slanting branch, only on it", () => {
    const { store, doc, width, right } = side();
    findTable(doc, "tB")!.x = right + 900;
    // the wider table reaches into the box round the branch, which goes by a long way off
    doc.square = false;
    branch(doc, "s", [width + 10, -600], [width + 1210, 600]);
    const stuck = told(store);
    store.load(doc);
    expect([place(store, "A"), stuck]).toEqual([[0, 0], [0]]);
  });

  it("is said to be missing when there is none, on opening and by the command", () => {
    const { store, renderer, doc, width } = side();
    findTable(doc, "tB")!.x = 5000;
    // shut in on every side
    for (const [n, x] of [-6, width + 5].entries()) branch(doc, `v${n}`, [x, -400], [x, 400]);
    for (const [n, y] of [-150, 150].entries()) branch(doc, `h${n}`, [-300, y], [width + 300, y]);
    const stuck = told(store);
    store.load(doc);
    expect([place(store, "A"), stuck]).toEqual([[0, 0], [1]]);
    expect(movedLengthsMessage((key) => key, counts({ moved: 1 }), 1)).toBe(
      "toast.lengthsMoved toast.tablesStuck",
    );

    findTable(doc, "tA")!.rows[0]![3] = "";
    store.load(doc);
    const show = vi.fn();
    const say = (key: string): string => (key.startsWith("toast.") ? key : t(key));
    addLengthColumns({ store, renderer, t: say, toast: { show } } as unknown as AppContext);
    expect(hasColumn(store.doc)).toEqual([true, true]);
    expect(show.mock.calls[0]![0]).toBe("toast.lengthColumnAdded. toast.tablesStuck");
  });
});

describe("a drawing changed only by opening it", () => {
  const FILE = "harness.json";
  /** A page that opens with what the last one left, and the file it was linked to. */
  function page(text: string) {
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
      clearTimeout: (id?: ReturnType<typeof setTimeout>) => clearTimeout(id),
      setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
      clearInterval: (id?: ReturnType<typeof setInterval>) => clearInterval(id),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      showOpenFilePicker: () => Promise.resolve([handle]),
      showSaveFilePicker: () => Promise.resolve(handle),
    });
    vi.stubGlobal("document", { addEventListener: () => undefined, visibilityState: "visible" });
    const file = { text, modified: 1000, writes: 0 };
    const handle: FileHandleLike = {
      name: FILE,
      getFile: () => Promise.resolve(new File([file.text], FILE, { lastModified: file.modified })),
      createWritable: () =>
        Promise.resolve({
          write: (data: string) => {
            file.text = data;
            file.writes++;
            file.modified += 10;
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        }),
      queryPermission: () => Promise.resolve("granted" as const),
    };
    const store = new Store();
    const dialogs = {
      confirm: vi.fn(() => Promise.resolve(true)),
      alert: vi.fn(() => Promise.resolve()),
      prompt: vi.fn(() => Promise.resolve(null)),
      choose: vi.fn(() => Promise.resolve(null)),
    };
    const session = createFileSession({
      store,
      toast: { show: vi.fn(), error: vi.fn() },
      dialogs,
      t,
      openWithoutLink: vi.fn(),
    });
    store.setPersister(() => session.queueAutosave());
    return { file, handle, store, session, dialogs, asked: () => dialogs.confirm.mock.calls.length };
  }

  /** The page is loaded again on what is in the browser, as `main.ts` does it. */
  function again(kept: { doc: HarnessDoc; safe: string; link: boolean }, text: string) {
    const s = page(text);
    const link = kept.link ? JSON.stringify({ kind: "saves", key: FILE, seen: fingerprint(text) }) : "";
    const { storage, kept: stored } = leftBehind(JSON.stringify(kept.doc), kept.safe, link);
    const autosave = createAutosave({
      storage,
      doc: () => s.store.doc,
      link: () => s.session.link(),
      safe: () => s.session.safe(),
      onSaved: () => {},
      onFailed: () => {},
    });
    s.store.setPersister(() => {
      s.session.queueAutosave();
      autosave.queue();
    });
    const restored = autosave.restore();
    s.store.load(restored.doc, { reason: "init" });
    if (restored.link) vi.mocked(followLink).mockResolvedValueOnce(s.handle);
    return { ...s, autosave, stored, found: s.session.restore(restored.link, restored.safe) };
  }

  const mine = whole();
  const left = (link: boolean) => ({ doc: mine, safe: fingerprint(serializeDoc(mine)), link });

  it("is no unsaved work after the page is loaded again, with a file or without", async () => {
    for (const link of [true, false]) {
      const s = again(left(link), "as another program wrote it");
      await s.found;
      expect(at(s.store.doc, "A")[0]).toBe("970");
      expect(s.session.attached).toBe(link);
      s.file.text = serializeDoc(whole());
      await s.session.open();
      expect(s.asked()).toBe(0);
    }
  });

  it("is not written to its file, though an edit is", async () => {
    const text = JSON.stringify(whole());
    const s = again(left(true), text);
    await s.found;
    // a write that is due, though nothing was edited
    s.session.queueAutosave();
    await vi.advanceTimersByTimeAsync(3000);
    expect([s.file.writes, s.file.text]).toEqual([0, text]);
    note(s.store, "A", "seen");
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.file.writes).toBe(1);
    expect(at(normalizeDoc(JSON.parse(s.file.text)), "A")).toEqual(["970", "seen"]);
  });

  it("is known on the page after that one, even if it was left before the file was found", async () => {
    const s = again(left(true), "text");
    s.autosave.flush();
    const safe = s.stored.get(SAFE_KEY)!;
    await s.found;
    const next = again({ doc: s.store.snapshot(), safe, link: true }, "text");
    await next.found;
    next.file.text = serializeDoc(whole());
    await next.session.open();
    expect(next.asked()).toBe(0);
  });

  it("is still work that is in no file when it had been edited", async () => {
    const s = again({ ...left(true), safe: fingerprint("something else") }, "text");
    await s.found;
    await s.session.open();
    expect(s.asked()).toBe(1);
  });

  it("is not written, or asked about, when it was opened from the file", async () => {
    const s = page(serializeDoc(whole()));
    await s.session.open();
    await vi.advanceTimersByTimeAsync(3000);
    expect(at(s.store.doc, "A")[0]).toBe("970");
    await s.session.open();
    expect([s.file.writes, s.asked()]).toEqual([0, 0]);
  });
});
