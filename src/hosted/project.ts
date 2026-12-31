/**
 * An open project: joins the drawing on the screen to the server and to what is
 * shown around it. It takes the place that the linked file and the browser's own
 * copy have for somebody who works alone.
 */
import type { AppContext, FileApi } from "@/app/context";
import type { OpenProject } from "@/app/page";
import { LiveDoc, type Outcome, type Refusal } from "@/collab/livedoc";
import type { CloseReason, Person, Presence, ServerMessage } from "@/collab/types";
import type { SharedEdits, Store } from "@/core/store";
import type { Viewport } from "@/core/types";
import { t } from "@/i18n";
import { saveDocToFile } from "@/io/file";
import { safeGet, safeSet } from "@/io/storage";
import type { MenuItem } from "@/ui/menu";
import { showsBoard, showsSchematic } from "@/ui/viewmode";
import { problemCode, type HostedApi } from "./api";
import type { Link, LinkEvents } from "./link";
import { createLiveBar, type LiveBar, type SaveState } from "./livebar";
import { createNotices, type Notices } from "./notices";
import { createPaused, type Paused, type PauseReason } from "./paused";
import { createPointers, type Pointers } from "./pointers";
import { followPointer } from "./pointing";
import { projectAddress } from "./projects";
import { showVersions } from "./versions";
import type { Sheet, SheetView } from "./where";
import { problemText } from "./words";

type Joined = Extract<ServerMessage, { type: "joined" }>;

const BAR_STATE: Record<PauseReason, SaveState> = {
  lost: "lost",
  "signed-out": "signed-out",
  "cannot-save": "cannot-save",
  deleted: "paused",
  outdated: "paused",
  broken: "paused",
};

const PAUSE: Partial<Record<CloseReason, PauseReason>> = {
  "signed-out": "signed-out",
  protocol: "outdated",
  deleted: "deleted",
  "no-project": "deleted",
};

/** Kept in this browser, "off" once somebody does not want to see them. */
const POINTERS_KEY = "harness.pointers";

function sheetView(
  sheet: Sheet,
  drawing: string,
  { shown, viewport }: { shown(): boolean; viewport(): Viewport },
): SheetView {
  const svg = document.querySelector<SVGSVGElement>(drawing)!;
  return {
    sheet,
    canvas: document.querySelector<HTMLElement>(`.canvas--${sheet}`)!,
    shown,
    area: () => svg.getBoundingClientRect(),
    viewport,
  };
}

const isTextField = (target: EventTarget | null): target is HTMLInputElement =>
  target instanceof HTMLInputElement && target.type === "text";

export interface SharedProjectOptions {
  api: HostedApi;
  session: string;
  joined: Joined;
  /** for what comes back over the connection from now on */
  link: Pick<Link, "send" | "where" | "hurry" | "stop">;
  /** to the Projects page, or to another project */
  go(address: string): void;
  reload(): void;
}

export class SharedProject implements OpenProject, SharedEdits {
  readonly bar: HTMLElement;
  readonly file: FileApi;
  /** what the connection reports to, once the project is open */
  readonly events: LinkEvents;

  private readonly live: LiveDoc;
  private readonly liveBar: LiveBar;
  private readonly notices: Notices;
  private readonly me: Person;
  private readonly id: string;
  private name: string;
  private epoch: string;
  private store: Store | null = null;
  private app: AppContext | null = null;
  private pausedLine: Paused | null = null;
  private pointers: Pointers | null = null;
  /** once nothing can be told any more */
  private stopPointing = (): void => {};
  private pointersShown = safeGet(POINTERS_KEY) !== "off";
  /** kept for the pointers, which can only be shown once the editor is there */
  private people: readonly Presence[];
  private pause: PauseReason | null = null;
  /** the number of the drawing that the views have actually drawn, which is what a click is about */
  private drawn: number;
  private frame: number | null = null;
  /** what is in the field that is being left just now */
  private typed: string | undefined;

