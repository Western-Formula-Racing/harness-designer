/** Plays a script of steps on a driver, watches what happens and asks the oracle. */
import { syncBeyond } from "@/core/pininfo";
import type { HarnessDoc } from "@/core/types";
import type { Client, Did, Driver, Mutate, Project } from "./driver";
import { drawing, type DrawingName } from "./drawings";
import { asStore, isMarked, keepingMarks, markColumn } from "./marks";
import { opNamed, type Plan } from "./ops";
import { firstDifference, judge, type Act } from "./oracle";
import { sent } from "./problems";
import { stable } from "./facts";
import { Rand } from "./random";

export type Step =
  /** opens the menu, the editor or the drag of an operation; `seed` decides what it is done to */
  | { do: "open"; by: number; op: string; seed: number }
  /** does what is open */
  | { do: "commit"; by: number }
  | { do: "undo" | "redo"; by: number }
  /** delivers so many messages one way */
  | { do: "up" | "down"; by: number; count: number }
  | { do: "cut" | "back"; by: number }
  | { do: "join" }
  /** everything on its way arrives */
  | { do: "calm" };

export interface Script {
  drawing: DrawingName;
  clients: number;
  steps: readonly Step[];
}

export interface Outcome {
  wrong: string[];
  /** what was done, in words */
  story: string[];
  made: number;
  accepted: number;
  refused: number;
}

/** More messages than this, once everybody has stopped, is a drawing that never comes to rest. */
const ENOUGH = 120;

/** How often an operation is given something else to work on before it is left to change nothing. */
const TRIES = 6;

interface Open {
  plan: Plan;
  before: HarnessDoc;
  after: HarnessDoc;
  opened: unknown;
  known: number;
  instant: boolean;
}

const copy = (doc: HarnessDoc): HarnessDoc => JSON.parse(JSON.stringify(doc)) as HarnessDoc;

export async function play(driver: Driver, script: Script): Promise<Outcome> {
  const start = drawing(script.drawing);
  const project = await driver.start(copy(start));
  try {
    return await new Player(driver, project, start).play(script);
  } finally {
    await project.close();
  }
}

class Player {
  private readonly clients: Client[] = [];
  private readonly online: boolean[] = [];
  private readonly open = new Map<number, Open>();
  private readonly acts: Act[] = [];
  private readonly wrong: string[] = [];
  private readonly story: string[] = [];
  private marks = 0;

  constructor(
    private readonly driver: Driver,
    private readonly project: Project,
    private start: HarnessDoc,
  ) {}

