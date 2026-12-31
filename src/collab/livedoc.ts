/**
 * One browser's copy of a drawing that several people have open.
 *
 * It holds the drawing as the server has it, the edits made here that the server
 * has not answered yet, and the live document, which is the two together. The
 * live document is one object for as long as the project is open: whatever
 * arrives is changed in it, and an open editor keeps the row it is on.
 *
 * Nothing here knows about a connection or a screen. Both are told what to do
 * through `LiveDocOptions`.
 */
import { syncBeyond } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import { Drawing } from "./drawing";
import { placesOf } from "./places";
import { rebase, stillHolds, tookAway, type Meeting, type Objection } from "./rebase";
import {
  alignFields,
  applyTo,
  patch,
  between,
  diff,
  fromState,
  isOrder,
  isLayout,
  mergeOrder,
  type Pieces,
  same,
  tooWide,
} from "./state";
import { randomPart } from "./rows";
import type { Change, Edit, Json, Key, Person, ServerMessage, State } from "./types";

/** An edit that is not in the drawing, although somebody made it. */
export interface Refusal {
  /** who was in the way; null when it is not known, or when it was nobody */
  by: Person | null;
  what:
    /** they changed the same thing, or something it depends on */
    | "changed"
    /** they deleted it, or used what this deletes */
    | "gone"
    /** they changed the table or a name while a menu, a dialog or a drag was open */
    | "moved"
    /** both edits are fine, and together they are not */
    | "clash"
    /** the server does not take it, whoever else is there */
    | "server";
  label: string;
  /** what it is about, readable: `C1.3`, `GND`. Empty for what has no name, such as a branch */
  places: string[];
}

/** How an edit came about: see `commit`. */
export interface Begun {
  since?: number;
  anchored?: boolean;
  atOnce?: boolean;
}

export type Outcome = { ok: true; changed: boolean } | { ok: false; refusal: Refusal };

export interface LiveDocOptions {
  /** random, new for every load of the page */
  session: string;
  me: Person;
  state: [Key, Json][];
  seq: number;
  /** One edit at a time: the next is only sent when this one has its answer. */
  send(edit: { id: string; base: number; label: string; changes: Change[] }): void;
  /** The document was changed in place and has to be drawn again. `gone` has the ids of what is not there any more. */
  changed(info: { from: "other" | "put-back" | "undo"; gone: string[] }): void;
  /** An edit that was on the screen already had to be dropped. */
  refused(refusal: Refusal): void;
  /** `waiting`, `seq`, `canUndo` or `canRedo` may have changed. */
  status(): void;
}

/** What the browser needs of the server's answer when it is back. */
export type Joined = Pick<Extract<ServerMessage, { type: "joined" }>, "seq" | "state" | "edits" | "pending">;

/** One change to the drawing with what takes it back. */
interface Step {
  changes: Change[];
  back: Change[];
}

/** An edit of mine that has no answer yet. `changes` is what it comes to on the newest drawing. */
interface Waiting extends Step {
  id: string;
  label: string;
  /** the drawing its author was looking at, and what they did to it: this never changes */
  saw: Drawing;
  wanted: Change[];
  /** it takes an edit back, or does it again */
  undo: boolean;
  /** the number the drawing was at when it was made */
  since: number;
  /** what it wanted to change and does not, for somebody else did that as well */
  spared: ReadonlySet<Key>;
  /** the edit this one takes back, or does again, when that was waiting as well, and what it spared then */
  of?: { edit: Waiting; spared: ReadonlySet<Key> };
}

/** An edit in the list, or what is known of several. */
interface Past extends Step {
  /** the number of the last edit in it */
  seq: number;
  by: Person | null;
  mine: boolean;
}

/** What changed in the document without its person having done it: by others, or an own edit that was dropped. */
interface Shift extends Step {
  /** the number the document was at afterwards */
  seq: number;
}

/** An edit of mine that can be taken back, and where it is now. */
interface Mark {
  label: string;
  at: Waiting | Past;
}

