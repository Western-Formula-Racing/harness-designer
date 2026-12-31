/** Several people on one drawing, without a network: the list the server keeps, and messages that arrive when told to. */
import { LiveDoc, type Begun, type LiveDocOptions, type Outcome, type Refusal } from "@/collab/livedoc";
import { settle } from "@/core/settled";
import { applyTo, fromState, toState } from "@/collab/state";
import type { Change, Edit, Person, State } from "@/collab/types";
import { syncBeyond } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";

type Sent = Parameters<LiveDocOptions["send"]>[0];

/** The server: a numbered list, and nothing that looks at what is in an edit. */
export class Project {
  readonly edits: Edit[] = [];
  state: State;
  people: Someone[] = [];
  /** told of every edit that got in */
  took?: (edit: Edit) => void;

  constructor(doc: HarnessDoc) {
    settle(doc);
    this.state = toState(doc, "start");
  }

  get seq(): number {
    return this.edits.length;
  }

  submit(who: Someone, sent: Sent): void {
    if (sent.base !== this.seq) return who.hear({ behind: sent.id });
    const text = JSON.stringify(sent.changes);
    const edit: Edit = {
      seq: this.seq + 1,
      id: sent.id,
      by: who.person,
      at: 0,
      label: sent.label,
      changes: JSON.parse(text) as Change[],
    };
    this.edits.push(edit);
    applyTo(this.state, edit.changes);
    this.took?.(edit);
    for (const person of this.people) if (person.online) person.hear({ edit: structuredClone(edit) });
  }

  /** The drawing as somebody sees it who opens it now. */
  get doc(): HarnessDoc {
    const doc = fromState(this.state);
    syncBeyond(doc);
    return doc;
  }
}

type News = { edit: Edit } | { behind: string };

/** One browser window. What it sends and hears waits until `sends` and `hears` are called. */
export class Someone {
  readonly live: LiveDoc;
  readonly person: Person;
  readonly refusals: Refusal[] = [];
  readonly gone: string[] = [];
  readonly drawn: string[] = [];
  online = true;
  out: Sent[] = [];
  in: News[] = [];

  constructor(
    readonly project: Project,
    name: string,
  ) {
    this.person = { id: name.toLowerCase(), name };
    this.live = new LiveDoc({
      session: name.toLowerCase(),
      me: this.person,
      state: structuredClone([...project.state]),
      seq: project.seq,
      send: (edit) => void this.out.push(structuredClone(edit)),
      changed: ({ from, gone }) => {
        this.drawn.push(from);
        this.gone.push(...gone);
      },
      refused: (refusal) => void this.refusals.push(refusal),
      status: () => undefined,
    });
    project.people.push(this);
  }

  get doc(): HarnessDoc {
    return this.live.doc;
  }

  hear(news: News): void {
    this.in.push(news);
  }

  /** What the app does: change, settle, commit. `atOnce` is false when the document was changed before this. */
  do(change: (doc: HarnessDoc) => void, options: Begun & { label?: string } = {}): Outcome {
    change(this.doc);
    settle(this.doc);
    const { label = "edit", ...rest } = options;
    return this.live.commit(label, { atOnce: true, ...rest });
  }

  /** The oldest thing sent reaches the server. */
  sends(): boolean {
    const edit = this.out.shift();
    if (edit) this.project.submit(this, edit);
    return !!edit;
  }

  /** The oldest thing the server said arrives here. */
  hears(): boolean {
    const news = this.in.shift();
    if (!news) return false;
    if ("edit" in news) this.live.receive(news.edit);
    else this.live.behind(news.behind);
    return true;
  }

  /** The connection drops: what was on its way is lost, in both directions, or the edit still got there. */
  drops(arrived = false): void {
    if (arrived) this.sends();
    this.online = false;
    this.out = [];
    this.in = [];
    this.live.disconnected();
  }

  returns(how: "edits" | "state" | "unknown" = "edits"): void {
    const { project, live } = this;
    this.online = true;
    const asked = live.unanswered;
    const known = asked !== null && project.edits.some((edit) => edit.id === asked);
    const pending =
      asked === null ? undefined : how === "unknown" ? "unknown" : known ? "applied" : "not-applied";
    live.rejoin({
      seq: project.seq,
      ...(how === "edits"
        ? { edits: structuredClone(project.edits.slice(live.seq)) }
        : { state: structuredClone([...project.state]) }),
      ...(pending ? { pending } : {}),
    });
  }
}

/** Everything that is under way arrives. */
export function quiet(project: Project): void {
  for (let i = 0; i < 10_000; i++) {
    let busy = false;
    for (const person of project.people) {
      busy = person.sends() || busy;
      busy = person.hears() || busy;
    }
    if (!busy) return;
  }
  throw new Error("they never stop sending");
}
