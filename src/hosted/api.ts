/**
 * The HTTP half of the server: projects, versions and who one is.
 *
 * Every failure comes out as an `ApiProblem` with a code, so a screen never has
 * to look at a status or at a parse error. The one that needs care is a sign-in
 * that ran out: what stands in front of the server then answers in its place,
 * with a redirect to its own login page or with that page itself.
 */
import { REQUEST_HEADER } from "@/collab/types";
import type {
  ApiError,
  CopyProject,
  CreateProject,
  Me,
  ProjectList,
  ProjectState,
  ProjectSummary,
  Version,
} from "@/collab/types";

export type ProblemCode =
  | ApiError["error"]["code"]
  /** the server could not be reached, or is not up */
  | "offline"
  /** the connection broke after a change was sent, so it may have been made */
  | "unsure"
  | "unexpected";

export class ApiProblem extends Error {
  override readonly name = "ApiProblem";
  constructor(readonly code: ProblemCode) {
    super(code);
  }
}

/** What went wrong, for anything that was thrown. */
export const problemCode = (error: unknown): ProblemCode =>
  error instanceof ApiProblem ? error.code : "unexpected";

export interface HostedApi {
  me(): Promise<Me>;
  setName(name: string): Promise<Me>;
  projects(): Promise<ProjectList>;
  create(project: CreateProject): Promise<ProjectSummary>;
  rename(id: string, name: string): Promise<ProjectSummary>;
  /** puts it in the Deleted list */
  remove(id: string): Promise<ProjectSummary>;
  restore(id: string): Promise<ProjectSummary>;
  /** without `seq`, the newest */
  state(id: string, seq?: number): Promise<ProjectState>;
  versions(id: string): Promise<Version[]>;
  copy(id: string, copy: CopyProject): Promise<ProjectSummary>;
}

const BASE = "/api/v1";
/** A connection that hangs must turn into "no connection" while the person is still looking. */
const SHORT_MS = 20_000;
/** A whole drawing, over the line of a garage. */
const LONG_MS = 120_000;

const KNOWN: ReadonlySet<string> = new Set<ApiError["error"]["code"]>([
  "signed-out",
  "not-found",
  "name-taken",
  "invalid",
  "too-large",
  "too-many",
  "damaged",
  "storage",
  "forbidden",
]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** The code in an error answer, when it is one of ours. */
function codeOf(body: unknown): ApiError["error"]["code"] | null {
  const error = isObject(body) ? body["error"] : null;
  const code = isObject(error) ? error["code"] : null;
  return typeof code === "string" && KNOWN.has(code) ? (code as ApiError["error"]["code"]) : null;
}

export function createApi(send: typeof fetch = (input, init) => fetch(input, init)): HostedApi {
  async function call<T>(method: string, path: string, body?: unknown, ms = SHORT_MS): Promise<T> {
    // anything but a POST can simply be done again
    const broken = (): ApiProblem => new ApiProblem(method === "POST" ? "unsure" : "offline");
    const headers: Record<string, string> = { accept: "application/json" };
    if (method !== "GET") headers[REQUEST_HEADER] = "1";
    if (body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      response = await send(BASE + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // followed, it would end at the login page of another site, which the browser
        // reports as the same nameless failure as a cable pulled out
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(ms),
      });
    } catch {
      throw broken();
    }

    if (!/\bjson\b/i.test(response.headers.get("content-type") ?? "")) {
      // Our server only ever answers with JSON. A redirect, which has no type at all, and a
      // page are the sign-in in front of it, except for the page that says it is down.
      throw response.status >= 500 ? broken() : new ApiProblem("signed-out");
    }

    let text: string;
    try {
      text = await response.text();
    } catch {
      throw broken();
    }
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      throw new ApiProblem("unexpected");
    }
    if (!response.ok) {
      throw new ApiProblem(codeOf(answer) ?? (response.status === 401 ? "signed-out" : "unexpected"));
    }
    return answer as T;
  }

  const project = (id: string): string => `/projects/${encodeURIComponent(id)}`;

  return {
    me: () => call("GET", "/me"),
    setName: (name) => call("PUT", "/me", { name }),
    projects: () => call("GET", "/projects"),
    create: (body) => call("POST", "/projects", body, LONG_MS),
    rename: (id, name) => call("PATCH", project(id), { name }),
    remove: (id) => call("DELETE", project(id)),
    restore: (id) => call("POST", `${project(id)}/restore`),
    state: (id, seq) =>
      call("GET", `${project(id)}/state${seq === undefined ? "" : `?seq=${seq}`}`, undefined, LONG_MS),
    versions: (id) => call("GET", `${project(id)}/versions`),
    copy: (id, body) => call("POST", `${project(id)}/copy`, body, LONG_MS),
  };
}