/** As many steps as when working alone. */
const UNDO_LIMIT = 120;
/** Edits of others that are kept to compare with. Beyond that an undo or an open menu is simply too old. */
const PAST_LIMIT = 4000;

/** Taking off what the server refuses changes the drawing and not its number: it is this much later than before. */
const REFUSED_STEP = 1e-6;

/** What puts the values back that some changes are about to replace. */
const backOf = (state: Pieces, changes: readonly Change[]): Change[] =>
  changes.map(({ key }) => {
    const value = state.get(key);
    return value === undefined ? { key } : { key, value };
  });

/** A state as it was before some changes, without making a copy of it. */
function overlay(state: Pieces, back: readonly Change[]): Pieces {
  const was = new Map(back.map(({ key, value }) => [key, value]));
  return { get: (key) => (was.has(key) ? was.get(key) : state.get(key)) };
}

export class LiveDoc {
  /** the live document, one object for life */
  readonly doc: HarnessDoc;

  /** the drawing as the server has it at `number` */
  private confirmed: State;
  /** the same with the edits in `queue` on top: the document without what is being dragged */
  private live: State;
  private number: number;
  private queue: Waiting[] = [];
  /** the edit the server has been sent and has not answered */
  private asked: string | null = null;
  private online = true;
  private past: Past[] = [];
  /** what a menu that is open may have missed */
  private shifts: Shift[] = [];
  /** `number`, or a little more after the server has refused an edit at it */
  private latest: number;
  /** the number up to which `past` has been forgotten */
  private floor: number;
  private undoable: Mark[] = [];
  private redoable: Mark[] = [];
  private made = 0;
  /** tells the edits of this copy from those of any other, also one that was given the same session */
  private readonly own = randomPart();

  constructor(private readonly options: LiveDocOptions) {
    this.confirmed = new Map(options.state);
    this.live = new Map(options.state);
    this.number = this.latest = this.floor = options.seq;
    this.doc = fromState(this.live);
    syncBeyond(this.doc);
  }

  /** the number of the newest edit in the document */
  get seq(): number {
    return this.number;
  }

  /**
   * What `since` is to be for somebody who begins now. It is the number, except
   * after an edit the server refused: the drawing is then another one at the
   * same number, and whoever has seen it without that edit begins from there.
   */
  get moment(): number {
    return Math.max(this.latest, this.number);
  }

  /** own edits the server has not confirmed */
  get waiting(): number {
    return this.queue.length;
  }

  /** the edit that was sent and has no answer, for the `pending` of a `join` message */
  get unanswered(): string | null {
    return this.asked;
  }

  get canUndo(): boolean {
    return this.undoable.length > 0;
  }

  get canRedo(): boolean {
    return this.redoable.length > 0;
  }

  /* ---------------- own edits ---------------- */

  /**
   * Takes what the app has changed in the document as one edit. The document has
   * to be settled first.
   *
   * `since` is the `moment` the document was at when the person began: when the
   * menu was opened or the drag started. With `anchored` the row was held on to
   * as an object, and not by its number. With `atOnce` nothing of the edit was in
   * the document before all that others did until now was. When the edit is refused the document
   * is put back, which `changed` is told, but `refused` is not. An edit that
   * changed nothing is refused when what it was about may have gone meanwhile.
   */
  commit(label: string, options: Begun = {}): Outcome {
    const changes = diff(this.live, this.doc, this.options.session);
    const refusal = this.outdated(label, changes, options);
    if (refusal) {
      if (changes.length) this.putBack(changes);
      return { ok: false, refusal };
    }
    if (!changes.length) return { ok: true, changed: false };
    if (tooWide(changes)) {
      this.putBack(changes);
      return { ok: false, refusal: this.notTaken(label, changes) };
    }
    this.redoable = [];
    this.take(label, changes, this.undoable);
    alignFields(this.doc, this.live);
    this.sendNext();
    this.options.status();
    return { ok: true, changed: true };
  }

  /** Drops what is not committed yet, as for Escape during a drag. */
  revert(): void {
    const changes = diff(this.live, this.doc, this.options.session);
    if (changes.length) this.putBack(changes);
  }

