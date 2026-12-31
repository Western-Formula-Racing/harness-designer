import type { HarnessDoc, Table } from "@/core/types";
import { problemsOf } from "./problems";
import { applyTo, cellRoles, fromState, orderKey, refsIn, refsOf, type CellRole, type Place } from "./state";
import type { Change, State } from "./types";
import { rowFacts, wiringOf, type RowFacts, type Wiring } from "./wiring";

/** A drawing at one moment. What it takes to look at it is worked out when somebody does. */
export class Drawing {
  private made?: HarnessDoc;
  private wires?: Wiring;
  private said?: Map<string, RowFacts>;
  private wrong?: Set<string>;
  private roles?: Map<string, (col: number) => CellRole>;

  constructor(readonly state: State) {}

  get doc(): HarnessDoc {
    return (this.made ??= fromState(this.state));
  }
  get wiring(): Wiring {
    return (this.wires ??= wiringOf(this.doc));
  }
  get facts(): Map<string, RowFacts> {
    return (this.said ??= rowFacts(this.doc, this.wiring));
  }
  get problems(): Set<string> {
    return (this.wrong ??= problemsOf(this.doc, this.wiring));
  }

  table(ref: string): Table | undefined {
    return this.doc.tables[refsIn(this.state, orderKey("tables")).indexOf(ref)];
  }

  role(place: Extract<Place, { on: "cell" }>): CellRole | undefined {
    if (!this.roles) {
      const refs = refsOf("tables", this.doc.tables);
      this.roles = new Map(this.doc.tables.map((table, i) => [refs[i]!, cellRoles(table)]));
    }
    return place.col === null ? undefined : this.roles.get(place.ref)?.(place.col);
  }

  /** The drawing after some changes. `like` is one that says the same already, and spares looking at it again. */
  with(changes: readonly Change[], like?: Drawing): Drawing {
    const state = new Map(this.state);
    applyTo(state, changes);
    const next = new Drawing(state);
    next.wires = like?.wires;
    next.said = like?.said;
    next.wrong = like?.wrong;
    return next;
  }
}