  async play(script: Script): Promise<Outcome> {
    for (let i = 0; i < script.clients; i++) await this.join();
    // a project begins with a drawing that is worked out, whatever the file said
    if (this.clients[0]) this.start = copy(this.clients[0].doc());
    for (const step of script.steps) {
      try {
        await this.step(step);
      } catch (error) {
        this.wrong.push(
          `${JSON.stringify(step)} threw ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
        );
        break;
      }
    }
    if (!this.wrong.length) await this.finish();
    const { acts, clients } = this;
    const log = this.project.log();
    const notices = clients.map((c) => c.notices());
    this.wrong.push(...judge({ start: this.start, acts, log, notices }));
    return {
      wrong: this.wrong,
      story: this.story,
      made: acts.filter((a) => a.did.did === "made" || a.did.did === "refused").length,
      accepted: log.length,
      refused: notices.reduce((n, list) => n + list.length, 0),
    };
  }

  private async join(): Promise<void> {
    this.clients.push(await this.project.join());
    this.online.push(true);
  }

  private async step(step: Step): Promise<void> {
    if (step.do === "join") {
      await this.join();
      this.story.push(`client ${this.clients.length - 1} opens the project`);
      return;
    }
    if (step.do === "calm") {
      await this.calm();
      this.story.push("everything arrives");
      return;
    }
    const client = this.clients[step.by];
    if (!client) return;
    switch (step.do) {
      case "open":
        this.openMenu(client, step);
        return;
      case "commit":
        await this.commit(client, step.by);
        return;
      case "undo":
      case "redo":
        // nobody presses Ctrl+Z with a menu open or in the middle of a drag
        if (!this.open.has(step.by)) await this.back(client, step.by, step.do);
        return;
      case "up":
      case "down": {
        let n = 0;
        while (n < step.count && (await this.deliver(client, step.do))) n++;
        if (n)
          this.story.push(
            step.do === "up"
              ? `${n} of client ${step.by} arrive at the server`
              : `client ${step.by} hears ${n}`,
          );
        return;
      }
      case "cut":
        if (!this.online[step.by] || this.open.has(step.by)) return;
        this.online[step.by] = false;
        await client.cut();
        this.story.push(`client ${step.by} loses the connection`);
        return;
      case "back":
        await this.reconnect(step.by);
        return;
    }
  }

  private async reconnect(by: number): Promise<void> {
    if (this.online[by]) return;
    this.online[by] = true;
    await this.clients[by]!.back();
    this.story.push(`client ${by} has a connection again`);
  }

  private openMenu(client: Client, { by, op, seed }: { by: number; op: string; seed: number }): void {
    if (this.open.has(by) || !this.online[by]) return;
    const opened = client.open();
    const doc = client.doc();
    const before = copy(doc);
    // what they mean: the same thing done to exactly what they are looking at
    const meant = this.choose(op, before, seed);
    const plan = meant && opNamed(op).plan(doc, new Rand(meant.seed));
    if (!meant || !plan) return;
    if (meant.words !== plan.words)
      throw new Error(`chose twice and not alike: ${meant.words}, ${plan.words}`);
    this.open.set(by, {
      plan,
      before,
      after: meant.after,
      opened,
      known: this.project.log().length,
      instant: opNamed(op).instant === true,
    });
    if (plan.drag) {
      client.beginLive(opened);
      client.live(plan.drag);
    }
    this.story.push(`client ${by} opens "${plan.words}"`);
  }

  /** What to do the operation to. A choice that would change nothing is mostly chosen again, as a person would. */
  private choose(
    op: string,
    before: HarnessDoc,
    seed: number,
  ): { seed: number; words: string; after: HarnessDoc } | null {
    let last = null;
    for (let i = 0; i < TRIES; i++) {
      const after = copy(before);
      const plan = opNamed(op).plan(after, new Rand(seed + i));
      if (!plan) continue;
      asStore(after, this.kept(plan.drag ? both(plan.drag, plan.commit) : plan.commit, "x"));
      last = { seed: seed + i, words: plan.words, after };
      if (sent(after) !== sent(before)) return last;
    }
    return last;
  }

  private async commit(client: Client, by: number): Promise<void> {
    const open = this.open.get(by);
    if (!open) return;
    this.open.delete(by);
    const { plan, opened, known } = open;
    let { before, after } = open;
    if (open.instant) {
      before = copy(client.doc());
      after = asStore(copy(before), this.kept(plan.commit, "x"));
    }
    const screen = stable(client.doc())!;
    let did: Did;
    if (plan.drag) {
      client.live(this.kept(plan.commit, String(by)));
      did = await client.endLive(plan.words);
    } else {
      did = await client.edit(this.kept(plan.commit, String(by)), plan.words, {
        opened,
        ...(plan.anchored ? { anchored: true } : {}),
      });
    }
    const now = stable(client.doc())!;
    this.acts.push({
      by,
      kind: "edit",
      words: plan.words,
      did,
      before,
      after,
      known,
      offline: !this.online[by],
      // half way through a drag the screen is neither one nor the other
      screen: { before: plan.drag ? (did.did === "made" ? "" : now) : screen, after: now },
      own: copy(client.doc()),
      overtaken: !plan.drag && stable(before) !== screen,
    });
    this.story.push(`client ${by} does "${plan.words}"${said(did)}`);
  }

  private kept(mutate: Mutate, who: string): Mutate {
    return keepingMarks(mutate, () => `~${who}-${++this.marks}`);
  }

  private async back(client: Client, by: number, kind: "undo" | "redo"): Promise<void> {
    const before = copy(client.doc());
    const known = this.project.log().length;
    const did = await client[kind]();
    const after = copy(client.doc());
    if (did.did !== "nothing") {
      const last = [...this.acts].reverse().find((a) => a.by === by && a.kind === "edit");
      const words = `${kind} after "${last?.words ?? "nothing"}"`;
      this.acts.push({
        by,
        kind,
        words,
        did,
        before,
        after,
        known,
        offline: !this.online[by],
        screen: { before: stable(before)!, after: stable(after)! },
      });
    } else if (stable(before) !== stable(after))
      this.wrong.push(`client ${by}: ${kind} said it did nothing and changed the drawing`);
    this.story.push(`client ${by} presses ${kind}${said(did)}`);
  }

  /** Delivers one message, and looks whether the drawing on the screen is still made of the same objects. */
  private async deliver(client: Client, way: "up" | "down"): Promise<boolean> {
    if (way === "up" || !this.driver.inPlace) return this.project.deliver(client, way);
    const doc = client.doc();
    const was = objects(doc);
    const any = await this.project.deliver(client, way);
    if (client.doc() !== doc)
      this.wrong.push(`client ${this.clients.indexOf(client)}: the document was replaced while it was open`);
    // a file that is read in brings new rows for all of its table, and they bear the marks of the old ones
    const imported = this.acts.some(({ words }) => words.includes("import a CSV"));
    for (const [key, object] of objects(client.doc())) {
      const old = was.get(key);
      if (old && old !== object && !(imported && key.includes(" row "))) {
        this.wrong.push(`client ${this.clients.indexOf(client)}: ${key} is another object after a message`);
        break;
      }
    }
    return any;
  }

  private async calm(): Promise<void> {
    const most = ENOUGH + this.acts.length * this.clients.length * 4;
    let delivered = 0;
    for (let before = -1; before !== delivered;) {
      before = delivered;
      for (const way of ["up", "down"] as const) {
        for (const client of this.clients) {
          while (await this.deliver(client, way)) {
            if (++delivered <= most) continue;
            this.wrong.push(`still sending after ${delivered} messages, with nobody doing anything`);
            return;
          }
        }
      }
    }
  }

  /** Everybody stops, everything arrives, one more person opens the project, and all look at the same drawing. */
  private async finish(): Promise<void> {
    for (const by of this.open.keys()) await this.commit(this.clients[by]!, by);
    for (let by = 0; by < this.clients.length; by++) await this.reconnect(by);
    await this.calm();
    // anything that was waiting for its time has it now
    for (let i = 0; i < 3; i++) {
      await this.project.tick(20_000);
      await this.calm();
    }
    const still = this.project.sent();
    for (let i = 0; i < 3; i++) {
      await this.project.tick(60_000);
      await this.calm();
    }
    if (this.project.sent() !== still)
      this.wrong.push(`${this.project.sent() - still} edits were sent after everybody had stopped`);
    await this.join();

    const log = this.project.log();
    const server = log.length ? log[log.length - 1]!.doc() : this.start;
    const right = stable(asBeyond(server))!;
    this.clients.forEach((client, i) => {
      const last = i === this.clients.length - 1 ? " (who joined at the end)" : "";
      const doc = client.doc();
      if (sent(doc) !== sent(server))
        this.wrong.push(
          `client ${i}${last} sees another drawing than the server has: ${firstDifference(sent(server), sent(doc))}`,
        );
      else if (stable(doc) !== right)
        this.wrong.push(`client ${i}${last} has other values for where wires come out past a splice`);
    });
  }
}

const both =
  (a: Mutate, b: Mutate): Mutate =>
  (doc) => {
    a(doc);
    b(doc);
  };

/** The drawing with what every browser works out for itself. */
const asBeyond = (doc: HarnessDoc): HarnessDoc => {
  const full = copy(doc);
  syncBeyond(full);
  return full;
};

const said = (did: Did): string =>
  ({
    made: "",
    nothing: ", which changes nothing",
    refused: ", and is told it cannot",
    paused: ", but editing is paused",
  })[did.did];

/** The entities and the rows of a drawing, by what they are known by. */
function objects(doc: HarnessDoc): Map<string, object> {
  const out = new Map<string, object>();
  for (const list of [doc.nodes, doc.segments, doc.inlines, doc.tables, doc.modules ?? []]) {
    for (const entity of list) out.set(entity.id, entity);
  }
  if (!isMarked(doc)) return out;
  for (const table of doc.tables) {
    const col = markColumn(table);
    if (col >= 0) for (const row of table.rows) out.set(`${table.id} row ${row[col]}`, row);
  }
  return out;
}