  /** Whether the edit was decided on something others have changed since. */
  private outdated(
    label: string,
    changes: readonly Change[],
    { since, anchored, atOnce = false }: Begun,
  ): Refusal | null {
    if (since === undefined) return null;
    if (since < this.floor || since > this.moment)
      return changes.length ? { by: null, what: "moved", label, places: [] } : null;
    const missed = this.shifts.filter(({ seq }) => seq > since);
    const keys = new Set<Key>();
    const then: State = missed.length ? new Map(this.live) : this.live;
    for (const { back } of missed.reverse()) {
      applyTo(then, back);
      for (const { key } of back) keys.add(key);
    }
    // what they changed and put back has gone over what a drag had there, and half of it may be left
    const theirs =
      atOnce === false
        ? [...keys].map((key): Change => ({ key, value: this.live.get(key) }))
        : between(then, this.live, keys);
    if (!theirs.length) return null;
    const from = new Drawing(this.live);
    const meeting: Meeting = {
      mine: changes,
      from,
      made: from.with(changes),
      theirs,
      seen: new Drawing(then),
      to: from,
      anchored: anchored === true,
      atOnce,
    };
    const objection = changes.length ? stillHolds(meeting) : tookAway(meeting);
    const recent = this.past.filter(({ seq }) => seq > since);
    return objection && this.refusal(label, objection, meeting, recent);
  }

  /** Puts the document back to the last commit. */
  private putBack(changes: readonly Change[]): void {
    const back = backOf(this.live, changes);
    this.redraw("put-back", back, overlay(this.live, changes));
  }

  /** Puts an edit on top of the live drawing. `marks` is the list it can be taken back from, by `name`. */
  private take(label: string, changes: Change[], marks: Mark[], name = label, of?: Mark["at"]): void {
    const saw = new Drawing(new Map(this.live));
    const back = backOf(this.live, changes);
    applyTo(this.live, changes);
    const edit: Waiting = {
      id: `${this.own}-${(this.made++).toString(36)}`,
      label,
      changes,
      back,
      saw,
      wanted: changes,
      undo: of !== undefined,
      since: this.number,
      spared: new Set(),
      ...(of && "spared" in of ? { of: { edit: of, spared: of.spared } } : {}),
    };
    this.queue.push(edit);
    marks.push({ label: name, at: edit });
    if (marks.length > UNDO_LIMIT) marks.shift();
  }

  private sendNext(): void {
    const next = this.queue[0];
    if (!next || !this.online || this.asked !== null) return;
    this.asked = next.id;
    this.options.send({ id: next.id, base: this.number, label: next.label, changes: next.changes });
  }

  /* ---------------- undo ---------------- */

  /** Takes back the newest edit made here that is not taken back yet. Refused, it is off the list, and the next one is tried next. */
  undo(): Outcome {
    return this.takeBack(this.undoable, this.redoable, "undo");
  }

  redo(): Outcome {
    return this.takeBack(this.redoable, this.undoable, "redo");
  }

  /** The opposite of an edit is an edit like any other, and can be taken back in its turn. */
  private takeBack(marks: Mark[], opposite: Mark[], label: string): Outcome {
    const mark = marks.pop();
    if (!mark) return { ok: true, changed: false };
    // the drawing as that edit left it, going back from today's
    const then: State = new Map(this.live);
    const since: Key[] = [];
    const steps: Step[] = [...this.past, ...this.queue];
    for (let i = steps.length - 1; i >= 0 && steps[i] !== mark.at; i--) {
      applyTo(then, steps[i]!.back);
      for (const { key } of steps[i]!.back) since.push(key);
    }
    const from = new Drawing(then);
    const meeting: Meeting = {
      mine: mark.at.back,
      from,
      made: from.with(mark.at.back),
      theirs: between(then, this.live, since),
      seen: from,
      to: new Drawing(this.live),
      undo: true,
    };
    let changes = mark.at.back;
    if (meeting.theirs.length) {
      const verdict = rebase(meeting);
      if ("objection" in verdict) {
        const refusal = this.refusal(
          mark.label,
          verdict.objection,
          meeting,
          this.past.slice(this.past.indexOf(mark.at as Past) + 1),
        );
        this.options.status();
        return { ok: false, refusal };
      }
      changes = verdict.changes;
    }
    if (changes.length) {
      this.take(label, changes, opposite, mark.label, mark.at);
      this.redraw("undo", changes, overlay(this.live, this.queue.at(-1)!.back));
      this.sendNext();
    }
    this.options.status();
    return { ok: true, changed: changes.length > 0 };
  }

