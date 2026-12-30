/**
 * Modules: the boxes a harness plugs into, such as an ECU, a display or an
 * inverter. A module says which net each pin of each of its connectors is for,
 * and a connector of the harness plugged into it is checked against that.
 *
 * The two lists are kept apart on purpose. What the module needs is written on
 * the module and what is wired is written in the cavity table, and neither is
 * ever filled in from the other by itself: a list copied from the one it is
 * compared with would always agree with it.
 */
import { connectorType } from "./connectortypes";
import {
  FACINGS,
  facingVector,
  findNode,
  isSpliceNode,
  nodeDegree,
  tableForNode,
  unmateConnector,
} from "./doc";
import { cell, isFreeRow, tableColumns } from "./cavity";
import type { Facing } from "./doc";
import { uid } from "./ids";
import { netKey, rowNet } from "./netgraph";
import { addNetColumn, assignNet, findNet, netType } from "./nets";
import { asNetType, takesType, typeFromName } from "./nettypes";
import type {
  HarnessDoc,
  HNode,
  Module,
  ModuleBoard,
  ModulePin,
  ModuleSocket,
  Point,
  Rect,
  Table,
  NetType,
} from "./types";

/* ============================ reading a file ============================ */

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : [];

/** One module as a file, or the browser's own store, has it. Null when it is not one. */
export function normalizeModule(raw: unknown): Module | null {
  if (typeof raw !== "object" || raw === null) return null;
  const src = raw as Record<string, unknown>;
  const at = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const ids = new Set<string>();
  const sockets = list(src["sockets"]).map((s): ModuleSocket => {
    let id = str(s["id"]);
    if (!id || ids.has(id)) id = uid("k");
    ids.add(id);
    const type = connectorType(str(s["type"]));
    const written = new Map<string, ModulePin>();
    for (const p of list(s["pins"])) {
      const pin = str(p["pin"]).trim();
      if (!pin || written.has(pin)) continue;
      const board = str(p["board"]).trim();
      const place = str(p["at"]).trim();
      const net = str(p["net"]).trim();
      const takes = net ? undefined : asNetType(p["type"]);
      const suggest = net || takes ? undefined : asNetType(p["suggest"]);
      written.set(pin, {
        pin,
        ...(place ? { at: place } : {}),
        net,
        ...(takes ? { type: takes } : {}),
        ...(suggest ? { suggest } : {}),
        ...(board ? { board } : {}),
      });
    }
    // a pin the type does not have is kept: what somebody wrote is not thrown away for it
    const labels = new Set([...(type?.labels ?? []), ...written.keys()]);
    const socket: ModuleSocket = {
      id,
      name: str(s["name"]),
      type: str(s["type"]),
      pins: [...labels].map((pin) => written.get(pin) ?? { pin, net: "" }),
    };
    const part = str(s["part"]).trim();
    if (part) socket.part = part;
    const node = str(s["node"]);
    if (node) socket.node = node;
    return socket;
  });
  const board = normalizeBoard(src["board"]);
  const side = FACINGS.find((f) => f === src["side"]);
  return {
    id: str(src["id"]) || uid("m"),
    x: at(src["x"]),
    y: at(src["y"]),
    name: str(src["name"]),
    partNumber: str(src["partNumber"]),
    revision: str(src["revision"]),
    maker: str(src["maker"]),
    notes: str(src["notes"]),
    sockets,
    ...(side && side !== "down" ? { side } : {}),
    ...(board ? { board } : {}),
  };
}

