/**
 * Whether an edit still means what it meant, now that somebody else has changed
 * the drawing under it.
 *
 * Nobody is asked to settle a clash, so an edit that is let through has to be
 * exactly what its author saw. In doubt it is dropped: doing it again costs a
 * moment, and a wire on the wrong pin costs a car.
 *
 * The rules look at what was changed and are quick. After them the whole result
 * is worked out and looked at, in `audit.ts`, which does not know the rules.
 */
import { canLine } from "@/core/cansplice";
import { notesTable } from "@/core/doc";
import { cavityTables, tableColumns } from "@/core/cavity";
import { isWireList } from "@/core/sheetlist";
import { wireUnitOf } from "@/core/wiresize";
import { aboutTheSame } from "./about";
import { audit } from "./audit";
import type { Drawing } from "./drawing";
import {
  between,
  entryKey,
  isLayout,
  isOrder,
  mergeOrder,
  orderKey,
  placeOf,
  refOf,
  refsIn,
  same,
  type EntryKind,
  type ListName,
  type Pieces,
  type Place,
} from "./state";
import {
  entryOf,
  groundedAt,
  measuredOn,
  asWord,
  namedBy,
  namedIn,
  pointsTo,
  rowOf,
  rowsMeant,
  toldOtherwise,
  wordsIn,
} from "./refers";
import type { Change, Json, Key, State } from "./types";
import { rowAt, type WireEnd } from "./wiring";

/** An edit, and what happened to the drawing meanwhile. */
export interface Meeting {
  mine: readonly Change[];
  /** the drawing the edit was made on, and what it made of it */
  from: Drawing;
  made: Drawing;
  /** what others changed */
  theirs: readonly Change[];
  /** the drawing as it was before they did, which is what somebody decided on */
  seen: Drawing;
  /** and as it is now */
  to: Drawing;
  /** it takes an edit back, which puts things where they were only if they have not been moved since */
  undo?: boolean;
  /** the row was held on to while the others changed the table, and not its number */
  anchored?: boolean;
  /**
   * Of an edit that is on today's drawing already: whether it was all made there, by a menu or
   * a field, and reads what they changed as well. A drag may have done half of it before that.
   */
  atOnce?: boolean;
}

/** Why an edit cannot be kept, and which of their changes, or which rows, that is about. */
export interface Objection {
  what: "changed" | "gone" | "moved" | "clash";
  keys: Key[];
}

/* ============================ reading changes ============================ */

export interface Seen {
  key: Key;
  value: Json | undefined;
  place: Place;
}

const read = (changes: readonly Change[]): Seen[] =>
  changes.map(({ key, value }) => ({ key, value, place: placeOf(key) }));

const KIND_LIST: Readonly<Record<EntryKind, ListName>> = {
  node: "nodes",
  segment: "segments",
  inline: "inlines",
  table: "tables",
  module: "modules",
  net: "nets",
  cable: "cables",
};

/** What some changes take away: entries as `node/n4`, rows as `t2/r7`. */
export interface Removed {
  entries: Set<string>;
  rows: Set<string>;
}

function removed(changes: readonly Seen[], before: Pieces): Removed {
  const entries = new Set<string>();
  const rows = new Set<string>();
  for (const { key, value, place } of changes) {
    if (place.on !== "order" && place.on !== "rows") continue;
    const left = new Set(Array.isArray(value) ? (value as string[]) : []);
    for (const ref of refsIn(before, key)) {
      if (left.has(ref)) continue;
      if (place.on === "rows") rows.add(rowAt(place.ref, ref));
      else entries.add(`${kindOf(place.list)}/${ref}`);
    }
  }
  return { entries, rows };
}

const kindOf = (list: ListName): EntryKind =>
  (Object.keys(KIND_LIST) as EntryKind[]).find((kind) => KIND_LIST[kind] === list)!;

/** Fields that are only words, or a measure, and that no wire depends on. */
const WORDS: Readonly<Partial<Record<EntryKind, readonly string[]>>> = {
  node: ["refs"],
  segment: ["len", "refs"],
  inline: ["text", "color", "seg", "id"],
};

