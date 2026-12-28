/**
 * Reading a board's netlist into a module: which net is on each pin of its
 * connectors, as the schematic has it.
 *
 * The file is the Protel netlist that Altium Designer writes: a block in square
 * brackets for each part (reference, footprint, comment) and one in round
 * brackets for each net (its name, then a pin to a line). It is plain text and
 * says exactly what is connected, so nothing here is guessed at. What it does
 * not say is a pin with nothing on it: that one is simply not there.
 */
import { BOARD_HEADERS, connectorType } from "./connectortypes";
import { uid } from "./ids";
import { isPinSet, setPin } from "./modules";
import { netKey } from "./netgraph";
import { isCan, typeFromName } from "./nettypes";
import type { HarnessDoc, Module, ModulePin, ModuleSocket, NetType } from "./types";

export interface BoardPart {
  /** its reference on the board, e.g. `J1` */
  ref: string;
  footprint: string;
  comment: string;
  /** the net on each of its pins; one with nothing on it is not there */
  pins: Map<string, string>;
}

export type Netlist = Map<string, BoardPart>;

/** Reads the file. Null when it is not a Protel netlist. */
export function parseNetlist(text: string): Netlist | null {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const parts: Netlist = new Map();
  const nets: string[][] = [];
  let block: string[] | null = null;
  let closes = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!block) {
      if (line === "[" || line === "(") {
        block = [];
        closes = line === "[" ? "]" : ")";
      }
    } else if (line === closes) {
      if (closes === ")") nets.push(block.filter(Boolean));
      else if (block[0]) {
        const [ref, footprint = "", comment = ""] = block as [string, string?, string?];
        parts.set(ref, { ref, footprint, comment, pins: new Map() });
      }
      block = null;
    } else block.push(line);
  }
  if (!parts.size || !nets.length) return null;

  for (const [name, ...nodes] of nets) {
    for (const node of nodes) {
      // both a reference and a pin may have a dash in them: `JTAG-A4-B9` is pin A4-B9 of JTAG
      for (let at = node.lastIndexOf("-"); at > 0; at = node.lastIndexOf("-", at - 1)) {
        const part = parts.get(node.slice(0, at));
        if (!part) continue;
        part.pins.set(node.slice(at + 1), name!);
        break;
      }
    }
  }
  return parts;
}

/* ============================ what plugs into a part ============================ */

/** A harness connector that goes into a part of a board, and the board pin its pin 1 is on. */
export interface Plug {
  type: string;
  first: number;
}

/**
 * Board connectors that are known, with what goes into them. One may take more
 * than one harness connector, each on a run of pins of its own.
 */
const KNOWN: readonly { part: string; plugs: readonly Plug[] }[] = [
  {
    part: "64372883",
    plugs: [
      { type: "superseal-34", first: 1 },
      { type: "superseal-26", first: 35 },
    ],
  },
  // black, which is what the Cascadia CM200DZ has, and brown
  { part: "5600834801", plugs: [{ type: "cmc-48-black", first: 1 }] },
  { part: "5007620481", plugs: [{ type: "cmc-48-black", first: 1 }] },
  { part: "5007620483", plugs: [{ type: "cmc-48", first: 1 }] },
  ...[...BOARD_HEADERS].map(([part, type]) => ({ part, plugs: [{ type, first: 1 }] })),
];

const bare = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * What goes into a part, going by its part number, wherever the board has it
 * written. Cavities with names, such as A1, are only known where the board uses
 * those names too: how it would count them otherwise is not for us to say.
 */
export function knownPlugs(part: BoardPart): readonly Plug[] | undefined {
  const names = [bare(part.comment), bare(part.footprint)];
  const plugs = KNOWN.find((k) => names.some((name) => name.includes(k.part)))?.plugs;
  const said = ({ type }: Plug): boolean =>
    (connectorType(type)?.labels ?? []).some((label) => /^\d+$/.test(label) || part.pins.has(label));
  return plugs?.every(said) ? plugs : undefined;
}

const CONNECTOR_REF = /^(J|P|X|CN|CON|CONN)\d+[A-Z]?$/i;

