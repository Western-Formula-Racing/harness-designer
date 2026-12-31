/** What the answers of the server, and of what stands in front of it, are taken for. */
import { expect, it, vi } from "vitest";
import { createApi } from "@/hosted/api";
import type { HostedApi } from "@/hosted/api";

const answer = (body: string, init: ResponseInit = {}, type = "application/json"): Response =>
  new Response(body, { ...init, headers: { "content-type": type } });

const withAnswer = (response: () => Response | Promise<Response>) => {
  const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(response()),
  );
  return { send, api: createApi(send as unknown as typeof fetch) };
};
const codeFrom = async (
  response: () => Response | Promise<Response>,
  ask: (api: HostedApi) => Promise<unknown> = (api) => api.projects(),
): Promise<unknown> =>
  ask(withAnswer(response).api).then(
    () => "fine",
    (error: { code?: unknown }) => error.code,
  );
const broken = (): never => {
  throw new TypeError("Failed to fetch");
};

it("takes a redirect and a page in place of data for a sign-in that ran out", async () => {
  const redirect = { type: "opaqueredirect", status: 0, headers: new Headers() } as Response;
  expect(await codeFrom(() => redirect)).toBe("signed-out");
  expect(await codeFrom(() => answer("<html>", {}, "text/html"))).toBe("signed-out");
  expect(await codeFrom(() => answer("<html>", { status: 403 }, "text/html"))).toBe("signed-out");
  expect(await codeFrom(() => answer('{"error":{"code":"signed-out"}}', { status: 401 }))).toBe("signed-out");
});

it("does not send anyone to sign in because the server is down", async () => {
  expect(await codeFrom(() => answer("<html>", { status: 502 }, "text/html"))).toBe("offline");
  expect(await codeFrom(broken)).toBe("offline");
});

it("says that something new may have been made when the answer was lost, and only then", async () => {
  expect(await codeFrom(broken, (api) => api.create({ name: "A", state: [] }))).toBe("unsure");
  expect(await codeFrom(broken, (api) => api.copy("a", { name: "B" }))).toBe("unsure");
  expect(await codeFrom(broken, (api) => api.rename("a", "B"))).toBe("offline");
});

it("passes on the codes it knows and nothing else", async () => {
  expect(await codeFrom(() => answer('{"error":{"code":"name-taken"}}', { status: 409 }))).toBe("name-taken");
  expect(await codeFrom(() => answer('{"error":{"code":"toString"}}', { status: 400 }))).toBe("unexpected");
  expect(await codeFrom(() => answer("null", { status: 500 }))).toBe("unexpected");
  expect(await codeFrom(() => answer("{", {}))).toBe("unexpected");
});

it("sends the header with everything but a GET, follows no redirect, and keeps an id inside its path", async () => {
  const { api, send } = withAnswer(() => answer("{}"));
  await api.projects();
  await api.remove("../me?x");
  await api.state("a", 7);
  const [list, remove, state] = send.mock.calls;
  expect(list![1].headers).not.toHaveProperty("x-harness");
  expect(remove![1]).toMatchObject({ method: "DELETE", redirect: "manual", headers: { "x-harness": "1" } });
  expect(remove![0]).toBe("/api/v1/projects/..%2Fme%3Fx");
  expect(state![0]).toBe("/api/v1/projects/a/state?seq=7");
});