  /* ---------------- what the server says ---------------- */

  /** An edit in the list, in order. One's own coming back is what confirms it. */
  receive(edit: Edit): void {
    this.accept([edit]);
    this.sendNext();
    this.options.status();
  }

  /** The edit was not made on the newest drawing. What it lacked has arrived, and it goes again as it is now. */
  behind(id: string): void {
    if (id !== this.asked) return;
    this.asked = null;
    this.sendNext();
    this.options.status();
  }

  /** The edit can never be accepted: it is taken off the screen, and those made on top of it are looked at again. */
  serverRefused(id: string): void {
    if (id !== this.asked) return;
    this.asked = null;
    const first = this.queue[0];
    if (first?.id === id) {
      this.rebuild(new Map(this.confirmed), [], this.notTaken(first.label, first.changes));
    }
    this.sendNext();
    this.options.status();
  }

  /** Nothing is sent until `rejoin`. */
  disconnected(): void {
    this.online = false;
    this.options.status();
  }

  /** The connection is back, with what happened meanwhile. */
  rejoin(joined: Joined): void {
    if (joined.edits) {
      this.accept(joined.edits);
      if (this.number !== joined.seq) {
        throw new Error(`the drawing is at ${this.number} after joining, and not at ${joined.seq}`);
      }
    } else if (joined.state) this.replace(new Map(joined.state), joined.seq, joined.pending);
    this.online = true;
    // whatever was asked before was asked on another connection
    this.asked = null;
    this.sendNext();
    this.options.status();
  }

  /** The whole drawing as it is now, without what happened in between. */
  private replace(next: State, seq: number, pending: Joined["pending"]): void {
    if (seq < this.number) {
      // an earlier drawing was put back: the numbers start again, and what came after it never happened
      this.forget(new Set(this.past));
      this.past = [];
      this.shifts = [];
      this.floor = this.latest = seq;
    }
    const base = new Map(this.confirmed);
    const first = this.queue[0];
    let refusal: Refusal | undefined;
    // when nobody can tell any more whether an edit arrived, the drawing can: it has all of it or it does not
    const there = ({ changes, back }: Waiting): boolean =>
      pending === "applied" ||
      (pending === "unknown" &&
        changes.every(({ key, value }, i) => {
          const now = next.get(key);
          if (!isOrder(key)) return same(now, value);
          const [was, mine, today] = [back[i]!.value, value, now].map((list) => (list ?? []) as string[]);
          return same(mergeOrder(was!, mine!, today!), today);
        }));
    if (first && first.id === this.asked && there(first)) {
      applyTo(base, first.changes);
      this.queue.shift();
      // somebody else may have done the same, and what they did is not for me to take back
      if (pending === "unknown") this.forget(new Set([first]));
      this.remember(
        { changes: first.changes, back: first.back, seq, by: this.options.me, mine: true },
        first,
      );
    } else if (first && first.id === this.asked && pending === "unknown") {
      // it may have been in, and somebody may have taken it out again: then it must not come back
      refusal = this.notTaken(first.label, first.changes, "changed");
    }
    const changes = between(base, next);
    if (changes.length) this.remember({ changes, back: backOf(base, changes), seq, by: null, mine: false });
    this.number = seq;
    const keys = changes.map(({ key }) => key);
    this.rebuild(next, keys, refusal);
  }