/** Whether a change to a connector's type is only about its picture. */
const onlyPicture = (field: string, before: Json | undefined, after: Json | undefined): boolean => {
  const type = (v: Json | undefined): unknown => (v as { type?: unknown } | undefined)?.type;
  return field === "connector" && before !== undefined && after !== undefined && type(before) === type(after);
};

/** The wire of a CAN bus that a text names. */
const lineIn = (text: Json | undefined): unknown => canLine(typeof text === "string" ? text : "");

/** Whether a cell says something about a wire: one that says in words what it is for may, on a CAN bus. */
function inWire({ key, value, place }: Seen, before: Pieces, drawings: readonly Drawing[]): boolean {
  if (place.on !== "cell") return false;
  const roles = drawings.map((d) => d.role(place));
  if (roles.includes("wiring")) return true;
  return roles.includes("signal") && !same(lineIn(before.get(key)), lineIn(value));
}

/** Whether a change is about what is wired to what, or about what that is read from. A field nobody knows is. */
function matters(seen: Seen, before: Pieces, drawings: readonly Drawing[]): boolean {
  const { key, value, place } = seen;
  if (isLayout(key) || place.on === "meta") return false;
  if (place.on === "cell") {
    return drawings.some((d) => d.role(place) === "name") || inWire(seen, before, drawings);
  }
  if (place.on !== "entry") return true;
  return !WORDS[place.kind]?.includes(place.field) && !onlyPicture(place.field, before.get(key), value);
}

/** Whether both sides wrote the same, which is no quarrel. */
const agrees = (mine: ReadonlyMap<Key, Json | undefined>, { key, value }: Seen): boolean =>
  mine.has(key) && same(mine.get(key), value);

const valuesOf = (changes: readonly Change[]): Map<Key, Json | undefined> =>
  new Map(changes.map(({ key, value }) => [key, value]));

const isCounted = (place: Place, m: Meeting): boolean =>
  place.on === "cell" && [m.from, m.made, m.to].some((d) => d.role(place) === "counted");

/* ============================ the rules ============================ */

/** 1: they changed the very thing I changed, to something else. */
function sameKey(m: Meeting): Key[] {
  const mine = valuesOf(m.mine);
  return read(m.theirs)
    .filter(({ key, value, place }) => {
      if (!mine.has(key) || isOrder(key) || isCounted(place, m)) return false;
      if (m.undo) return true;
      return !isLayout(key) && !same(mine.get(key), value);
    })
    .map(({ key }) => key);
}

/** What a change of mine refers to. Something picked from a list may be called something else in it by now. */
const meant = (m: Meeting, place: Place, value: Json | undefined): string[] => [
  ...pointsTo(m.made, place, value),
  ...rowsMeant(m.seen, place, value),
];

/** 2: what I changed is gone, or what I delete is in use. */
function gone(m: Meeting): Key[] {
  const mine = read(m.mine);
  const theirs = read(m.theirs);
  const byMe = removed(mine, m.from.state);
  const byThem = removed(theirs, m.seen.state);
  const out: Key[] = [];
  const inside = (place: Place, by: Removed): boolean =>
    by.entries.has(entryOf(place) ?? "") || by.rows.has(rowOf(place) ?? "");

  for (const { place, value } of mine) {
    if (inside(place, byMe)) continue;
    if (
      inside(place, byThem) ||
      meant(m, place, value).some((x) => byThem.entries.has(x) || byThem.rows.has(x))
    )
      out.push(...keysOfRemoval(place, meant(m, place, value), byThem));
  }
  // a thing they took away does not come back under another name, nor as a row of a file
  for (const { key, place, value } of mine) {
    if ((place.on !== "order" && place.on !== "rows") || !Array.isArray(value)) continue;
    const had = refsIn(m.from.state, key);
    const has = new Set(value as string[]);
    if (value.every((ref) => had.includes(ref as string))) continue;
    for (const ref of had) {
      const [at, taken] =
        place.on === "rows"
          ? [rowAt(place.ref, ref), byThem.rows]
          : [`${kindOf(place.list)}/${ref}`, byThem.entries];
      if (has.has(ref) || !taken.has(at)) continue;
      out.push(place.on === "rows" ? `table/${place.ref}/row/${ref}/0` : `${at}/id`);
    }
  }
  // a table that is read in from a file says which rows there are, and does not know of theirs
  const readIn = new Set(
    mine.flatMap(({ key, place, value }) => {
      if (place.on !== "rows" || !Array.isArray(value)) return [];
      const had = new Set(refsIn(m.from.state, key));
      const has = value as string[];
      return has.length && had.size && !has.some((ref) => had.has(ref)) ? [key] : [];
    }),
  );
  for (const seen of theirs) {
    const { key, place, value } = seen;
    if (readIn.has(key)) out.push(key);
    if (isLayout(key) || inside(place, byThem) || isCounted(place, m)) continue;
    if (
      inside(place, byMe) ||
      pointsTo(m.to, place, value).some((x) => byMe.entries.has(x) || byMe.rows.has(x))
    )
      out.push(key);
  }
  return out;
}

