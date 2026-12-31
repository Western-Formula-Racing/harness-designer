import type { Change } from "../../src/collab/types.ts";
import { sleep, until, type Window } from "./tools.ts";

/** Somebody who edits without a pause, does again what did not go in, and comes back when the line is gone. */
export class Racer {
  readonly window: Window;
  /** ids of edits that were seen to come back, or reported as in the list */
  readonly saved = new Set<string>();
  /** ids the server said are not in the list */
  readonly refused = new Set<string>();
  private readonly random: () => number;
  private count = 0;
  stopped = false;
  /** sent, and not heard of since */
  inFlight = false;

  constructor(window: Window, random: () => number) {
    this.window = window;
    this.random = random;
  }

  private changes(): Change[] {
    const key = `cell/${Math.floor(this.random() * 40)}`;
    if (this.random() < 0.2) return [{ key }];
    return [
      { key, value: `${this.window.session} ${++this.count}` },
      { key: `by/${this.window.session}`, value: this.count },
    ];
  }

  /** Keeps trying to come back, as a browser does while the server is away. */
  private async comeBack(pending?: string): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      try {
        const joined =
          this.window.epoch === "" ? await this.window.join() : await this.window.rejoin(pending);
        if (pending !== undefined) {
          if (joined.pending === "unknown") throw new Error("the server does not know a new edit");
          (joined.pending === "applied" ? this.saved : this.refused).add(pending);
        }
        return;
      } catch (error) {
        if (!/not joined/.test(String(error))) throw error;
        await sleep(20);
      }
    }
  }

  /** Until so many edits are in the list. */
  async run(edits: number, { cuts = 0 } = {}): Promise<void> {
    const { window } = this;
    if (window.seq < 0 || window.closed !== null) await this.comeBack();
    while (this.saved.size < edits && !this.stopped) {
      const from = window.heard.length;
      let id: string;
      try {
        id = window.edit(this.changes());
        this.inFlight = true;
      } catch {
        await this.comeBack();
        continue;
      }
      if (this.random() < cuts) window.cut();
      const answered = (): string | undefined => {
        for (const message of window.heard.slice(from)) {
          if (message.type === "edit" && message.edit.id === id) return "saved";
          if (message.type === "behind" && message.id === id) return "behind";
          if (message.type === "refused" && message.id === id) return `refused ${message.why}`;
        }
        return undefined;
      };
      await until("an answer or a lost line", () => answered() !== undefined || window.closed !== null);
      this.inFlight = false;
      const answer = answered();
      if (answer === "saved") this.saved.add(id);
      else if (answer === "behind") this.refused.add(id);
      else if (answer !== undefined) throw new Error(answer);
      if (window.closed !== null) await this.comeBack(answer === undefined ? id : undefined);
    }
  }
}
