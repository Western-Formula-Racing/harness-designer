import { describe, expect, it, vi } from "vitest";
import {
  alignFields,
  applyTo,
  between,
  cellKey,
  diff,
  fromState,
  mergeOrder,
  orderKey,
  patch,
  toState,
} from "@/collab/state";
import { rowId } from "@/collab/rows";
import { cloneDoc, emptyDoc } from "@/core/doc";
import { sampleDoc } from "@/core/sample";
import type { HarnessDoc } from "@/core/types";
import { t } from "@/i18n";

/** The drawing without what every browser works out for itself. */
function plain(doc: HarnessDoc): string {
  const copy = cloneDoc(doc);
  for (const table of copy.tables) delete table.beyond;
  return JSON.stringify(copy);
}

/** Everything an old or a damaged file can hold, and a field of every kind that does not exist yet. */
function nasty(): HarnessDoc {
  const doc = {
    version: 1,
    later: { of: ["another", { version: null }] },
    meta: { title: "a/b~c", description: "", future: 3 },
    nodes: [
      { id: "n/1", x: 1.5, y: -2, kind: "connector", name: "C/1", style: "plug", refs: "", glow: true },
      { y: 0, x: 0, id: "", kind: "junction", name: "", style: "none", refs: "" },
      { id: "n/1", x: 3, y: 3, kind: "junction", name: "twice", style: "none", refs: "" },
      { id: "~h1", x: 3, y: 3, kind: "junction", name: "x".repeat(900), style: "none", refs: "" },
      { id: "i".repeat(500), x: 3, y: 3, kind: "junction", name: "__proto__", style: "none", refs: "" },
    ],
    segments: [{ id: "s1", b: "", a: "n/1", len: "", refs: "", points: [], flip: true }],
    inlines: [],
    tables: [
      { id: "t1", x: 0, y: 0, kind: "table", rows: [["a", ""], [], ["", "", "", "long"], [""]] },
      { id: "t2", x: 0, y: 0, kind: "table", head: [], rows: [] },
      { id: "t3", x: 0, y: 0, kind: "table", title: "", rows: [["1"]], head: ["Cavity", "To", "PIN"] },
      { id: "t4", rows: [["1", "2", ""]], x: 0, y: 0, kind: "title", head: ["a", "b", "c"] },
    ],
    nets: [
      { name: "GND", color: "BK", join: "splice" },
      { name: "", color: "", join: "daisy", order: [] },
      { name: "GND", color: "RD", join: "splice" },
      { name: "GND~n2", color: "", join: "splice" },
      { name: "GND", color: "BU", join: "splice" },
      { name: "a/b", color: "", join: "splice" },
    ],
    cables: [],
    schematic: {
      "12": { x: 1, y: 2 },
      "a/b": { x: 0, y: 0 },
      "": { x: 5, y: 5 },
      ["y".repeat(400)]: { x: 1, y: 1 },
    },
    modules: [],
    square: false,
  };
  return doc as unknown as HarnessDoc;
}

describe("a drawing in pieces", () => {
  it.each([
    ["the sample", () => sampleDoc(t)],
    ["an empty drawing", emptyDoc],
    ["a nasty one", nasty],
    ["one with empty maps", () => ({ ...emptyDoc(), schematic: {}, meta: {} }) as unknown as HarnessDoc],
  ])("comes back exactly: %s", (_name, make) => {
    const doc = make();
    const before = plain(doc);
    const state = toState(doc);
    expect(plain(doc)).toBe(before);
    expect(JSON.stringify(fromState(state))).toBe(before);
    expect(diff(state, doc)).toEqual([]);
    // and through the wire
    const sent = new Map(JSON.parse(JSON.stringify([...state])) as [string, never][]);
    expect(JSON.stringify(fromState(sent))).toBe(before);
    for (const key of state.keys()) expect(key.length).toBeLessThan(400);
  });
});

