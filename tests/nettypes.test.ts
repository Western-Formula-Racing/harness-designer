import { describe, expect, it } from "vitest";
import { normalizeDoc } from "@/core/normalize";
import { applyPinList, checkModules, hasText, newModule, addSocket, plugIn, wrongPins } from "@/core/modules";
import { findNet, netType, netsWithoutType } from "@/core/nets";
import { typeFromName } from "@/core/nettypes";
import type { HarnessDoc, NetType } from "@/core/types";
import { validateDoc } from "@/core/validate";
import { star } from "./nethelpers";

describe("the type a name says", () => {
  it.each<[string, NetType | undefined]>([
    ["24V_CRT", "PWR_24V"],
    ["24VIN", "PWR_24V"],
    ["24V_GND", "GROUND"],
    ["24V_CRT_GND", "GROUND"],
    ["HORN_24V_SW", "PWR_SW"],
    ["24V_SW", "PWR_SW"],
    ["HSD8", "PWR_SW"],
    ["5V", "PWR_5V"],
    ["F_WSSBTS_L_5V", "PWR_5V"],
    ["5VIO1", "5V_SIGNAL"],
    ["3V3IO1", "SIGNAL"],
    ["HVBoard_5VReturn_GND", "GROUND"],
    ["GND", "GROUND"],
    ["AGND", "GROUND"],
    ["APPS_1_Signal", "SIGNAL"],
    ["AIN13", "SIGNAL"],
    ["5V_Signal", "5V_SIGNAL"],
    ["HVBoard_5V_Signal", "5V_SIGNAL"],
    ["RS232_P", "SIGNAL"],
    ["CAN_H", "SIGNAL"],
    ["CANL", "SIGNAL"],
    ["CAN1_L", "SIGNAL"],
    ["SafetyLoop_FW_to_CockpitEstop", "SAFETY_LOOP"],
    ["SDCLK", undefined],
    ["BSPD_OK", undefined],
    ["Motor_SIN_P", undefined],
    ["24VL", undefined],
    ["SCAN_LIGHT", undefined],
    ["", undefined],
  ])("%s is %s", (name, type) => expect(typeFromName(name)).toBe(type));

  it("gives way to the one that was chosen, which is kept in the file", () => {
    const doc = normalizeDoc({
      nets: [{ name: "BSPD_OK", type: "SIGNAL" }, { name: "GND", type: "nonsense" }, { name: "X" }],
    });
    expect(doc.nets!.map(netType)).toEqual(["SIGNAL", "GROUND", undefined]);
    expect("type" in findNet(doc, "GND")!).toBe(false);
    expect(netsWithoutType(doc).map((n) => n.name)).toEqual(["X"]);
    expect(normalizeDoc(JSON.parse(JSON.stringify(doc))).nets).toEqual(doc.nets);
  });
});

/** Connector A with a wire on each of these nets, plugged into pins that take these types. */
function plugged(nets: string[], takes: (NetType | undefined)[]): HarnessDoc {
  const rows = nets.map((net, i) => ({
    cav: String(i + 1),
    ...(net ? { net, to: "B", pin: String(i + 1) } : {}),
  }));
  const doc = star({ A: rows, B: nets.map((_, i) => ({ cav: String(i + 1) })) });
  const module = newModule("ECU");
  const socket = addSocket(module, "", nets.length);
  takes.forEach((type, i) => {
    if (type) socket.pins[i]!.type = type;
  });
  doc.modules = [module];
  plugIn(doc, "nA", module.id, socket.id);
  return doc;
}
const verdicts = (doc: HarnessDoc): string[] => checkModules(doc)[0]!.pins.map((p) => p.verdict);