  /** Edits that follow the ones this copy has. */
  private accept(edits: readonly Edit[]): void {
    const others: Edit[] = [];
    let at = this.number;
    for (const edit of edits) {
      if (edit.seq !== ++at) throw new Error(`edit ${edit.seq} arrived while the drawing is at ${at - 1}`);
    }
    for (const edit of edits) {
      const first = this.queue[0];
      if (!first || edit.id !== first.id || others.length) {
        others.push(edit);
        continue;
      }
      this.asked = null;
      this.queue.shift();
      applyTo(this.confirmed, first.changes);
      this.number = edit.seq;
      this.remember(
        { changes: first.changes, back: first.back, seq: edit.seq, by: this.options.me, mine: true },
        first,
      );
    }
    if (others.length) this.follow(others);
  }

  /** What others did, put under the edits that are waiting here. */
  private follow(edits: readonly Edit[]): void {
    const base = this.confirmed;
    const next = this.queue.length ? new Map(base) : base;
    const keys: Key[] = [];
    for (const { changes, seq, by } of edits) {
      this.remember({ changes, back: backOf(next, changes), seq, by, mine: false });
      applyTo(next, changes);
      for (const { key } of changes) keys.push(key);
      this.number = seq;
    }
    if (next !== base) return this.rebuild(next, keys);
    // the usual case: nothing is waiting, and what is on the screen is what the server has
    const changes = between(this.live, next, keys);
    if (!changes.length) return;
    const back = backOf(this.live, changes);
    applyTo(this.live, changes);
    this.shifts.push({ changes, back, seq: this.number });
    this.redraw("other", changes, overlay(this.live, back));
  }

  /**
   * Works out the waiting edits again, now that the server is at `next`. `keys`
   * is what is different there. Each has to mean on top of `next` what it meant
   * to its author; if not it goes, and those after it are looked at without it.
   * `refused` is said about the first when it has to go anyway.
   *
   * An edit is always put against the drawing its author saw, and never against
   * what it came to when somebody else's last edit arrived: what others did and
   * took back at once has then left nothing behind in it.
   *
   * An undo takes back what its edit did and no more: what turns out to be done
   * by somebody else as well is theirs, and stays.
   */
  private rebuild(next: State, keys: Iterable<Key>, refused?: Refusal): void {
    const touched = new Set(keys);
    const refusals: Refusal[] = [];
    const queue: Waiting[] = [];
    let to = new Drawing(next);
    for (const edit of this.queue) {
      for (const { key } of edit.changes) touched.add(key);
      const mine = this.wants(edit);
      edit.spared = new Set([...edit.wanted, ...mine].map(({ key }) => key));
      if (refused && edit === this.queue[0]) {
        refusals.push(refused);
        continue;
      }
      if (!mine.length) continue;
      const meeting: Meeting = {
        mine,
        from: edit.saw,
        made: edit.saw.with(mine),
        theirs: between(edit.saw.state, to.state),
        seen: edit.saw,
        to,
        undo: edit.undo,
      };
      let result: Drawing | undefined;
      let changes = mine;
      if (meeting.theirs.length || mine !== edit.wanted) {
        const verdict = rebase(meeting);
        if ("objection" in verdict) {
          const recent = this.past.filter(({ seq, mine }) => seq > edit.since && !mine);
          // after another one of mine that went, it is most likely that one it needed
          refusals.push(this.refusal(edit.label, verdict.objection, meeting, recent, refusals.at(-1)?.by));
          continue;
        }
        // somebody else did exactly the same
        if (!verdict.changes.length) continue;
        ({ changes, result } = verdict);
      }
      const does = new Set(changes.map(({ key }) => key));
      for (const key of does) touched.add(key);
      edit.spared = new Set([...edit.spared].filter((key) => !does.has(key)));
      edit.changes = changes;
      edit.back = backOf(to.state, changes);
      to = to.with(changes, result);
      queue.push(edit);
    }
    const stays = new Set(queue);
    this.forget(new Set(this.queue.filter((edit) => !stays.has(edit))));
    this.queue = queue;
    this.confirmed = next;
    const before = this.live;
    this.live = to.state === next ? new Map(next) : to.state;
    const changes = between(before, this.live, touched);
    if (changes.length) {
      // the number is still the same when the server refuses an edit, and a menu may have been opened at it
      if (refused) this.latest = this.moment + REFUSED_STEP;
      this.shifts.push({ changes, back: backOf(before, changes), seq: refused ? this.latest : this.number });
      this.redraw(refusals.length ? "put-back" : "other", changes, before);
    } else alignFields(this.doc, this.live);
    for (const refusal of refusals) this.options.refused(refusal);
  }

