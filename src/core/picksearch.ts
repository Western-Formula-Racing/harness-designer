/**
 * Searching a list of things that go by names such as `DTM 4` and part numbers
 * such as `DTM04-2P`, the way a person types them: `dtm4`, `db-9`, `m12 5 pin`.
 */

/** Letters and digits apart, and nothing else: `M12 5-pin` is m, 12, 5, pin. */
const wordsOf = (text: string): string[] => text.toLowerCase().match(/\p{L}+|\d+/gu) ?? [];
const squashed = (text: string): string => wordsOf(text).join("");

/** From this long a number is taken to be the start of a part number rather than a size. */
const PART_DIGITS = 3;

export interface Searchable {
  name: string;
  detail: string;
  words?: string;
}

/**
 * The items that have every word of the query, best first: a word that is one of
 * the name's counts for more than one found elsewhere. A short number has to be
 * a whole number of the item, or looking for a DTM 4 would find the DTM04-2P.
 */
export function searchList<T extends Searchable>(items: readonly T[], query: string): T[] {
  const wanted = wordsOf(query);
  if (!wanted.length) return [...items];

  const scored = items.flatMap((item) => {
    const name = new Set(wordsOf(item.name));
    const text = `${item.name} ${item.detail} ${item.words ?? ""}`;
    const all = new Set(wordsOf(text));
    const run = squashed(text);
    let score = 0;
    for (const word of wanted) {
      if (name.has(word)) score += 2;
      else if (all.has(word)) score += 1;
      else if (/^\d/.test(word)) {
        if (word.length < PART_DIGITS || ![...all].some((w) => w.startsWith(word))) return [];
      } else if (!run.includes(word)) return [];
    }
    return [{ item, score }];
  });
  if (scored.length) return scored.sort((a, b) => b.score - a.score).map(({ item }) => item);

  // nothing that way: a name may simply have the text in it
  const text = query.trim().toLowerCase();
  return items.filter((item) => `${item.name} ${item.detail}`.toLowerCase().includes(text));
}