describe("a pin that takes a type", () => {
  it("takes any net of it, and no other", () => {
    const doc = plugged(
      ["APPS_1_Signal", "24V_CRT", "Sense_GND", "CAN_L"],
      ["SIGNAL", "PWR_5V", "PWR_SW", "GROUND"],
    );
    expect(verdicts(doc)).toEqual(["match", "different", "different", "different"]);
    const wrong = wrongPins(checkModules(doc)[0]!);
    expect(wrong.map((p) => [p.need, hasText(doc, p)])).toEqual([
      ["PWR_5V", "24V_CRT (PWR_24V)"],
      ["PWR_SW", "Sense_GND (GROUND)"],
      ["GROUND", "CAN_L (SIGNAL)"],
    ]);
  });

  it("fails a 5V_SIGNAL on a SIGNAL pin and a SIGNAL on a 5V_SIGNAL pin", () => {
    const doc = plugged(
      ["A_5V_Signal", "B_Signal", "C_5V_Signal", "D_Signal", "E_5V"],
      ["SIGNAL", "5V_SIGNAL", "5V_SIGNAL", "SIGNAL", "5V_SIGNAL"],
    );
    expect(verdicts(doc)).toEqual(["different", "different", "match", "match", "different"]);
    expect(wrongPins(checkModules(doc)[0]!).map((p) => p.pin)).toEqual(["1", "2", "5"]);
    const found = validateDoc(doc, (k, p) => `${k} ${JSON.stringify(p)}`).filter((i) => i.rule === "modules");
    expect(found.map((i) => i.severity)).toEqual(["error", "error", "error"]);
    expect(found[0]!.message).toContain('"need":"SIGNAL","has":"A_5V_Signal (5V_SIGNAL)"');
    expect(found[1]!.message).toContain('"need":"5V_SIGNAL","has":"B_Signal (SIGNAL)"');
  });

  it("goes by the type set on the net, not by its name", () => {
    const doc = plugged(["B_Signal", "B_Signal"], ["SIGNAL", "5V_SIGNAL"]);
    findNet(doc, "B_Signal")!.type = "5V_SIGNAL";
    expect(verdicts(doc)).toEqual(["different", "match"]);
  });

  it("does not have to be used", () => {
    expect(verdicts(plugged(["", "GND"], ["SIGNAL", "GROUND"]))).toEqual(["unused", "match"]);
  });

  it("says when a net has no type, rather than passing it or failing it", () => {
    const doc = plugged(["BSPD_OK"], ["PWR_SW"]);
    expect(verdicts(doc)).toEqual(["untyped"]);
    const found = validateDoc(doc, (k, p) => `${k} ${JSON.stringify(p)}`).filter(
      (i) => i.rule === "net-types",
    );
    expect(found.map((i) => i.severity)).toEqual(["warning"]);
    expect(found[0]!.message).toContain('"net":"BSPD_OK"');
    findNet(doc, "BSPD_OK")!.type = "SIGNAL";
    expect(verdicts(doc)).toEqual(["different"]);
  });

  it("is read from a pasted list, where a net of that name comes first", () => {
    const doc = plugged(["", "", ""], []);
    const socket = doc.modules![0]!.sockets[0]!;
    doc.nets = [{ name: "CAN_H", color: "", join: "splice" }];
    expect(applyPinList(doc, socket, "1,AIN0,signal\n2,PWR_5V\n3,CAN_H").set).toBe(3);
    expect(socket.pins).toEqual([
      { pin: "1", net: "", board: "AIN0", type: "SIGNAL" },
      { pin: "2", net: "", type: "PWR_5V" },
      { pin: "3", net: "CAN_H" },
    ]);
  });

  it("keeps its type in the file, and a net wins where a file has both", () => {
    const doc = plugged(["GND"], ["GROUND"]);
    const again = normalizeDoc(JSON.parse(JSON.stringify(doc)));
    expect(again.modules).toEqual(doc.modules);
    doc.modules![0]!.sockets[0]!.pins[0]!.net = "GND";
    expect(normalizeDoc(doc).modules![0]!.sockets[0]!.pins[0]).toEqual({ pin: "1", net: "GND" });
  });
});
