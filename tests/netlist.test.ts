import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { addSocket, checkModules, newModule, normalizeModule, plugIn, setPin } from "@/core/modules";
import {
  addBoardPart,
  boardParts,
  contactCount,
  dropBoardPart,
  knownPlugs,
  looksLikeConnector,
  parseNetlist,
  setBoardPin,
  suggestLike,
  suggestedUse,
  updateBoard,
} from "@/core/netlist";
import type { Netlist } from "@/core/netlist";
import { star } from "./nethelpers";

const part = (ref: string, footprint: string, comment: string): string =>
  `[\n${ref}\n${footprint}\n${comment}\n\n\n\n]\n`;
const net = (name: string, ...pins: string[]): string => `(\n${name}\n${pins.join("\n")}\n)\n`;

const PARTS =
  part("J1", "64372883", "6437288-3") +
  part("J2", "SD", "MEM2075") +
  part("JTAG", "USB", "USB4105") +
  part("A-1", "HDR", "HDR3") +
  part("U4", "SOIC", "MCP2562") +
  part("R1", "0603", "10k") +
  part("TP1", "TP", "5001");

const FILE =
  PARTS +
  net("AIN0", "J1-1", "R1-1") +
  net("GND", "J1-26", "J1-42", "J1-MH1", "JTAG-A1-B12", "A-1-2", "U4-2", "J2-6") +
  net("24VIN", "J1-35", "J1-36") +
  net("CANH", "J1-51", "J1-52", "J1-53", "U4-7") +
  net("SDCLK", "J2-5", "A-1-1", "TP1-1");

const read = (text = FILE): Netlist => parseNetlist(text)!;

const board = (text = FILE) => {
  const module = newModule("ECU");
  const netlist = read(text);
  const j1 = netlist.get("J1")!;
  const [left, right] = addBoardPart(module, j1, knownPlugs(j1)!);
  return { module, netlist, left: left!, right: right! };
};

describe("reading a netlist", () => {
  it("finds the net of every pin, with dashes in the part and in the pin", () => {
    const n = read();
    expect(n.get("J1")!.pins.get("53")).toBe("CANH");
    expect(n.get("JTAG")!.pins.get("A1-B12")).toBe("GND");
    expect(n.get("A-1")!.pins.get("2")).toBe("GND");
  });

  it("reads the line ends of Windows the same", () => {
    expect(read(FILE.replaceAll("\n", "\r\n"))).toEqual(read());
  });

  it("refuses what is not one", () => {
    for (const text of ["", "hello", '{"a": [1]}', "PROTEL NETLIST 2.0\n", PARTS]) {
      expect(parseNetlist(text)).toBeNull();
    }
  });

  it("puts the connectors it knows first, then what is called one, and leaves out single pins", () => {
    const parts = boardParts(read());
    expect(parts.map((p) => p.ref)).toEqual(["J1", "J2", "A-1", "U4"]);
    expect(parts.filter(looksLikeConnector).map((p) => p.ref)).toEqual(["J1", "J2"]);
  });

  it("does not count the mounting of a connector as pins", () => {
    expect(contactCount(read().get("J1")!)).toBe(8);
  });
});

describe("onto a module", () => {
  it("makes the two connectors that go into one header, the second on pins 35 and up", () => {
    const { module, left, right } = board();
    expect(module.sockets.map((s) => [s.name, s.type, s.pins.length])).toEqual([
      ["J1 1–34", "superseal-34", 34],
      ["J1 35–60", "superseal-26", 26],
    ]);
    expect(left.pins[0]).toEqual({ pin: "1", at: "1", net: "", board: "AIN0" });
    expect(right.pins[18]).toEqual({ pin: "19", at: "53", net: "", board: "CANH" });
    // a pin with nothing on it says so
    expect(left.pins[1]).toEqual({ pin: "2", at: "2", net: "" });
  });

  it("takes over a connector made by hand, with the nets that were set", () => {
    const module = newModule("ECU");
    module.sockets.push({ id: "k", name: "Left", type: "superseal-34", pins: [{ pin: "1", net: "APPS" }] });
    const j1 = read().get("J1")!;
    addBoardPart(module, j1, knownPlugs(j1)!);
    expect(module.sockets).toHaveLength(2);
    expect(module.sockets[0]).toMatchObject({
      name: "Left",
      part: "J1",
      pins: [{ net: "APPS", board: "AIN0" }],
    });
  });

  it("makes one with the part's own pins when nothing in the list goes into it", () => {
    const module = newModule("ECU");
    const [socket] = addBoardPart(module, read().get("A-1")!, []);
    expect(socket!.pins.map((p) => [p.pin, p.board])).toEqual([
      ["1", "SDCLK"],
      ["2", "GND"],
    ]);
  });

  it("moves a pin to another of the board, and takes a part off again", () => {
    const { module, left } = board();
    setBoardPin(module, left, left.pins[0]!, "53");
    expect(left.pins[0]!.board).toBe("CANH");
    setBoardPin(module, left, left.pins[0]!, "");
    expect(left.pins[0]).toEqual({ pin: "1", net: "" });
    dropBoardPart(module, "J1");
    expect([module.sockets, module.board!.nets]).toEqual([[], {}]);
  });

  it("is kept in the file", () => {
    const { module } = board();
    expect(normalizeModule(JSON.parse(JSON.stringify(module)))).toEqual(module);
  });
});

