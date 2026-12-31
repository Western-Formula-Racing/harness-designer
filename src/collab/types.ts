/**
 * Live editing: what the browser, the server and the tests agree on.
 *
 * Only types and constants, written so that Node can load the file without a
 * build: no enums, no namespaces, no parameter properties.
 *
 * A project is a numbered list of edits: 1, 2, 3. An edit is accepted only if it
 * was made on the newest number, so everybody has the same drawing by applying
 * the same list, and no two edits are ever merged by the server. A browser that
 * was behind works its edit out again on the newer drawing, or drops it and says so.
 */

/** Goes up with any change to the keys, the values or the messages. */
export const PROTOCOL = 1;

export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };

/**
 * One separately stored piece of a drawing, such as `node/n4/x` or
 * `table/t2/row/r9a-3/1`. What the keys are is the business of `state.ts` alone:
 * the server stores them and never reads anything into them.
 */
export type Key = string;

/** A whole drawing, piece by piece. */
export type State = Map<Key, Json>;

/** Puts a value under a key, or takes the key away when there is no `value`. */
export interface Change {
  key: Key;
  value?: Json;
}

/** Someone who is signed in. The server fills this in, never the browser. */
export interface Person {
  /** permanent, made by the server, not the email */
  id: string;
  name: string;
}

/** An edit in the list. */
export interface Edit {
  /** 1, 2, 3 within the project, with no gaps */
  seq: number;
  /** made by the browser, new for every edit */
  id: string;
  by: Person;
  /** the server's clock, ms */
  at: number;
  /** what kind of edit it was, the `reason` the store was given */
  label: string;
  changes: Change[];
}

/* ---------------- messages, JSON text over `/ws/v1/projects/<id>` ---------------- */

/** Where somebody is. Never stored and never part of the drawing. */
export interface Presence {
  /** one open window */
  session: string;
  person: Person;
  /** 0 to 7, given out by the server */
  color: number;
  /** what the browser last said about itself; the server only passes it on */
  where: Json;
}

export type ClientMessage =
  /** always the first message */
  | {
      type: "join";
      protocol: number;
      /** random, new for every load of the page */
      session: string;
      /** the last edit this browser holds, when it is coming back */
      since?: { epoch: string; seq: number };
      /** an edit it sent and has no answer to */
      pending?: string;
    }
  /** `base` is the number of the newest edit it was made on */
  | { type: "edit"; id: string; base: number; label: string; changes: Change[] }
  | { type: "where"; where: Json };

export type ServerMessage =
  | {
      type: "joined";
      you: Person;
      project: { id: string; name: string };
      /** changes when the list was replaced, by restoring a backup for example: an older copy is then worth nothing */
      epoch: string;
      /** the number the drawing is at once everything in this message is applied */
      seq: number;
      /** the whole drawing at `seq`; left out when `edits` is there */
      state?: [Key, Json][];
      /** the edits after `since`, when the server still has them all */
      edits?: Edit[];
      /** whether the `pending` edit is in the list; left out when it was not asked, "unknown" when it is too long ago to tell */
      pending?: "applied" | "not-applied" | "unknown";
      people: Presence[];
    }
  /**
   * An accepted edit, on disk before it is sent. Everybody gets it, the one who
   * made it too: seeing your own id come back is what "Saved" means.
   */
  | { type: "edit"; edit: Edit }
  /** the edit was not made on the newest number, and nothing was changed. The edits it lacks were sent before this. */
  | { type: "behind"; id: string; seq: number }
  /** it can never be accepted as it is */
  | { type: "refused"; id: string; why: "too-large" | "invalid" }
  | { type: "people"; people: Presence[] }
  | { type: "renamed"; name: string; by: Person }
  /** every 15 s, so that both ends notice a dead connection */
  | { type: "alive" }
  /** the server closes the connection after this */
  | { type: "closing"; why: CloseReason };

export type CloseReason =
  /** the sign-in ran out or was taken away: load the page again */
  | "signed-out"
  /** this browser runs an older or newer app than the server: load the page again */
  | "protocol"
  | "deleted"
  | "no-project"
  /** too many messages, or one that makes no sense */
  | "refused"
  /** the server is stopping or cannot write to its disk: try again shortly */
  | "unavailable";

/* ---------------- HTTP, JSON under `/api/v1` ---------------- */

/** GET `/me`. PUT `/me` takes `{ name }` and gives the same back. */
export interface Me {
  person: Person;
  /** true until they have said what to be called */
  needsName: boolean;
}

export interface ProjectSummary {
  id: string;
  name: string;
  seq: number;
  createdAt: number;
  updatedAt: number;
  updatedBy: Person | null;
  /** who has it open now */
  open: Person[];
  /** in the Deleted list since */
  deletedAt?: number;
  deletedBy?: Person;
  /** it cannot be opened: its files are damaged */
  damaged?: boolean;
}

/** GET `/projects` */
export interface ProjectList {
  projects: ProjectSummary[];
  deleted: ProjectSummary[];
}

/** POST `/projects` gives a `ProjectSummary`. */
export interface CreateProject {
  name: string;
  state: [Key, Json][];
}

/**
 * PATCH `/projects/<id>` takes `{ name }`, DELETE puts it in the Deleted list and
 * POST `/projects/<id>/restore` takes it out again. All give a `ProjectSummary`.
 *
 * GET `/projects/<id>/state?seq=<n>` gives this; without `seq`, the newest.
 */
export interface ProjectState {
  name: string;
  seq: number;
  state: [Key, Json][];
}

/** GET `/projects/<id>/versions`, newest first: a stretch of work and the number it ended at. */
export interface Version {
  seq: number;
  at: number;
  by: Person[];
  edits: number;
}

/** POST `/projects/<id>/copy` gives a `ProjectSummary`. Without `seq`, the newest. */
export interface CopyProject {
  name: string;
  seq?: number;
}

/** Any answer that is not 2xx. `code` is for the program, never shown as it is. */
export interface ApiError {
  error: {
    code:
      | "signed-out"
      | "not-found"
      | "name-taken"
      | "invalid"
      | "too-large"
      | "too-many"
      | "damaged"
      | "storage"
      | "forbidden";
  };
}

/** Every request that is not a GET carries this header, which another website cannot send. */
export const REQUEST_HEADER = "x-harness";

export const LIMITS = {
  /** one message or one request, in bytes */
  messageBytes: 16 * 1024 * 1024,
  changes: 100_000,
  keyLength: 400,
  nameLength: 120,
  labelLength: 80,
  /** how deep a value may be nested */
  depth: 12,
  whereBytes: 2048,
} as const;