describe("a change in place", () => {
  it("keeps every object that goes on existing", () => {
    const doc = sampleDoc(t);
    const state = toState(doc);
    const other = fromState(state);
    const table = other.tables[1]!;
    const row = doc.tables[1]!.rows[2]!;
    const kept = { nodes: doc.nodes, table: doc.tables[1]!, rows: doc.tables[1]!.rows };
    table.rows.splice(1, 1);
    table.rows.unshift(table.rows[0]!.map(() => "new"));
    other.nodes.pop();
    const changes = diff(state, other);
    const after = new Map(state);
    applyTo(after, changes);
    patch(doc, changes, state, after);
    alignFields(doc, after);
    expect(plain(doc)).toBe(JSON.stringify(fromState(after)));
    expect(doc.nodes).toBe(kept.nodes);
    expect(doc.tables[1]).toBe(kept.table);
    expect(doc.tables[1]!.rows).toBe(kept.rows);
    expect(kept.rows.indexOf(row)).toBe(2);
    expect(rowId(row)).toBe(rowId(table.rows[2]!));
    expect(between(state, after)).toHaveLength(changes.length);
  });
});

describe("a row somebody else says is endless", () => {
  it("is cut to what a table can have, in a new drawing and in one that is open", () => {
    const doc = emptyDoc();
    doc.tables.push({ id: "t1", x: 0, y: 0, kind: "table", title: "", head: ["a"], rows: [["1"]] } as never);
    const state = toState(doc);
    const row = rowId(doc.tables[0]!.rows[0]!)!;
    for (const change of [
      { key: `table/t1/row/${row}/length`, value: 3_000_000 },
      { key: cellKey("t1", row, 3_000_000), value: "far out" },
    ]) {
      const after = new Map(state);
      applyTo(after, [change]);
      expect(fromState(after).tables[0]!.rows[0]!.length).toBeLessThanOrEqual(2_000);
      const open = fromState(state);
      const push = vi.spyOn(open.tables[0]!.rows[0]!, "push");
      patch(open, [change], state, after);
      expect(open.tables[0]!.rows[0]!.length).toBeLessThanOrEqual(2_000);
      expect(open.tables[0]!.rows[0]![0]).toBe("1");
      // nor is it made long first and cut afterwards
      expect(push.mock.calls.length).toBeLessThanOrEqual(2_000);
    }
  });

  it("takes a row to be as long as its table when its length is no number of cells", () => {
    for (const value of [-1, 1.5, Number.MAX_VALUE, "3", null]) {
      const doc = sampleDoc(t);
      const state = toState(doc);
      const table = (state.get(orderKey("tables")) as string[])[0]!;
      const row = (state.get(`table/${table}/rows`) as string[])[0]!;
      const width = doc.tables[0]!.head!.length;
      const after = new Map(state);
      applyTo(after, [{ key: `table/${table}/row/${row}/length`, value }]);
      const long = value === Number.MAX_VALUE ? 2_000 : width;
      expect(fromState(after).tables[0]!.rows[0]).toHaveLength(long);
      const open = fromState(state);
      patch(open, [{ key: `table/${table}/row/${row}/length`, value }], state, after);
      expect(open.tables[0]!.rows[0]).toHaveLength(long);
    }
  });
});

describe("three lists made into one", () => {
  it.each([
    ["both add", "abc", "axbc", "abcy", "axbcy"],
    ["both add at one place", "ab", "axb", "ayb", "axyb"],
    ["one takes out, one adds beside it", "abc", "ac", "abxc", "axc"],
    ["one moves, one adds", "abcd", "acbd", "abcxd", "acbxd"],
    ["one moves what the other takes out", "abcd", "dabc", "abc", "abc"],
    ["the same is added twice", "a", "ax", "ax", "ax"],
  ])("%s", (_name, base, mine, theirs, out) => {
    expect(mergeOrder([...base], [...mine], [...theirs]).join("")).toBe(out);
  });
});
