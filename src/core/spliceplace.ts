/** Where a splice put on the sheet by itself has gone, told so that it can be shown before it is accepted. */
import { findNode, segmentsOf } from "./doc";
import { splitSegment } from "./graphedit";
import type { HarnessDoc, HNode, Segment } from "./types";

export interface SplicePlacement {
  name: string;
  /** on a junction that was there, in a branch split for it, or beside a connector with no branch to it */
  at: "junction" | "branch" | "nowhere";
  /** what the branches of the junction lead to, the two ends of the branch, or the connector it is beside */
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

/** A junction already drawn, told by where its branches go: most junctions have no name. */
export function junctionSite(doc: HarnessDoc, junction: HNode): SpliceSite {
  const ends = segmentsOf(doc, junction.id).map((s) => leadsTo(doc, junction.id, s));
  return { at: "junction", ends: [...new Set(ends.filter(Boolean))] };
}

/** Splits a branch in the middle for a splice, each piece taking the length that `pieceOf` makes of the whole. */
export function splitForSplice(
  doc: HarnessDoc,
  branch: Segment,
  pieceOf: (len: string) => string,
): { anchor: HNode; site: SpliceSite } | null {
  const len = branch.len.trim();
  const ends = [branch.a, branch.b].map((id) => findNode(doc, id)?.name.trim() ?? "");
  const count = doc.segments.length;
  const anchor = splitSegment(doc, branch, 0.5);
  if (!anchor) return null;
  const tail = doc.segments[count]!;
  branch.len = pieceOf(len);
  tail.len = pieceOf(len);
  return { anchor, site: { at: "branch", ends, split: { len, pieces: [branch.len, tail.len] } } };
}