/** The lists they took out of what one of my changes is about. */
function keysOfRemoval(place: Place, refers: readonly string[], by: Removed): Key[] {
  const about = [entryOf(place), rowOf(place), ...refers];
  return about.flatMap((x) => {
    if (!x) return [];
    if (by.entries.has(x)) return [`${x}/id`];
    return by.rows.has(x) ? [`table/${x.replace("/", "/row/")}/0`] : [];
  });
}

/** What a wiring edit is read from: change any of it and the edit may mean another wire. */
interface Surroundings {
  /** the rows I write in */
  touched: Set<string>;
  /** the pins that I say the net of */
  nets: Set<string>;
  rows: Set<string>;
  tables: Set<string>;
  nodes: Set<string>;
  /** connectors that a branch, a mate or a module is put on or taken off */
  joints: Set<string>;
  /** nets and cables */
  named: Set<string>;
}

function surroundings(m: Meeting): Surroundings | null {
  const touched = new Set<string>();
  const near: Surroundings = {
    touched,
    nets: new Set(),
    rows: new Set(),
    tables: new Set(),
    nodes: new Set(),
    joints: new Set(),
    named: new Set(),
  };
  const drawings = [...new Set([m.seen, m.from, m.made, m.to])];
  const mine = read(m.mine);
  for (const seen of mine) {
    const { key, value, place } = seen;
    if (place.on === "cell") {
      if (!inWire(seen, m.from.state, drawings)) continue;
      const at = rowAt(place.ref, place.row);
      touched.add(at);
      const table = m.made.table(place.ref);
      const pin = m.seen.wiring.ends.get(at)?.pin;
      if (pin && table && tableColumns(table).net === place.col) near.nets.add(pin);
    } else if (
      place.on === "entry" &&
      ["node.mate", "segment.a", "segment.b", "module.sockets"].includes(`${place.kind}.${place.field}`)
    ) {
      for (const [drawing, v] of [
        [m.from, m.from.state.get(key)],
        [m.made, value],
      ] as const) {
        for (const at of pointsTo(drawing, place, v)) if (at.startsWith("node/")) near.joints.add(at);
      }
      if (place.kind === "node") near.joints.add(`node/${place.ref}`);
    } else if (place.on === "entry" && place.field === "grounds") {
      for (const d of drawings) {
        for (const { table, row, owner } of groundedAt(d, value)) {
          near.rows.add(rowAt(table, row));
          near.tables.add(table);
          near.nodes.add(owner);
        }
      }
    }
  }
  if (!touched.size && !near.joints.size && !near.rows.size) return null;

  const around = (end: WireEnd): void => {
    near.rows.add(rowAt(end.table, end.row));
    near.tables.add(end.table);
    near.nodes.add(end.owner);
    // the other wires of the pin, in every drawing: one of them may be as new as this one,
    // and two people must not put a pin on two nets. A wire may be written at its far end only
    for (const { wiring } of drawings) {
      for (const pin of [end.pin, end.aim ?? end.pin]) {
        for (const other of [...(wiring.pins.get(pin) ?? []), ...(wiring.aimed.get(pin) ?? [])]) {
          near.rows.add(rowAt(other.table, other.row));
          near.tables.add(other.table);
          for (const node of other.reaches) near.nodes.add(node);
        }
      }
    }
  };
  for (const at of touched) {
    near.rows.add(at);
    near.tables.add(at.slice(0, at.indexOf("/")));
    for (const d of drawings) {
      const end = d.wiring.ends.get(at);
      if (!end) continue;
      around(end);
      const far = end.far ? d.wiring.ends.get(end.far) : undefined;
      if (far) around(far);
      for (const node of end.reaches) near.nodes.add(node);
      for (const named of namedIn(d, end)) near.named.add(named);
    }
  }
  return near;
}

