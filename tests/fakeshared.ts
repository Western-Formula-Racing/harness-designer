import type { HarnessDoc, Selection } from "@/core/types";
import type { SharedEdits, Store } from "@/core/store";

/** The lists of a drawing whose elements keep their object for as long as they are in it. */
const LISTS = ["nodes", "segments", "inlines", "tables"] as const;

interface Copy {
  text: string;
  /** every element and every row, which are put back as the objects they were */
  elements: Map<string, object>;
  rows: Map<string, string[][]>;
}

const copyOf = (doc: HarnessDoc): Copy => ({
  text: JSON.stringify(doc),
  elements: new Map(LISTS.flatMap((list) => doc[list].map((it) => [`${list} ${it.id}`, it] as const))),
  rows: new Map(doc.tables.map((table) => [table.id, [...table.rows]])),
});

const refill = (target: object, from: object): void => {
  for (const key of Object.keys(target)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, from);
};

function putBack(doc: HarnessDoc, copy: Copy): void {
  const was = JSON.parse(copy.text) as HarnessDoc;
  for (const list of LISTS) {
    was[list].forEach((plain, i) => {
      if (list === "tables") {
        const table = was.tables[i]!;
        const rows = copy.rows.get(table.id)!;
        table.rows = table.rows.map((cells, r) => {
          rows[r]!.splice(0, Infinity, ...cells);
          return rows[r]!;
        });
      }
      const element = copy.elements.get(`${list} ${plain.id}`)!;
      refill(element, plain);
      (was[list] as object[])[i] = element;
    });
  }
  refill(doc, was);
}

/** Enough of a shared project to edit in, with somebody else in it who changes the drawing on demand. */
export class FakeShared implements SharedEdits {
  seq = 1;
  paused = false;
  /** turns down the next edits, as when somebody has just changed the same thing */
  refusing = false;
  canUndo = false;
  canRedo = false;
  readonly taken: { reason: string; since: number | null; anchored: boolean; doc: HarnessDoc }[] = [];
  readonly steps: string[] = [];
  reverted = 0;
  private last: Copy;

  constructor(
    private readonly store: Store,
    readonly doc: HarnessDoc,
  ) {
    this.last = copyOf(doc);
    store.share(this, doc);
  }

  commit(
    reason: string,
    { since, anchored }: Parameters<SharedEdits["commit"]>[1],
  ): "made" | "nothing" | "refused" {
    if (JSON.stringify(this.doc) === this.last.text) return "nothing";
    if (this.refusing) {
      putBack(this.doc, this.last);
      return "refused";
    }
    this.last = copyOf(this.doc);
    this.seq++;
    this.canUndo = true;
    this.taken.push({ reason, since, anchored, doc: JSON.parse(this.last.text) as HarnessDoc });
    return "made";
  }

  revert(): void {
    this.reverted++;
    putBack(this.doc, this.last);
  }

  undo(): boolean {
    this.steps.push("undo");
    return this.canUndo;
  }

  redo(): boolean {
    this.steps.push("redo");
    return this.canRedo;
  }

  /** Somebody else changes the drawing, in place, as an edit that arrives does. */
  theirs(mutate: (doc: HarnessDoc) => void, gone: Selection[] = []): void {
    mutate(this.doc);
    this.last = copyOf(this.doc);
    this.seq++;
    this.store.changedOutside(gone);
  }
}