describe("a newer netlist", () => {
  const moved = FILE.replace("J1-1\n", "J1-2\n").replace("24VIN\n", "VBAT\n");

  it("lists what changed, and the harness net follows its board net", () => {
    const { module, left, right } = board();
    left.pins[0]!.net = "APPS_1";
    right.pins[0]!.net = "24V";
    const { changes, gone } = updateBoard(module, read(moved), "new.NET", "today");
    expect(gone).toEqual([]);
    expect(changes.map((c) => [c.pin, c.from, c.to])).toEqual([
      ["1", "AIN0", ""],
      ["2", "", "AIN0"],
      ["1", "24VIN", "VBAT"],
      ["2", "24VIN", "VBAT"],
    ]);
    expect(left.pins.slice(0, 2).map((p) => p.net)).toEqual(["", "APPS_1"]);
    // a net renamed on the board is one nothing has been said about yet
    expect(right.pins[0]!.net).toBe("");
  });

  it("does not choose between harness nets that share one net of the board", () => {
    const { module, left, right } = board();
    left.pins[25]!.net = "APPS_GND";
    right.pins[7]!.net = "24V_GND";
    updateBoard(
      module,
      read(FILE.replace("J1-1\n", "J1-99\n").replace("J1-26\n", "J1-26\nJ1-1\n")),
      "f",
      "d",
    );
    expect(left.pins[0]).toMatchObject({ board: "GND", net: "" });
    expect(left.pins[25]!.net).toBe("APPS_GND");
  });

  it("changes nothing with the same file, and leaves a part that is gone as it was", () => {
    const { module } = board();
    const before = JSON.stringify(module.sockets);
    expect(updateBoard(module, read(), "f", "d").changes).toEqual([]);
    const without = read();
    without.delete("J1");
    expect(updateBoard(module, without, "f", "d")).toEqual({ changes: [], gone: ["J1"] });
    expect(JSON.stringify(module.sockets)).toBe(before);
    expect(module.board!.nets["J1"]!["53"]).toBe("CANH");
  });
});

describe("against the harness", () => {
  const nets = [{ name: "CAN_H" }, { name: "GND" }, { name: "APPS_GND" }];

  it("offers the type in the board's name, or else the net spelled the same, while nothing is set", () => {
    const doc = normalizeDoc({ nets: [...nets, { name: "BSPD_OK" }] });
    const use = (board: string) => suggestedUse(doc, { pin: "1", net: "", board });
    expect(use("CANH")).toEqual({ net: "CAN_H" });
    expect(use("CANL")).toBeUndefined();
    expect(use("HSD8")).toEqual({ type: "PWR_SW" });
    expect(use("BSPD-OK")).toEqual({ net: "BSPD_OK" });
    expect(use("LED")).toBeUndefined();
    expect(suggestedUse(doc, { pin: "1", net: "GND", board: "CANH" })).toBeUndefined();
    expect(suggestedUse(doc, { pin: "1", net: "", type: "SIGNAL", board: "CANH" })).toBeUndefined();
  });

  it("carries a type along to a pin of the same board net that is new", () => {
    const { module, left, right } = board();
    left.pins[25]!.type = "GROUND";
    right.pins[7]!.type = "GROUND";
    updateBoard(
      module,
      read(FILE.replace("J1-1\n", "J1-99\n").replace("J1-26\n", "J1-26\nJ1-1\n")),
      "f",
      "d",
    );
    expect(left.pins[0]).toMatchObject({ board: "GND", type: "GROUND", net: "" });
  });

  it("does not ask for a wire on every pin the board joins together", () => {
    const { module, right } = board();
    const doc = star({ A: [{ cav: "19", net: "CAN_H", to: "B", pin: "1" }], B: [{ cav: "1" }] }, { nets });
    for (const i of [16, 17, 18]) right.pins[i]!.net = "CAN_H";
    doc.modules = [module];
    plugIn(doc, "nA", module.id, right.id);
    const verdicts = (): string[] => [16, 17, 18].map((i) => checkModules(doc)[0]!.pins[i]!.verdict);
    expect(verdicts()).toEqual(["shared", "shared", "match"]);
    // with none of them wired, all of them are missing
    doc.tables[0]!.rows[0] = ["19", "", "", "", "", "", ""];
    expect(verdicts()).toEqual(["missing", "missing", "missing"]);
  });
});