const TABLE_FACE = ["title", "head", "node", "kind", "autoLink", "connector", "spliced"];
const NODE_FACE = ["name", "style", "kind", "mate", "id"];

/** Whether a table is of a connector a wire of mine goes to: a wire to all of it has no row there. */
const typeOfReached = (m: Meeting, near: Surroundings, ref: string): boolean => {
  const node = m.to.table(ref)?.node;
  return !!node && near.nodes.has(`node/${refOf(node)}`);
};

/** What the wire of a row goes to, and went to. */
const reachesOf = (m: Meeting, row: string): string[] =>
  [m.seen, m.to].flatMap((d) => d.wiring.ends.get(row)?.reaches ?? []);

/** The rows some changes write in, each with one of them. */
const rowsWritten = (changes: readonly Change[]): [string, Key][] => [
  ...new Map(
    read(changes).flatMap(({ key, place }): [string, Key][] => {
      const row = rowOf(place);
      return row ? [[row, key]] : [];
    }),
  ),
];

/**
 * Rows that one of us writes in and that the other makes the row of another pin,
 * by giving it another cavity, or its table another connector.
 */
function otherPins(m: Meeting): Key[] {
  const pin = (drawing: Drawing, row: string): string | undefined => drawing.wiring.ends.get(row)?.pin;
  type Step = readonly [Drawing, Drawing];
  const [mine, theirs]: Step[] = [
    [m.from, m.made],
    [m.seen, m.to],
  ];
  // the pin it is given, unless it is not given another one
  const given = ([before, after]: Step, row: string): string | null => {
    const [was, is] = [pin(before, row), pin(after, row)];
    return was && is && was !== is ? is : null;
  };
  const clash = (writes: readonly Change[], own: Step, others: Step): Key[] =>
    rowsWritten(writes).flatMap(([row, key]) => {
      const to = given(others, row);
      return to && to !== given(own, row) ? [key] : [];
    });
  return [...clash(m.mine, mine!, theirs!), ...clash(m.theirs, theirs!, mine!)];
}

/**
 * The splices that a wire of mine goes to and that were on another net, or on none, when I
 * decided on that. A splice has no pins to look at: its nets are those of the wires to it.
 */
function otherNets(m: Meeting, { touched }: Surroundings): Set<string> {
  const splices = new Set(
    [...touched].flatMap((row) => {
      const end = m.made.wiring.ends.get(row);
      return end && !end.far ? end.reaches : [];
    }),
  );
  const netsOf = (drawing: Drawing): Set<string> => {
    const nets = new Set<string>();
    for (const end of splices.size ? drawing.wiring.ends.values() : []) {
      if (touched.has(rowAt(end.table, end.row))) continue;
      const net = namedIn(drawing, end).find((name) => name.startsWith("net/"));
      if (net) for (const splice of end.reaches) if (splices.has(splice)) nets.add(`${splice} ${net}`);
    }
    return nets;
  };
  const [was, is] = [netsOf(m.seen), netsOf(m.to)];
  const others = [...was, ...is].filter((net) => !was.has(net) || !is.has(net));
  return new Set([...splices].filter((splice) => others.some((net) => net.startsWith(`${splice} `))));
}