function normalizeBoard(raw: unknown): ModuleBoard | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const src = raw as Record<string, unknown>;
  const nets: ModuleBoard["nets"] = {};
  for (const [ref, pins] of Object.entries(src["nets"] ?? {})) {
    if (typeof pins !== "object" || pins === null) continue;
    nets[ref] = Object.fromEntries(
      Object.entries(pins as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }
  return { file: str(src["file"]), date: str(src["date"]), nets };
}

export function normalizeModules(raw: unknown): Module[] | undefined {
  const seen = new Set<string>();
  const modules = list(raw).flatMap((m) => {
    const module = normalizeModule(m);
    if (!module || seen.has(module.id)) return [];
    seen.add(module.id);
    return [module];
  });
  return modules.length ? modules : undefined;
}

/* ============================ making one ============================ */

export const newModule = (name: string): Module => ({
  id: uid("m"),
  x: 0,
  y: 0,
  name,
  partNumber: "",
  revision: "",
  maker: "",
  notes: "",
  sockets: [],
});

/** The pins of a connector type, or `1` to `count` for one that is not in the list. */
export const pinsFor = (typeId: string, count: number): ModulePin[] =>
  (
    connectorType(typeId)?.labels ??
    Array.from({ length: Math.max(1, Math.min(200, Math.floor(count))) }, (_, i) => String(i + 1))
  ).map((pin) => ({ pin, net: "" }));

export function addSocket(module: Module, typeId: string, count = 2): ModuleSocket {
  const taken = new Set(module.sockets.map((s) => s.name));
  let n = 1;
  while (taken.has(`J${n}`)) n++;
  const socket: ModuleSocket = { id: uid("k"), name: `J${n}`, type: typeId, pins: pinsFor(typeId, count) };
  module.sockets.push(socket);
  return socket;
}

/** A copy that stands on its own: new ids, and nothing plugged into it. */
export function copyModule(module: Module): Module {
  const copy = JSON.parse(JSON.stringify(module)) as Module;
  copy.id = uid("m");
  for (const socket of copy.sockets) {
    socket.id = uid("k");
    delete socket.node;
  }
  return copy;
}

/* ============================ shape ============================ */

/** How thick the enclosure is, away from its connectors, with those along the bottom or the top. */
const BODY_H = 110;
/** The end of the enclosure away from the connectors, which has the screws. */
export const CAP = 44;
/** How far a socket stands out of the enclosure. */
const SOCKET_H = 10;
/** How far a plugged connector reaches out of its socket. */
const PLUG_H = 30;
const GAP = 20;
const MIN_W = 200;
const MIN_H = 120;
/** Everything is a multiple of this, so that a cable leaves a plugged connector on the grid. */
const STEP = 20;
const upTo = (v: number): number => Math.ceil(v / STEP) * STEP;
/** Width of a name on the sheet, estimated: the shape of a module cannot wait for a font to be there. */
const nameWidth = (name: string): number => name.length * 7.8;
/** Width of the white plate with the name of the module. */
export const plateWidth = (name: string): number => Math.max(110, name.length * 9 + 28);
/** Room for the names of the sockets inside the edge they are on. */
export const socketNames = (module: Module): number =>
  sideways(module) ? Math.max(0, ...module.sockets.map((s) => s.name.length)) * 6.4 + 16 : 22;

/** The edge of the enclosure its connectors are on. */
export const sideOf = (module: Module): Facing => module.side ?? "down";
const sideways = (module: Module): boolean => module.side === "left" || module.side === "right";

const OPPOSITE: Record<Facing, Facing> = { down: "up", up: "down", left: "right", right: "left" };
/** A quarter turn clockwise. */
const TURNED: Record<Facing, Facing> = { down: "left", left: "up", up: "right", right: "down" };

export interface SocketPlace {
  socket: ModuleSocket;
  /** the edge of the enclosure it is on */
  side: Facing;
  /** the socket itself, on the edge of the enclosure */
  rect: Rect;
  /** the body of the connector plugged into it */
  plug: Rect;
  /** where the node of that connector is: the point its cable leaves from */
  spot: Point;
  /** how far the spot is from the enclosure */
  reach: number;
}

export interface ModuleShape {
  body: Rect;
  sockets: SocketPlace[];
  /** all of it, with room for what is plugged in */
  box: Rect;
}

const labelOf = (node: HNode | undefined): string =>
  node ? [node.name, node.refs].filter(Boolean).join(" ") : "";

/**
 * A module is as long as its connectors need, each as long as its pins need. Names
 * stay level whichever way it is turned: along the bottom or the top they make a
 * connector longer, and on a side they make it reach further out.
 */
export function moduleShape(doc: HarnessDoc, module: Module): ModuleShape {
  const side = sideOf(module);
  const level = !sideways(module);
  const { x, y } = module;
  const sizes = module.sockets.map((socket) => {
    const name = nameWidth(labelOf(socket.node ? findNode(doc, socket.node) : undefined));
    const pins = Math.max(40, Math.min(180, 24 + socket.pins.length * 2.6));
    return {
      long: upTo(level ? Math.max(pins, name + 32) : pins),
      reach: SOCKET_H + (level ? PLUG_H : upTo(Math.max(60, name + 32))),
    };
  });
  const row = sizes.reduce((sum, { long }) => sum + long, 0) + GAP * Math.max(0, sizes.length - 1);
  const w = level
    ? upTo(Math.max(MIN_W, row + GAP * 2, nameWidth(module.name) * 1.2 + 80))
    : upTo(CAP + plateWidth(module.name) + 20 + socketNames(module));
  const h = level ? BODY_H : upTo(Math.max(MIN_H, row + GAP * 2));
  /** What is `from` to `to` out of the edge, and `long` along it from `at`. */
  const out = (at: number, long: number, from: number, to: number): Rect => {
    const deep = to - from;
    if (side === "down") return { x: x + at, y: y + h + from, w: long, h: deep };
    if (side === "up") return { x: x + at, y: y - to, w: long, h: deep };
    if (side === "right") return { x: x + w + from, y: y + at, w: deep, h: long };
    return { x: x - to, y: y + at, w: deep, h: long };
  };
  const edge = level ? w : h;
  // turned like the real thing, so the first connector is at the other end on two of the four sides
  const back = side === "up" || side === "right";
  let along = (edge - row) / 2;
  const sockets = module.sockets.map((socket, i): SocketPlace => {
    const { long, reach } = sizes[i]!;
    const at = back ? edge - along - long : along;
    along += long + GAP;
    const end = out(at + long / 2, 0, reach, reach);
    return {
      socket,
      side,
      rect: out(at, long, 0, SOCKET_H),
      plug: out(at + 3, long - 6, SOCKET_H - 4, reach),
      spot: { x: end.x, y: end.y },
      reach,
    };
  });
  const far = Math.max(SOCKET_H + PLUG_H, ...sizes.map((s) => s.reach));
  const room = out(0, edge, 0, far);
  return {
    body: { x, y, w, h },
    sockets,
    box: {
      x: Math.min(x, room.x),
      y: Math.min(y, room.y),
      w: level ? w : w + far,
      h: level ? h + far : h,
    },
  };
}

/* ============================ queries ============================ */

export const findModule = (doc: HarnessDoc, id: string): Module | undefined =>
  doc.modules?.find((m) => m.id === id);

export const findSocket = (doc: HarnessDoc, moduleId: string, socketId: string): ModuleSocket | undefined =>
  findModule(doc, moduleId)?.sockets.find((s) => s.id === socketId);

export interface Plugged {
  module: Module;
  socket: ModuleSocket;
}

/** The module and the socket a connector is plugged into. */
export function pluggedInto(doc: HarnessDoc, nodeId: string): Plugged | undefined {
  for (const module of doc.modules ?? []) {
    const socket = module.sockets.find((s) => s.node === nodeId);
    if (socket) return { module, socket };
  }
  return undefined;
}

/** The connector type a harness connector is set to, or nothing. */
export const typeOfNode = (doc: HarnessDoc, nodeId: string): string =>
  tableForNode(doc, nodeId)?.connector?.type ?? "";

/** Only the end of a branch plugs in, and not one that is already plugged into another connector. */
const isPlug = (doc: HarnessDoc, node: HNode | undefined): node is HNode =>
  !!node && node.kind === "connector" && !isSpliceNode(node) && !node.mate && nodeDegree(doc, node.id) <= 1;

export type Fit = "yes" | "type" | "no";

/** Whether a connector goes into a socket: it has to be free, and of the same type where both are known. */
export function fits(doc: HarnessDoc, nodeId: string, socket: ModuleSocket): Fit {
  if (!isPlug(doc, findNode(doc, nodeId)) || (socket.node && socket.node !== nodeId)) return "no";
  const type = typeOfNode(doc, nodeId);
  return !type || !socket.type || type === socket.type ? "yes" : "type";
}

/** The free socket a connector held at `at` would go into, with whether it fits. */
export function socketNear(
  doc: HarnessDoc,
  nodeId: string,
  at: Point,
): (Plugged & { place: SocketPlace; fit: Exclude<Fit, "no"> }) | undefined {
  for (const module of doc.modules ?? []) {
    for (const place of moduleShape(doc, module).sockets) {
      const { rect, spot, socket, side, reach } = place;
      const away = facingVector(side);
      const past = (at.x - spot.x) * away.x + (at.y - spot.y) * away.y;
      const off = Math.abs((at.x - spot.x) * away.y + (at.y - spot.y) * away.x);
      if (off > (away.x ? rect.h : rect.w) / 2 + 10 || past < -reach - 30 || past > 45) continue;
      const fit = fits(doc, nodeId, socket);
      if (fit !== "no") return { module, socket, place, fit };
    }
  }
  return undefined;
}

/* ============================ changes ============================ */

/** Plugs a connector in, taking it out of wherever it was. */
export function plugIn(doc: HarnessDoc, nodeId: string, moduleId: string, socketId: string): boolean {
  const socket = findSocket(doc, moduleId, socketId);
  if (!socket) return false;
  unmateConnector(doc, nodeId);
  if (fits(doc, nodeId, socket) !== "yes") return false;
  for (const m of doc.modules ?? []) for (const s of m.sockets) if (s.node === nodeId) delete s.node;
  socket.node = nodeId;
  syncModules(doc);
  return true;
}

/** Takes a connector out of the module it is in. With `clear` it moves away, so that it can be seen to be out. */
export function unplug(doc: HarnessDoc, nodeId: string, clear = false): boolean {
  const at = pluggedInto(doc, nodeId);
  if (!at) return false;
  delete at.socket.node;
  const node = findNode(doc, nodeId);
  // it was turned to go in, and out of it the cable decides again
  if (node) {
    delete node.facing;
    if (clear) {
      const away = facingVector(sideOf(at.module));
      node.x += away.x * 60;
      node.y += away.y * 60;
    }
  }
  return true;
}

/** Moves a module and everything plugged into it. */
export function moveModule(doc: HarnessDoc, id: string, to: Point): void {
  const module = findModule(doc, id);
  if (!module) return;
  const by = { x: to.x - module.x, y: to.y - module.y };
  module.x = to.x;
  module.y = to.y;
  for (const socket of module.sockets) {
    const node = socket.node ? findNode(doc, socket.node) : undefined;
    if (!node) continue;
    node.x += by.x;
    node.y += by.y;
  }
}

/** Turns a module a quarter clockwise about its middle, with everything plugged into it. */
export function turnModule(doc: HarnessDoc, id: string): void {
  const module = findModule(doc, id);
  if (!module) return;
  const was = moduleShape(doc, module).body;
  const side = TURNED[sideOf(module)];
  if (side === "down") delete module.side;
  else module.side = side;
  const now = moduleShape(doc, module).body;
  // cut and not rounded: four turns then bring it back to exactly where it was
  const half = (d: number): number => Math.trunc(d / STEP) * (STEP / 2);
  module.x += half(was.w - now.w);
  module.y += half(was.h - now.h);
  syncModules(doc);
}

export function deleteModule(doc: HarnessDoc, id: string): void {
  const module = findModule(doc, id);
  if (!module) return;
  for (const { node } of [...module.sockets]) if (node) unplug(doc, node);
  doc.modules = doc.modules!.filter((m) => m.id !== id);
  if (!doc.modules.length) delete doc.modules;
}

/**
 * Lets go of connectors that can no longer be plugged in, and puts the others
 * where their sockets are. Runs after every edit: a module that gets wider, or
 * a connector that gets a longer name, moves the sockets.
 */
export function syncModules(doc: HarnessDoc): void {
  if (!doc.modules) return;
  const used = new Set<string>();
  for (const module of doc.modules) {
    for (const socket of module.sockets) {
      if (!socket.node) continue;
      if (used.has(socket.node) || !isPlug(doc, findNode(doc, socket.node))) delete socket.node;
      else used.add(socket.node);
    }
    for (const { socket, spot, side } of moduleShape(doc, module).sockets) {
      const node = socket.node ? findNode(doc, socket.node) : undefined;
      if (node) Object.assign(node, spot, { facing: OPPOSITE[side] });
    }
  }
  if (!doc.modules.length) delete doc.modules;
}

/* ============================ the check ============================ */

/**
 * - `match`: wired, on the net the module needs or on one of the type it takes
 * - `different`: on another net or type, or wired and on none
 * - `untyped`: wired, on a net whose type nobody has said
 * - `missing`: no wire goes to it, and the module needs that net or the harness has given it one
 * - `shared`: not wired, but another pin on the same net of the board is, and the board joins the two
 * - `unset`: wired, and the module does not say what it is for
 * - `unused`: neither
 */
export type PinVerdict = "match" | "different" | "untyped" | "missing" | "shared" | "unset" | "unused";

export interface PinCheck {
  pin: string;
  verdict: PinVerdict;
  /** what the module needs there: a net, or a type of net */
  need: string;
  /** the type, where any net of it will do */
  type?: NetType;
  /** the nets the harness has there */
  has: string[];
  /** its rows in the cavity table */
  rows: number[];
}

export interface SocketCheck extends Plugged {
  node: HNode;
  table: Table | undefined;
  pins: PinCheck[];
  /** the connector is of another type than the socket takes */
  wrongType: boolean;
}

/** The pins that are wrong, which are the ones marked on the sheet. */
export const wrongPins = (check: SocketCheck): PinCheck[] =>
  check.pins.filter((p) => p.verdict === "different" || p.verdict === "missing");

/** What a row that is marked should be on, and who says so: the module, or the connector it is mated with. */
export interface PinNeed {
  net: string;
  mate?: string;
  /** the other half has no such pin */
  absent?: boolean;
}

/** By table, the rows that are not on what a module needs them on, with what that is. */
export function neededNets(checks: readonly SocketCheck[]): Map<string, Map<number, PinNeed>> {
  const out = new Map<string, Map<number, PinNeed>>();
  for (const check of checks) {
    if (!check.table) continue;
    const rows = wrongPins(check).flatMap(({ rows, need }) =>
      rows.map((row) => [row, { net: need }] as const),
    );
    if (rows.length) out.set(check.table.id, new Map(rows));
  }
  return out;
}

export const hasProblem = (check: SocketCheck): boolean => check.wrongType || wrongPins(check).length > 0;

/** The type of a net by its name, whether or not the list has it. */
export const typeOf = (doc: HarnessDoc, name: string): NetType | undefined => {
  const net = findNet(doc, name);
  return net ? netType(net) : typeFromName(name);
};

/**
 * A pin that takes a type is there to be used and not to be filled: with nothing
 * on it there is nothing wrong. Which pins have to be wired is said by asking
 * for a net.
 */
function typeVerdict(doc: HarnessDoc, takes: NetType, has: readonly string[], wired: boolean): PinVerdict {
  if (!has.length) return wired ? "different" : "unused";
  const right = has.map((name) => takesType(takes, typeOf(doc, name)));
  if (right.includes(false)) return "different";
  if (right.includes(undefined)) return "untyped";
  return wired ? "match" : "missing";
}

/** What the harness has on a pin, with the types where it is the type that counts: `24V_CRT (PWR_24V)`. */
export const hasText = (doc: HarnessDoc, check: PinCheck): string =>
  check.has
    .map((name) => {
      const type = check.type && typeOf(doc, name);
      return type ? `${name} (${type})` : name;
    })
    .join(" + ");

/** What is plugged into a socket, pin by pin against what the module needs. Nothing when it is empty. */
export function checkSocket(doc: HarnessDoc, module: Module, socket: ModuleSocket): SocketCheck | undefined {
  const node = socket.node ? findNode(doc, socket.node) : undefined;
  if (!node) return undefined;
  const table = tableForNode(doc, node.id);
  const cols = table ? tableColumns(table) : {};
  const pins = socket.pins.map(({ pin, net, type: takes }): PinCheck => {
    const rows: number[] = [];
    table?.rows.forEach((row, i) => {
      if (cell(row, cols.cavity) === pin) rows.push(i);
    });
    const has = [
      ...new Map(
        rows
          .map((i) => rowNet(table!.rows[i], cols.net))
          .filter(Boolean)
          .map((name) => [netKey(name), name]),
      ).values(),
    ];
    const wired = rows.some((i) => !isFreeRow(table!.rows[i]!, cols));
    if (takes && !net)
      return { pin, verdict: typeVerdict(doc, takes, has, wired), need: takes, type: takes, has, rows };
    const verdict: PinVerdict = !net
      ? wired || has.length
        ? "unset"
        : "unused"
      : has.some((name) => netKey(name) !== netKey(net)) || (wired && !has.length)
        ? "different"
        : wired
          ? "match"
          : "missing";
    return { pin, verdict, need: net, has, rows };
  });
  // a board gives CAN_H three pins for a harness to use one: the other two are not waiting for a wire
  const reached = new Set(
    socket.pins.flatMap((p, i) =>
      p.net && p.board && pins[i]!.verdict === "match" ? [`${p.board}\n${netKey(p.net)}`] : [],
    ),
  );
  socket.pins.forEach((p, i) => {
    if (pins[i]!.verdict === "missing" && reached.has(`${p.board}\n${netKey(p.net)}`))
      pins[i]!.verdict = "shared";
  });
  const type = table?.connector?.type ?? "";
  return { module, socket, node, table, pins, wrongType: !!type && !!socket.type && type !== socket.type };
}

/** Every connector plugged into a module, checked. */
export const checkModules = (doc: HarnessDoc): SocketCheck[] =>
  (doc.modules ?? []).flatMap((module) =>
    module.sockets.flatMap((socket) => checkSocket(doc, module, socket) ?? []),
  );

/* ============================ filling in ============================ */

/**
 * Puts the nets a module needs on the pins of the connector plugged into it that
 * have none. A pin on another net is left as it is: that is a disagreement, and
 * for a person to settle. Returns how many pins were given one.
 */
export function fillFromModule(
  doc: HarnessDoc,
  moduleId: string,
  socketId: string,
  netHeading: string,
): number {
  const module = findModule(doc, moduleId);
  const socket = module?.sockets.find((s) => s.id === socketId);
  const table = module && socket ? checkSocket(doc, module, socket)?.table : undefined;
  if (!module || !socket || !table) return 0;
  if (tableColumns(table).net === undefined) addNetColumn(doc, netHeading, table.id);
  let filled = 0;
  for (const pin of checkSocket(doc, module, socket)!.pins) {
    const row = pin.rows[0];
    if (!pin.need || pin.type || pin.has.length || pin.verdict === "shared" || row === undefined) continue;
    assignNet(doc, table.id, row, pin.need);
    filled++;
  }
  return filled;
}

/** Says what a pin is for: one net, any net of a type, or nothing yet. */
export function setPin(pin: ModulePin, to: { net?: string; type?: NetType }): void {
  pin.net = to.net ?? "";
  delete pin.suggest;
  if (to.type && !pin.net) pin.type = to.type;
  else delete pin.type;
}

/** Whether anything has been said about what a pin is for. */
export const isPinSet = (pin: ModulePin): boolean => !!pin.net || !!pin.type;

export interface PinListResult {
  /** pins that were given something */
  set: number;
  /** pins the connector does not have */
  unknown: string[];
}

/**
 * Reads a list of pins into a socket, a line for each: pin and net, or pin, name
 * on the board and net. With two columns the second is the net when the drawing
 * has one called that, and the name on the board when it has not, so that no net
 * is ever made up from a list. A type of net may stand where the net does. Tabs, commas and semicolons all divide.
 */
export function applyPinList(doc: HarnessDoc, socket: ModuleSocket, text: string): PinListResult {
  const byPin = new Map(socket.pins.map((p) => [p.pin.toLowerCase(), p]));
  const result: PinListResult = { set: 0, unknown: [] };
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  lines.forEach((line, i) => {
    const cells = line.split(/[\t;,]/).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
    const [label = "", second = "", third = ""] = cells;
    if (!label) return;
    const pin = byPin.get(label.toLowerCase());
    if (!pin) {
      // the first line may well be headings
      if (i > 0 || /^\d/.test(label)) result.unknown.push(label);
      return;
    }
    const net = findNet(doc, third || second);
    const type = net ? undefined : asNetType((third || second).toUpperCase());
    if (net) setPin(pin, { net: net.name });
    else if (type) setPin(pin, { type });
    const board = third || !(net || type) ? second : "";
    if (board) pin.board = board;
    if (net || type || board) result.set++;
  });
  return result;
}
