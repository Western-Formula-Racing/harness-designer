/** Where a splice put on the sheet by itself has gone, told so that it can be shown before it is accepted. */
import { findNode, segmentsOf } from "./doc";
import { connectNodes, splitSegment } from "./graphedit";
import { parseLengthMm } from "./length";
import type { HarnessDoc, HNode, Segment } from "./types";

export interface SplicePlacement {
  name: string;
  /**
   * On a place of the bundle that has a name, on a junction without one, in a
   * branch split for it, or beside a connector with no branch to it.
   */
  at: "named" | "junction" | "branch" | "nowhere";
  /**
   * That name, what the branches of the junction lead to, the two ends of the
   * branch, or the connector it is beside. Empty when nothing there has a name.
   */
  ends: string[];
  /** the branch that was split: its length as it was written, and those its two pieces now have */
  split?: { len: string; pieces: [string, string] };
  /** length of the short line that shows the splice, when there is one */
  stub?: string;
}

export type SpliceSite = Pick<SplicePlacement, "at" | "ends" | "split">;

/** The first thing with a name that a branch leads to, away from the node it is followed from. */
function leadsTo(doc: HarnessDoc, from: string, branch: Segment): string {
  const seen = new Set([from]);
  const queue = [branch.a === from ? branch.b : branch.a];
  for (const id of queue) {
    if (seen.has(id)) continue;
    seen.add(id);
    const name = findNode(doc, id)?.name.trim();
    if (name) return name;
    for (const s of segmentsOf(doc, id)) queue.push(s.a === id ? s.b : s.a);
  }
  return "";
}

/** A junction already drawn: its name, which a connector the bundle runs on through keeps, or where its branches go. */
export function junctionSite(doc: HarnessDoc, junction: HNode): SpliceSite {
  const name = junction.name.trim();
  if (name) return { at: "named", ends: [name] };
  const ends = segmentsOf(doc, junction.id).map((s) => leadsTo(doc, junction.id, s));
  return { at: "junction", ends: [...new Set(ends.filter(Boolean))] };
}

/** Half of a length, in the unit it was written in. Text that is not a length has no half. */
export function halfLength(len: string): string {
  if (parseLengthMm(len) === null) return "";
  return len
    .trim()
    .replace(/^([0-9]+)(?:([.,])([0-9]+))?/, (_, whole: string, point: string = ".", part: string = "") => {
      // five times the digits, one place further down: a rounded half could make the two more than the whole
      const digits = String(BigInt(whole + part) * 5n).padStart(part.length + 2, "0");
      const at = digits.length - part.length - 1;
      return `${digits.slice(0, at)}${point}${digits.slice(at)}`.replace(/[.,]?0+$/, "");
    });
}

/** Splits a branch in the middle for a splice, and its length with it. */
export function splitForSplice(doc: HarnessDoc, branch: Segment): { anchor: HNode; site: SpliceSite } | null {
  const len = branch.len.trim();
  const ends = [branch.a, branch.b].map((id) => findNode(doc, id)?.name.trim() ?? "");
  const count = doc.segments.length;
  const anchor = splitSegment(doc, branch, 0.5);
  if (!anchor) return null;
  const tail = doc.segments[count]!;
  branch.len = halfLength(len);
  tail.len = halfLength(len);
  return { anchor, site: { at: "branch", ends, split: { len, pieces: [branch.len, tail.len] } } };
}

/**
 * Joins a new splice to its place in the bundle, and returns the length of the
 * branch that does it. The splice sits in the bundle: this short branch is drawn
 * to be seen and is no wire at all, so its length is zero and the cut lengths
 * end at the junction.
 */
export function drawStub(doc: HarnessDoc, anchor: HNode, splice: HNode): string {
  const len = "0 mm";
  const stub = connectNodes(doc, anchor.id, splice.id);
  if (stub) stub.len = len;
  return len;
}