/** 3: they changed what a wire of mine is read from. */
function neighbourhood(m: Meeting): Key[] {
  const mine = valuesOf(m.mine);
  // a cell goes by the number of its column, whatever is in it
  const written = new Set(
    m.mine.flatMap(({ key }) => (key.includes("/row/") ? [entryOf(placeOf(key))!] : [])),
  );
  const [typed, reordered] = [new Set<string>(), new Set<string>()];
  for (const { key, place, value } of read(m.mine)) {
    if (place.on === "rows") reordered.add(place.ref);
    if (place.on === "entry" && place.field === "connector") {
      if (!onlyPicture(place.field, m.from.state.get(key), value)) typed.add(place.ref);
    }
  }
  const near = surroundings(m);
  const renetted = near && otherNets(m, near);
  // a length, and how far along a label is, are from one end to the other
  const [measured, joined] = [new Set<string>(), new Set<string>()];
  const renumbered = new Set<string>();
  for (const { place, key } of read(m.mine)) {
    for (const branch of measuredOn(m.made, place)) measured.add(branch);
    if (isWire(place)) joined.add(entryOf(place)!);
    if (place.on === "cell" && place.col === 0 && m.from.state.has(key)) renumbered.add(rowOf(place)!);
  }
  // a bare size is in the unit of the drawing, which an old one only says in a heading
  const otherUnit =
    wireUnitOf(m.seen.doc) !== wireUnitOf(m.to.doc) &&
    read(m.mine).some((seen) => matters(seen, m.from.state, [m.from, m.made]));
  // wires that are cut along with a branch have to run through it
  const cut = !!near?.touched.size && read(m.mine).some((x) => isWire(x.place) && m.from.state.has(x.key));
  const chosen = new Set(read(m.mine).flatMap(({ place, value }) => meant(m, place, value)));
  const boxes = new Set(
    read(m.mine).flatMap(({ place, value }) =>
      place.on === "schematic" ? pointsTo(m.made, place, value) : [],
    ),
  );
  const isName = (place: Place): boolean =>
    place.on === "cell" &&
    [m.seen, m.to].some(
      (d) => d.role(place) === "name" || (place.col === 0 && d.table(place.ref) === notesTable(d.doc)),
    );
  const about = read(m.theirs)
    .filter((seen) => {
      const { place, value, key } = seen;
      if (place.on === "entry" && place.field === "head" && (otherUnit || written.has(`table/${place.ref}`)))
        return true;
      if (otherUnit && key === orderKey("tables")) return true;
      if (isWire(place) && (cut || measured.has(entryOf(place)!))) return true;
      if (measuredOn(m.to, place).some((branch) => joined.has(branch)) && !agrees(mine, seen)) return true;
      // the note that they mean had another number, or the connector whose box I put somewhere another name
      if (place.on === "entry" && place.field === "refs")
        return pointsTo(m.to, place, value).some((row) => renumbered.has(row));
      if (place.on === "entry" && place.field === "name" && boxes.has(entryOf(place)!)) return true;
      // the type of a connector says which pins it has
      if (place.on === "rows" && typed.has(place.ref)) return true;
      if (place.on === "entry" && place.field === "connector" && reordered.has(place.ref))
        return !onlyPicture(place.field, m.seen.state.get(key), value);
      // a housing or a contact I chose is called something else
      if (chosen.has(rowOf(place) ?? "") && isName(place) && !agrees(mine, seen)) return true;
      if (!near || !matters(seen, m.seen.state, [m.seen, m.to]) || agrees(mine, seen)) return false;
      if (place.on === "cell") {
        const at = rowAt(place.ref, place.row);
        return near.rows.has(at) || reachesOf(m, at).some((splice) => renetted!.has(splice));
      }
      if (place.on === "doc") return place.field === "wireUnit" || place.field === "defaults";
      if (place.on !== "entry") return false;
      const entry = `${place.kind}/${place.ref}`;
      if (place.kind === "table") {
        if (place.field === "connector" && typeOfReached(m, near, place.ref)) return true;
        return near.tables.has(place.ref) && TABLE_FACE.includes(place.field);
      }
      if (place.kind === "node" && NODE_FACE.includes(place.field))
        return near.nodes.has(entry) || near.joints.has(entry);
      if (place.field === "grounds") {
        const at = [...groundedAt(m.seen, m.seen.state.get(key)), ...groundedAt(m.to, value)];
        if (at.some(({ table, row }) => near.touched.has(rowAt(table, row)))) return true;
      }
      if (place.kind === "net" || place.kind === "cable") return near.named.has(entry);
      // a net that is filled in from a module at once is the one it says now
      if (!m.atOnce && place.kind === "module" && place.field === "sockets") {
        if (toldOtherwise(m.seen.state.get(key), value).some((pin) => near.nets.has(pin))) return true;
      }
      // a branch or a module that is at one of the connectors now, or was
      return [...pointsTo(m.to, place, value), ...pointsTo(m.seen, place, m.seen.state.get(key))].some(
        (node) => near.joints.has(node),
      );
    })
    .map(({ key }) => key);
  return [...about, ...otherPins(m)];
}