  constructor(private readonly options: SharedProjectOptions) {
    const { joined, session, link } = options;
    this.me = joined.you;
    this.id = joined.project.id;
    this.name = joined.project.name;
    this.epoch = joined.epoch;
    this.people = joined.people;
    this.live = new LiveDoc({
      session,
      me: joined.you,
      state: joined.state ?? [],
      seq: joined.seq,
      send: (edit) => link.send(edit),
      changed: ({ gone }) => {
        this.store?.changedOutside(gone);
        this.follow();
      },
      refused: (refusal) => this.tellRefused(refusal),
      status: () => this.showState(),
    });
    this.drawn = joined.seq;
    this.notices = createNotices(document.body, this.me.id);
    this.liveBar = createLiveBar({
      name: this.name,
      state: "saved",
      people: joined.people,
      me: this.me.id,
      back: () => this.options.go("/"),
      versions: () => void this.openVersions(),
      pointersShown: () => this.pointersShown,
      showPointers: (on) => this.showPointers(on),
    });
    this.bar = this.liveBar.element;
    this.file = this.asFile();
    this.events = this.listen();
    this.showName();
  }

  /* ---------------- for the page ---------------- */

  open(store: Store): void {
    this.store = store;
    store.share(this, this.live.doc);
    store.on("paused", () => {
      this.pausedLine?.remind();
      if (this.typed) this.notices.paused(this.typed);
    });
    // a panel writes what is in a field as the field is left, and shows what the drawing says after that
    document.addEventListener(
      "change",
      ({ target }) => {
        this.typed = target instanceof HTMLTextAreaElement || isTextField(target) ? target.value : undefined;
        setTimeout(() => (this.typed = undefined), 0);
      },
      true,
    );
  }

