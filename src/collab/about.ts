/**
 * Whether two people were busy with the same thing.
 *
 * Somebody who gives a connector another name, or a net another colour, changes
 * what is read in many places. That is in the way of whoever is wiring that
 * connector or that net at the moment, and of nobody else.
 */
import { wireUnitOf } from "@/core/wiresize";
import type { Meeting, Removed, Seen } from "./rebase";
import { entryOf, mateOf, namedBy, namedIn, pointsTo, rowOf, wordsIn } from "./refers";
import { placeOf, refOf } from "./state";

/** Tells of each of their changes whether it is about anything that I changed, or that I took away. */
export function aboutTheSame(m: Meeting, changed: readonly Seen[], byMe: Removed): (theirs: Seen) => boolean {
  // a bare size is read all over the drawing, and so is a place that is not known here
  if (wireUnitOf(m.from.doc) !== wireUnitOf(m.made.doc) || cutsBranch(m, byMe)) return () => true;
  if (changed.some(({ place }) => !entryOf(place))) return () => true;

  /** entries as `node/n4`, rows as `t2/r7`. A connector, its table and its mate are one. */
  const things = new Set([...byMe.entries, ...byMe.rows]);
  for (const row of byMe.rows) things.add(`table/${row.slice(0, row.indexOf("/"))}`);
  for (const { key, value, place } of changed) {
    things.add(rowOf(place) ?? entryOf(place)!);
    const [was, is] = [pointsTo(m.from, place, m.from.state.get(key)), pointsTo(m.made, place, value)];
    // a module has many things in one field, and is only about those that were put in or taken out
    const isModule = place.on === "entry" && place.kind === "module";
    for (const thing of [...was, ...is])
      if (!isModule || !was.includes(thing) || !is.includes(thing)) things.add(thing);
  }
  const drawings = [m.seen, m.to];
  const ends = drawings.flatMap((d) => [...d.wiring.ends.values()]);
  const addTables = (): void => {
    for (const { owner, table } of ends) {
      if (things.has(owner) || things.has(`table/${table}`)) things.add(owner).add(`table/${table}`);
    }
  };
  addTables();
  for (const { doc } of drawings) {
    for (const thing of [...things]) if (thing.startsWith("node/")) things.add(mateOf(doc, thing) ?? thing);
  }
  addTables();
  /** what has a wire to one of them, whichever end it is written at */
  const wired = new Set(
    ends.flatMap(({ owner, table, reaches }) => [
      ...(reaches.some((thing) => things.has(thing)) ? [owner, `table/${table}`] : []),
      ...(things.has(owner) ? reaches : []),
    ]),
  );
  const names = namesGiven(m, changed);

  return ({ key, value, place }) => {
    if (place.on === "doc" || place.on === "unknown") return true;
    const before = m.seen.state.get(key);
    if ([...wordsIn(before), ...wordsIn(value), ...namedBy(place)].some((word) => names.has(word)))
      return true;
    const at = rowOf(place);
    // of a cell that is all that its row says
    const row = drawings.flatMap((d) => {
      const end = at && d.wiring.ends.get(at);
      return end ? [end.owner, end.far ?? "", ...end.reaches, ...namedIn(d, end)] : [];
    });
    const entry = entryOf(place) ?? "";
    return (
      (!at && wired.has(entry)) ||
      [entry, at ?? "", ...row, ...pointsTo(m.to, place, value), ...pointsTo(m.seen, place, before)].some(
        (thing) => things.has(thing),
      )
    );
  };
}

/** Whether I take a branch away that any wire may run through: one of a connector that goes as well has only its own. */
function cutsBranch({ from }: Meeting, { entries }: Removed): boolean {
  const connectors = from.doc.nodes.flatMap(({ id, kind }) => (kind === "connector" ? [id] : []));
  const gone = new Set(connectors.filter((id) => entries.has(`node/${refOf(id)}`)));
  return from.doc.segments.some(
    ({ id, a, b }) => entries.has(`segment/${refOf(id)}`) && !gone.has(a) && !gone.has(b),
  );
}

/** What the things I changed were called, and are called now. */
function namesGiven(m: Meeting, changed: readonly Seen[]): Set<string> {
  const isName = ({ place }: Seen): boolean =>
    place.on === "cell" || (place.on === "entry" && ["name", "title"].includes(place.field));
  return new Set([
    ...changed.filter(isName).flatMap(({ key, value }) => [m.from.state.get(key), value].flatMap(wordsIn)),
    ...m.mine.flatMap(({ key }) => namedBy(placeOf(key))),
  ]);
}