  /**
   * What an edit is to do. For one that takes back another that is what the other
   * one does by now, and where it found things: somebody may have moved them first.
   */
  private wants({ wanted, of }: Waiting): Change[] {
    if (!of) return wanted;
    const { back, spared } = of.edit;
    const found = new Map(back.map((change) => [change.key, change]));
    const does = (key: Key): boolean => !spared.has(key);
    const wants = [
      ...wanted
        .filter(({ key }) => does(key))
        .map((change) => (isLayout(change.key) && !isOrder(change.key) && found.get(change.key)) || change),
      ...back.filter(({ key }) => does(key) && of.spared.has(key)),
    ];
    return same(wants, wanted) ? wanted : wants;
  }

  /* ---------------- helpers ---------------- */

  private redraw(from: "other" | "put-back" | "undo", changes: readonly Change[], before: Pieces): void {
    const gone = patch(this.doc, changes, before, this.live);
    syncBeyond(this.doc);
    alignFields(this.doc, this.live);
    this.options.changed({ from, gone });
  }

  /** Adds to what is known of the list. An edit of this window can still be taken back from there. */
  private remember(past: Past, was?: Waiting): void {
    this.past.push(past);
    if (was) for (const mark of [...this.undoable, ...this.redoable]) if (mark.at === was) mark.at = past;
    if (this.past.length <= PAST_LIMIT) return;
    this.forget(new Set(this.past.splice(0, PAST_LIMIT / 4)));
    this.floor = this.past[0]!.seq - 1;
    this.shifts = this.shifts.filter(({ seq }) => seq > this.floor);
  }

  /** Edits that are gone, or too old, cannot be taken back. */
  private forget(edits: ReadonlySet<Mark["at"]>): void {
    this.undoable = this.undoable.filter(({ at }) => !edits.has(at));
    this.redoable = this.redoable.filter(({ at }) => !edits.has(at));
  }

  /** An edit that goes whatever the others did. */
  private notTaken(label: string, changes: readonly Change[], what: Refusal["what"] = "server"): Refusal {
    const keys = changes.map(({ key }) => key);
    return { by: null, what, label, places: placesOf(keys, [new Drawing(this.live)]) };
  }

  private refusal(
    label: string,
    { what, keys }: Objection,
    meeting: Meeting,
    recent: readonly Past[],
    otherwise?: Person | null,
  ): Refusal {
    const drawings = [meeting.to, meeting.from, meeting.made, meeting.seen];
    const places = placesOf(keys, drawings);
    return {
      by: whoChanged(keys, recent, otherwise),
      what,
      label,
      places: places.length
        ? places
        : placesOf(
            meeting.mine.map(({ key }) => key),
            drawings,
          ),
    };
  }
}

/** The last one to change any of this; failing that `otherwise`, or whoever else was last at all. */
function whoChanged(keys: readonly Key[], edits: readonly Past[], otherwise?: Person | null): Person | null {
  const recent = [...edits].reverse();
  const inside = (key: Key): string => /^(table\/[^/]*\/row\/[^/]*\/|[^/]*\/[^/]*\/)/.exec(key)?.[0] ?? key;
  const exact = new Set(keys);
  const around = new Set(keys.map(inside));
  const found =
    recent.find(({ changes }) => changes.some(({ key }) => exact.has(key))) ??
    recent.find(({ changes }) => changes.some(({ key }) => around.has(inside(key))));
  if (found || otherwise === undefined) return (found ?? recent.find(({ mine }) => !mine))?.by ?? null;
  return otherwise;
}