  attach(app: AppContext): void {
    this.app = app;
    this.pausedLine = createPaused({
      views: document.querySelector<HTMLElement>("#views")!,
      reload: () => this.options.reload(),
      back: () => this.options.go("/"),
      download: () => this.download(),
    });
    this.showState();
    this.startPointers(app);
    window.addEventListener("online", () => this.options.link.hurry());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") this.options.link.hurry();
    });
    window.addEventListener("beforeunload", (ev) => {
      if (this.live.waiting) ev.preventDefault();
    });
  }

  private startPointers(app: AppContext): void {
    const { link, session } = this.options;
    const sheets = [
      sheetView("board", "#svg", { shown: showsBoard, viewport: () => app.store.view }),
      sheetView("schematic", "#schematicSvg", {
        shown: showsSchematic,
        viewport: () => app.schematic.viewport,
      }),
    ];
    this.pointers = createPointers({ sheets, session });
    this.pointers.show(this.pointersShown);
    this.pointers.setPeople(this.people);
    // copied, since only a plain object counts as `Json`
    this.stopPointing = followPointer({ sheets, say: (place) => link.where(place && { ...place }) });
  }

  private showPointers(on: boolean): void {
    this.pointersShown = on;
    safeSet(POINTERS_KEY, on ? "on" : "off");
    this.pointers?.show(on);
  }

  fileMenu(): MenuItem[] {
    return [
      { label: t("live.bar.back"), run: () => this.options.go("/") },
      { label: t("live.projects.download"), run: () => this.download() },
      { label: t("live.bar.versions"), run: () => void this.openVersions() },
    ];
  }

  private asFile(): FileApi {
    const nothing = (): Promise<void> => Promise.resolve();
    return {
      supported: false,
      attached: false,
      name: null,
      autosaving: true,
      stale: false,
      onChange: () => () => {},
      open: nothing,
      reload: nothing,
      detach: () => {},
      // pressed out of habit: every edit is on its way as soon as it is made
      save: nothing,
      saveAs: () => {
        this.download();
        return Promise.resolve();
      },
    };
  }

  private download(): void {
    saveDocToFile(this.live.doc, this.name);
  }

  private async openVersions(): Promise<void> {
    try {
      const copy = await showVersions(this.options.api, { id: this.id, name: this.name });
      if (copy) this.options.go(projectAddress(copy.id));
    } catch (error) {
      const code = problemCode(error);
      if (code === "signed-out") this.stopFor("signed-out");
      else this.app?.toast.show(problemText(code));
    }
  }

  /* ---------------- for the store ---------------- */

  get seq(): number {
    return this.drawn;
  }
  get paused(): boolean {
    return this.pause !== null;
  }
  get canUndo(): boolean {
    return this.live.canUndo;
  }
  get canRedo(): boolean {
    return this.live.canRedo;
  }

  commit(
    reason: string,
    { since, ...how }: { since: number | null; anchored: boolean; atOnce: boolean },
  ): "made" | "nothing" | "refused" {
    const outcome = this.live.commit(reason, { since: since ?? this.drawn, ...how });
    const made = this.took(outcome, (refusal) => this.tellRefused(refusal));
    return outcome.ok ? (made ? "made" : "nothing") : "refused";
  }
  revert(): void {
    this.live.revert();
  }
  undo(): boolean {
    return this.took(this.live.undo(), ({ by }) => this.notices.undoFailed(by));
  }
  redo(): boolean {
    return this.took(this.live.redo(), ({ by }) => this.notices.redoFailed(by));
  }

  private took(outcome: Outcome, tell: (refusal: Refusal) => void): boolean {
    this.showState();
    if (outcome.ok) return outcome.changed;
    tell(outcome.refusal);
    return false;
  }

  /* ---------------- for the connection ---------------- */

  private listen(): LinkEvents {
    return {
      held: () => ({
        since: { epoch: this.epoch, seq: this.live.seq },
        ...(this.live.unanswered ? { pending: this.live.unanswered } : {}),
      }),
      joined: (message) => {
        if (message.epoch !== this.epoch) this.store?.outdateHolds();
        this.epoch = message.epoch;
        this.name = message.project.name;
        this.live.rejoin(message);
        this.setPeople(message.people);
        this.showName();
        this.pauseFor(null);
      },
      edit: ({ edit }) => {
        this.live.receive(edit);
        // nothing on the screen has to change for one's own edit, but its number counts
        this.follow();
        this.showState();
      },
      behind: ({ id }) => this.live.behind(id),
      refused: ({ id }) => this.live.serverRefused(id),
      people: ({ people }) => this.setPeople(people),
      renamed: ({ name }) => {
        this.name = name;
        this.showName();
      },
      down: (why) => {
        this.live.disconnected();
        this.pauseFor(why === "unavailable" ? "cannot-save" : "lost");
      },
      ended: (why) => {
        this.live.disconnected();
        this.stopFor(PAUSE[why] ?? "lost");
      },
      broke: (error) => {
        console.error("[harness] an edit could not be applied:", error);
        this.live.disconnected();
        this.stopPointing();
        this.pauseFor("broken");
      },
    };
  }

  private setPeople(people: readonly Presence[]): void {
    this.people = people;
    this.liveBar.setPeople(people);
    this.pointers?.setPeople(people);
  }

  private stopFor(reason: PauseReason): void {
    this.options.link.stop();
    this.stopPointing();
    this.pauseFor(reason);
  }

  private pauseFor(reason: PauseReason | null): void {
    this.pause = reason;
    // paused means that nothing is heard any more: the bar goes on saying who was here, but not where
    if (reason) {
      this.people = [];
      this.pointers?.clear();
    }
    this.showState();
  }

  /** The views draw in the next frame, and until then the screen shows the drawing as it was. */
  private follow(): void {
    this.frame ??= requestAnimationFrame(() => {
      this.frame = null;
      this.drawn = this.live.moment;
    });
  }

  /* ---------------- on the screen ---------------- */

  private showState(): void {
    const { pause } = this;
    this.liveBar.setState(pause ? BAR_STATE[pause] : this.live.waiting ? "saving" : "saved");
    this.pausedLine?.set(pause, this.live.waiting);
  }

  private showName(): void {
    this.liveBar.setName(this.name);
    document.title = `${this.name} · ${t("app.name")}`;
  }

  private tellRefused({ by, what, places }: Refusal): void {
    this.notices.notApplied({ by, what, places, typed: this.typed });
  }
}