/** Whether a part looks like a connector: one that is known, or one called what connectors are called. */
export const looksLikeConnector = (part: BoardPart): boolean =>
  !!knownPlugs(part) || CONNECTOR_REF.test(part.ref);

const byName = new Intl.Collator(undefined, { numeric: true });

/** The parts a harness could plug into, the likely ones first. */
export const boardParts = (netlist: Netlist): BoardPart[] =>
  [...netlist.values()]
    .filter((p) => p.pins.size > 1)
    .sort(
      (a, b) =>
        Number(!!knownPlugs(b)) - Number(!!knownPlugs(a)) ||
        Number(looksLikeConnector(b)) - Number(looksLikeConnector(a)) ||
        byName.compare(a.ref, b.ref),
    );

/** The pins of a part that are contacts: with numbered ones among them, the others are its mounting. */
function contacts(part: BoardPart): string[] {
  const all = [...part.pins.keys()].sort(byName.compare);
  const numbered = all.filter((pin) => /^\d+$/.test(pin));
  return numbered.length ? numbered : all;
}

export const contactCount = (part: BoardPart): number => contacts(part).length;

/* ============================ onto a module ============================ */

/** What the board calls the net on a pin of a socket, or nothing when that pin has none. */
const boardNet = (module: Module, socket: ModuleSocket, at: string | undefined): string =>
  (socket.part && at && module.board?.nets[socket.part]?.[at]) || "";

/** Says what the board calls a pin. What was offered for the name it had goes with that name. */
export function setBoard(pin: ModulePin, name: string): void {
  if (name !== (pin.board ?? "")) delete pin.suggest;
  if (name) pin.board = name;
  else delete pin.board;
}

/**
 * Adds the connectors of a module that a part of its board is, with the net of
 * the board on every pin. A connector of the same type made by hand before, and
 * not yet on any part, is that one and is not made again: the nets given to its
 * pins stay. With no plugs it is one connector with the pins of the part.
 */
export function addBoardPart(module: Module, part: BoardPart, plugs: readonly Plug[]): ModuleSocket[] {
  const board = (module.board ??= { file: "", date: "", nets: {} });
  board.nets[part.ref] = Object.fromEntries(part.pins);
  const make = (type: string, name: string, pins: { pin: string; at: string }[]): ModuleSocket => {
    let socket = module.sockets.find((s) => !s.part && !!type && s.type === type);
    if (!socket) {
      socket = { id: uid("k"), name, type, pins: pins.map(({ pin }) => ({ pin, net: "" })) };
      module.sockets.push(socket);
    }
    socket.part = part.ref;
    const at = new Map(pins.map((p) => [p.pin, p.at]));
    for (const pin of socket.pins) {
      const place = at.get(pin.pin);
      if (place) pin.at = place;
      setBoard(pin, boardNet(module, socket, pin.at));
    }
    return socket;
  };
  if (!plugs.length) {
    return [
      make(
        "",
        part.ref,
        contacts(part).map((pin) => ({ pin, at: pin })),
      ),
    ];
  }
  return plugs.map(({ type, first }) => {
    const labels = connectorType(type)?.labels ?? [];
    // a type that names its cavities is not counted along: where the board uses the same names those are it
    const named = labels.some((label) => part.pins.has(label)) && first === 1;
    const pins = labels.map((pin, i) => ({ pin, at: named ? pin : String(first + i) }));
    const name = plugs.length > 1 ? `${part.ref} ${first}–${first + labels.length - 1}` : part.ref;
    return make(type, name, pins);
  });
}

/** Moves a pin of a socket to another pin of the board. */
export function setBoardPin(module: Module, socket: ModuleSocket, pin: ModulePin, at: string): void {
  if (at.trim()) pin.at = at.trim();
  else delete pin.at;
  setBoard(pin, boardNet(module, socket, pin.at));
}

export interface BoardChange {
  socket: string;
  pin: string;
  from: string;
  to: string;
}

export interface BoardUpdate {
  changes: BoardChange[];
  /** parts the module's connectors are on that the new netlist has not got */
  gone: string[];
}

