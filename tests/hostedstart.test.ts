/** The way from the connection to an open project, as the page puts it together. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "@/app/page";
import type { CloseReason, ServerMessage } from "@/collab/types";
import { closePage, openPage, page as fake, settle } from "./hosteddom";

vi.mock("@/main", () => ({}));
vi.mock("@/ui/theme", () => ({ initTheme: vi.fn() }));
vi.mock("@/ui/tooltip", async (original) => ({ ...(await original<object>()), initTooltips: vi.fn() }));

const sockets: FakeSocket[] = [];
class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send(): void {}
  close(): void {}
  hear(message: ServerMessage): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const ANA = { id: "p1", name: "Ana" };
const json = (body: unknown): Response =>
  new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

beforeEach(() => {
  openPage();
  const app = document.createElement("div");
  Object.assign(document, { querySelector: () => app });
  Object.assign(document.body, { prepend: (node: HTMLElement) => document.body.append(node) });
  vi.stubGlobal("navigator", { language: "en" });
  vi.stubGlobal("location", { pathname: "/p/abcdefghij", protocol: "https:", host: "harness.example.org" });
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("fetch", (path: string) =>
    Promise.resolve(json(path.endsWith("/me") ? { person: ANA, needsName: false } : {})),
  );
  Object.assign(window, { dispatchEvent: vi.fn() });
});
afterEach(() => {
  delete page.project;
  closePage();
});

it("hands on why the line went down, so that a server that cannot save is not taken for a lost one", async () => {
  await import("@/hosted/start");
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  expect(sockets[0]!.url).toBe("wss://harness.example.org/ws/v1/projects/abcdefghij");
  const join = (): void => {
    sockets.at(-1)!.onopen?.();
    sockets.at(-1)!.hear({
      type: "joined",
      you: ANA,
      project: { id: "abcdefghij", name: "Car" },
      epoch: "e",
      seq: 0,
      state: [],
      people: [],
    });
  };
  const said = (): string => page.project!.bar.textContent;
  join();
  await settle();
  expect(fake.body.textContent).not.toContain("Loading");
  expect(said()).toContain("Saved");

  const down = (why: CloseReason): void => sockets.at(-1)!.hear({ type: "closing", why });
  down("unavailable");
  expect(said()).toContain("The server cannot save right now");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(sockets).toHaveLength(2);
  join();
  expect(said()).toContain("Saved");
  sockets.at(-1)!.onclose?.();
  expect(said()).toContain("Connection lost");
});