/**
 * 4: I changed what things are, and that can be read by any wire: by those that are
 * about the same things. Half of a drag is not looked at any further, and so none may be.
 */
function structure(m: Meeting): Key[] {
  const mine = read(m.mine);
  const byMe = removed(mine, m.from.state);
  const changed = mine.filter((seen) => {
    const { key, place } = seen;
    if (place.on === "cell") return m.from.role(place) === "name" && m.from.state.has(key);
    // something new is not a change to anything
    if (place.on === "entry" && !m.from.state.has(entryKey(place.kind, place.ref, idField(place.kind))))
      return false;
    return !isWire(place) && matters(seen, m.from.state, [m.from]);
  });
  // a wire list that is put on the sheet is made from all the wires there are, and their lengths
  const lists = mine.some(({ place, value }) => {
    const table = place.on === "rows" && value !== undefined && m.made.table(place.ref);
    return table && isWireList(table);
  });
  if (!changed.length && !lists && !byMe.entries.size && !byMe.rows.size) return [];
  const own = valuesOf(m.mine);
  const isAbout = m.atOnce === false || lists ? () => true : aboutTheSame(m, changed, byMe);
  return read(m.theirs)
    .filter(
      (seen) =>
        (matters(seen, m.seen.state, [m.seen, m.to]) || (lists && isLength(seen.place))) &&
        !agrees(own, seen) &&
        isAbout(seen),
    )
    .map(({ key }) => key);
}

const idField = (kind: EntryKind): string => (kind === "net" || kind === "cable" ? "name" : "id");

const isLength = (place: Place): boolean =>
  place.on === "entry" && place.kind === "segment" && place.field === "len";

/** The ends of a branch are wiring and not structure: drawing one is an everyday thing. */
const isWire = (place: Place): boolean =>
  place.on === "entry" && place.kind === "segment" && (place.field === "a" || place.field === "b");

/**
 * Tells of a row whether they took its wire off a splice that I bring one to. It may be the
 * wire I had in hand, and a splice has no row to say that it is not there any more.
 */
function takenOff(m: Meeting, mine: readonly Seen[]): (row: string) => boolean {
  const splicesOf = (drawing: Drawing, row: string): string[] => {
    const end = drawing.wiring.ends.get(row);
    return end && !end.aim ? end.reaches : [];
  };
  const brought = new Set(
    mine.flatMap(({ place }) => {
      const row = rowOf(place);
      const had = row ? splicesOf(m.from, row) : [];
      return row ? splicesOf(m.made, row).filter((splice) => !had.includes(splice)) : [];
    }),
  );
  return (row) =>
    brought.size > 0 &&
    splicesOf(m.seen, row).some((splice) => brought.has(splice) && !splicesOf(m.to, row).includes(splice));
}

/** 6: a menu, a dialog or a drag remembers a row number, a name or a wire, and that is something else now. */
function positions(m: Meeting): Key[] {
  const mine = read(m.mine).filter(
    ({ key }) => !isLayout(key) || key.startsWith("schematic/") || isOrder(key),
  );
  if (!mine.length) return [];
  const tables = new Set(
    mine.flatMap(({ place }) => (entryOf(place)?.startsWith("table/") ? [entryOf(place)!] : [])),
  );
  const byName = mine.some(
    (seen) => seen.key.startsWith("schematic/") || matters(seen, m.from.state, [m.from, m.made]),
  );
  const isTakenOff = takenOff(m, mine);
  const words = wordsOf(m, mine);
  const mentioned = (names: readonly (Json | undefined)[]): boolean =>
    names.some((name) => typeof name === "string" && words.has(asWord(name)));
  return read(m.theirs)
    .filter(({ key, value, place }) => {
      if (place.on === "rows") return !m.anchored && tables.has(`table/${place.ref}`);
      if (place.on === "cell") return isTakenOff(rowAt(place.ref, place.row));
      if (place.on !== "entry") return false;
      if (place.kind === "table") {
        if (tables.has(`table/${place.ref}`) && ["head", "title", "kind"].includes(place.field)) return true;
        // whose pins these are: a table that has no connector goes by its title
        if (place.field !== "title" && place.field !== "node") return false;
        const [was, is] = [m.seen, m.to].map((d) => ownerOf(d, place.ref));
        return was !== is && mentioned([was, is]);
      }
      if (place.field !== "name" || !byName) return false;
      const before = m.seen.state.get(key);
      // a name is in the way of somebody who writes it, or takes it out. A drag may still be going by any
      if (!before || !value || m.atOnce) return mentioned([before, value]);
      return ["node", "net", "cable"].includes(place.kind);
    })
    .map(({ key }) => key);
}