describe("pins the board calls alike", () => {
  const socketOf = (names: string[]) => {
    const socket = addSocket(newModule("ECU"), "", names.length);
    names.forEach((name, i) => (socket.pins[i]!.board = name));
    return socket;
  };

  it("are offered the type chosen for one of them, unless they are set already", () => {
    const socket = socketOf(["AIN_1", "AIN_2", "ain_13", "AIN_4", "5VIO1", "HSD1", "CANH"]);
    const doc = normalizeDoc({});
    setPin(socket.pins[3]!, { type: "PWR_5V" });
    setPin(socket.pins[0]!, { type: "5V_SIGNAL" });
    expect(suggestLike(socket, socket.pins[0]!)).toBe(2);
    expect(socket.pins.map((p) => suggestedUse(doc, p)?.type)).toEqual([
      undefined,
      "5V_SIGNAL",
      "5V_SIGNAL",
      undefined,
      "5V_SIGNAL",
      "PWR_SW",
      undefined,
    ]);
    expect(socket.pins[1]).toMatchObject({ net: "" });
    expect(socket.pins[1]!.type).toBeUndefined();
    setPin(socket.pins[1]!, { type: "5V_SIGNAL" });
    expect("suggest" in socket.pins[1]!).toBe(false);
  });

  it("are not the ones of another voltage, and one net is never offered on", () => {
    const socket = socketOf(["5V_IO1", "24V_IO1", "5V_IO2", "5V"]);
    setPin(socket.pins[0]!, { type: "5V_SIGNAL" });
    expect(suggestLike(socket, socket.pins[0]!)).toBe(1);
    expect(socket.pins.map((p) => p.suggest)).toEqual([undefined, undefined, "5V_SIGNAL", undefined]);
    setPin(socket.pins[0]!, { net: "X" });
    expect(suggestLike(socket, socket.pins[0]!)).toBe(0);
  });
});

describe("the headers of a board that are known", () => {
  const plugs = (comment: string, footprint = "") =>
    knownPlugs({ ref: "J1", footprint, comment, pins: new Map() });

  it("take the housing with the same circuits, by any of their part numbers", () => {
    for (const [header, type] of [
      ["43045-0612", "microfit-6"],
      ["0430451200", "microfit-12"],
      ["43650-0315", "microfit-1x3"],
      ["1722981116", "ultrafit-16"],
      ["172298-3208", "ultrafit-8"],
      ["172316-3104", "ultrafit-4"],
      ["172287-1105", "ultrafit-1x5"],
    ] as const) {
      expect(plugs(header)).toEqual([{ type, first: 1 }]);
      expect(plugs("CONN", `MOLEX_${header}`)).toEqual([{ type, first: 1 }]);
    }
  });

  it("are not guessed at when the number does not say how many circuits there are", () => {
    // these are a 2 and a 3 circuit header, whatever their digits say
    expect(plugs("43045-0310")).toBeUndefined();
    expect(plugs("43650-1300")).toBeUndefined();
  });

  it("are known by the names of their cavities only where the board uses them", () => {
    const part = (pin: string) => ({
      ref: "X1",
      footprint: "",
      comment: "560083-4801",
      pins: new Map([[pin, "KL15"]]),
    });
    expect(knownPlugs(part("M2"))).toEqual([{ type: "cmc-48-black", first: 1 }]);
    expect(knownPlugs(part("46"))).toBeUndefined();
    const [socket] = addBoardPart(newModule("Inverter"), part("M2"), knownPlugs(part("M2"))!);
    expect(socket!.pins.filter((p) => p.board).map((p) => p.pin)).toEqual(["M2"]);
  });

  it("put every pin of the board on the cavity with its number", () => {
    const module = newModule("PDM");
    const pins = new Map(Array.from({ length: 6 }, (_, i) => [String(i + 1), `N${i + 1}`]));
    const part = { ref: "J3", footprint: "", comment: "43045-0612", pins };
    const [socket] = addBoardPart(module, part, knownPlugs(part)!);
    expect(socket).toMatchObject({ type: "microfit-6", name: "J3" });
    expect(socket!.pins.map((p) => [p.pin, p.board])).toEqual([...pins]);
  });
});
