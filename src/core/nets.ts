import { wireColorKey } from "./colors";
import type { HarnessDoc, Net, NetJoin } from "./types";

/**
 * The drawing's nets: names such as "24V" or "CAN_H", each with the colour its
 * wires take and the way its pins are joined. The list belongs to the drawing
 * and starts empty, so no name or colour is built into the program.
 */

export const NET_JOINS: readonly NetJoin[] = ["splice", "separate", "daisy"];

/** Net names are matched without regard to case or surrounding spaces. */
export const netKey = (name: string): string => name.trim().toLowerCase();

/**
 * The list read from a file: one entry per name, the first one winning. A
 * colour that does not read as one is dropped and the net is kept, and a way of
 * joining that is not known falls back to the splice.
 */
export function normalizeNets(raw: unknown): Net[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: Net[] = [];
  for (const value of raw) {
    if (typeof value !== "object" || value === null) continue;
    const src = value as Record<string, unknown>;
    const name = typeof src["name"] === "string" ? src["name"].trim() : "";
    const key = netKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const color = typeof src["color"] === "string" ? src["color"].trim() : "";
    const join = NET_JOINS.find((j) => j === src["join"]) ?? "splice";
    out.push({ name, color: wireColorKey(color) ? color : "", join });
  }
  return out.length ? out : undefined;
}

export function findNet(doc: HarnessDoc, name: string): Net | undefined {
  const key = netKey(name);
  return key ? doc.nets?.find((n) => netKey(n.name) === key) : undefined;
}