/** The name of the connector that a table has the pins of. */
const ownerOf = (drawing: Drawing, ref: string): string | undefined =>
  cavityTables(drawing.doc).find(({ table }) => table === drawing.table(ref))?.owner;

/** All that my change may mean by its name, whether it writes the name or takes it out. */
const wordsOf = (m: Meeting, mine: readonly Seen[]): Set<string> =>
  new Set(
    mine.flatMap(({ key, value, place }) =>
      // a list of what there is has the names of all the others in it
      isOrder(key) ? [] : [...wordsIn(m.from.state.get(key)), ...wordsIn(value), ...namedBy(place)],
    ),
  );

/**
 * The rules by name. They are looked up here on every use, which lets a test
 * take one away and show what goes wrong without it.
 */
export const rules = { sameKey, gone, neighbourhood, structure, positions, audit };

const WHAT = { sameKey: "changed", gone: "gone", neighbourhood: "changed", structure: "changed" } as const;

/** The rules that only look at what was changed. */
function objection(m: Meeting): Objection | null {
  for (const rule of ["gone", "sameKey", "neighbourhood", "structure"] as const) {
    const keys = rules[rule](m);
    if (keys.length) return { what: WHAT[rule], keys };
  }
  return null;
}

/**
 * Whether what somebody decided when a menu, an editor or a drag began still
 * holds. The edit is on today's drawing, so there is nothing to put together.
 */
export function stillHolds(m: Meeting): Objection | null {
  const keys = rules.positions(m);
  return keys.length ? { what: "moved", keys } : objection(m);
}

/**
 * For an edit that found nothing to change: what it was after may be what the
 * others took away, or call something else, since the menu was opened.
 */
export function tookAway(m: Meeting): Objection | null {
  const theirs = read(m.theirs);
  const { entries, rows } = removed(theirs, m.seen.state);
  const keys = [
    ...[...entries].map((entry) => `${entry}/id`),
    ...[...rows].map((row) => `table/${row.replace("/", "/row/")}/0`),
  ];
  if (keys.length) return { what: "gone", keys };
  const renamed = theirs.filter(
    ({ key, value, place }) =>
      place.on === "entry" &&
      (place.field === "name" || place.field === "title") &&
      value !== undefined &&
      m.seen.state.has(key),
  );
  return renamed.length ? { what: "changed", keys: renamed.map(({ key }) => key) } : null;
}

/** My edit on their drawing, or why it does not go there. */
export function rebase(m: Meeting): { changes: Change[]; result: Drawing } | { objection: Objection } {
  const no = objection(m);
  if (no) return { objection: no };
  const merged = merge(m);
  return rules.audit(m, m.to.with(merged));
}

/** My changes as they are on their drawing, without what they already did. */
function merge(m: Meeting): Change[] {
  const wanted: State = new Map();
  const keys: Key[] = [];
  for (const { key, value } of m.mine) {
    keys.push(key);
    let next = value;
    if (isOrder(key)) {
      const list = mergeOrder(refsIn(m.from.state, key), refsIn(m.made.state, key), refsIn(m.to.state, key));
      next = list.length || value !== undefined ? list : undefined;
    }
    if (next !== undefined) wanted.set(key, next);
  }
  return between(m.to.state, wanted, keys);
}