/**
 * Reads a newer netlist of the same board into the module. What a pin is for
 * follows the net of the board: if CANH has moved to another pin, what was set
 * for it moves there. Where the pins of one board net are for different nets
 * nobody can say which goes where, so a pin that changed is left to be set again.
 */
export function updateBoard(module: Module, netlist: Netlist, file: string, date: string): BoardUpdate {
  const update: BoardUpdate = { changes: [], gone: [] };
  const used = new Set(module.sockets.flatMap((s) => s.part ?? []));
  const nets: Record<string, Record<string, string>> = {};
  for (const ref of used) {
    const part = netlist.get(ref);
    if (part) nets[ref] = Object.fromEntries(part.pins);
    else {
      update.gone.push(ref);
      nets[ref] = module.board?.nets[ref] ?? {};
    }
  }

  /** what each board net is for, or null when its pins are for different things */
  const stands = new Map<string, Suggestion | null>();
  for (const socket of module.sockets) {
    if (!socket.part) continue;
    for (const pin of socket.pins) {
      if (!pin.board || !isPinSet(pin)) continue;
      const use: Suggestion = pin.net ? { net: pin.net } : { type: pin.type! };
      const known = stands.get(pin.board);
      stands.set(pin.board, known === undefined || (known && sameUse(known, use)) ? use : null);
    }
  }

  module.board = { file, date, nets };
  for (const socket of module.sockets) {
    if (!socket.part || update.gone.includes(socket.part)) continue;
    for (const pin of socket.pins) {
      const from = pin.board ?? "";
      const to = boardNet(module, socket, pin.at);
      if (from === to) continue;
      setBoard(pin, to);
      setPin(pin, stands.get(to) ?? {});
      update.changes.push({ socket: socket.name, pin: pin.pin, from, to });
    }
  }
  return update;
}

/** Takes a part of the board off the module, with the connectors that were on it. */
export function dropBoardPart(module: Module, ref: string): void {
  module.sockets = module.sockets.filter((s) => s.part !== ref);
  if (module.board) delete module.board.nets[ref];
}

/** What a pin may be for: a type of net, or one net. */
export type Suggestion = { type: NetType; net?: never } | { net: string; type?: never };

const sameUse = (a: Suggestion, b: Suggestion): boolean =>
  a.type === b.type && netKey(a.net ?? "") === netKey(b.net ?? "");

/**
 * What a pin is probably for: the type chosen for one like it, or what the
 * board's own name for it says, which is its type, or with none in the name, the net of the harness that is spelled the same but for case and
 * punctuation. It is only ever offered, because it is read off a name.
 */
export function suggestedUse(doc: HarnessDoc, pin: ModulePin): Suggestion | undefined {
  if (isPinSet(pin) || !pin.board) return undefined;
  if (pin.suggest) return { type: pin.suggest };
  // the two wires of a bus are both signals, and which is which is what matters
  const type = isCan(pin.board) ? undefined : typeFromName(pin.board);
  if (type) return { type };
  const key = bare(pin.board);
  const same = (doc.nets ?? []).filter((net) => bare(net.name) === key);
  return same.length === 1 ? { net: same[0]!.name } : undefined;
}

/**
 * A name without the number that tells it from others of its kind: `AIN_1` and
 * `AIN_12` are the same. That number is the last one that is not a voltage.
 */
function family(name: string): string {
  const numbers = [...name.matchAll(/\d+v\d*|\d+/gi)].filter(([n]) => !/v/i.test(n));
  const last = numbers[numbers.length - 1];
  return bare(last ? `${name.slice(0, last.index)}#${name.slice(last.index + last[0].length)}` : name);
}

/**
 * A type chosen for one pin is offered to the others of its connector that the
 * board calls alike and that nobody has confirmed yet. Returns how many.
 */
export function suggestLike(socket: ModuleSocket, chosen: ModulePin): number {
  const { board, type } = chosen;
  if (!board || !type) return 0;
  const like = socket.pins.filter((p) => !isPinSet(p) && p.board && family(p.board) === family(board));
  for (const pin of like) pin.suggest = type;
  return like.length;
}
