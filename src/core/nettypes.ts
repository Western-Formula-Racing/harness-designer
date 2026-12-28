/**
 * What kind of thing a net carries. A pin of a module can ask for a type rather
 * than for one net, which is most of what there is to get wrong: 24 V on a 5 V
 * pin, a ground on an output.
 *
 * The list is fixed. Voltages are types of their own because a pin takes one of
 * them, and so are the two wires of a CAN bus, or a pair the wrong way round
 * would pass. What the types cannot tell apart, two signals say, takes the net.
 */
import type { NetType } from "./types";

export const NET_TYPES: readonly NetType[] = [
  "PWR_24V",
  "PWR_5V",
  "PWR_SW",
  "GROUND",
  "SIGNAL",
  "5V_SIGNAL",
  "CAN_H",
  "CAN_L",
  "SAFETY_LOOP",
];

export const asNetType = (value: unknown): NetType | undefined => NET_TYPES.find((type) => type === value);

/**
 * Whether a net of a type is right for a pin that takes one: `false` when it is
 * not, and nothing when that cannot be told. `SIGNAL` is a signal of any voltage,
 * so a pin for one takes a 5 V one, and a pin for a 5 V one is not sure of it.
 */
export function takesType(takes: NetType, type: NetType | undefined): boolean | undefined {
  if (!type || (takes === "5V_SIGNAL" && type === "SIGNAL")) return undefined;
  return type === takes || (takes === "SIGNAL" && type === "5V_SIGNAL");
}

const SIGNALS =
  /^(signal|sig|rs232|rs485|rx|tx|rxd|txd|sda|scl|pwm|adc\d*|ain\d*|aio\d*|dio\d*|gpio\d*|din\d*|(5v|3v3)io\d*)$/;

/**
 * The type a name says it is, for a net of the harness or of a board alike, or
 * nothing when it does not say. What a net does comes ahead of its voltage:
 * `24V_GND` is a ground and `HORN_24V_SW` is switched.
 */
export function typeFromName(name: string): NetType | undefined {
  const text = name.trim().toLowerCase();
  if (/^safety[ _-]?loop/.test(text)) return "SAFETY_LOOP";
  const words = text.split(/[^a-z0-9]+/).filter(Boolean);
  const has = (re: RegExp): boolean => words.some((word) => re.test(word));
  const last = words[words.length - 1] ?? "";
  if (has(/^[adps]?gnd\d*$/) || has(/^ground$/)) return "GROUND";
  const can = /^can\d*(h|l)$/.exec(last) ?? (/^(h|l)$/.test(last) && has(/^can\d*$/) ? [last, last] : null);
  if (can) return can[1] === "h" ? "CAN_H" : "CAN_L";
  if (has(SIGNALS)) return has(/^5v$/) ? "5V_SIGNAL" : "SIGNAL";
  if (has(/^hsd\d*$/) || (last === "sw" && has(/^(24v|pwr)$/))) return "PWR_SW";
  if (has(/^24v(in|out)?$/)) return "PWR_24V";
  if (has(/^5v(in|out)?$/)) return "PWR_5V";
  return undefined;
}
