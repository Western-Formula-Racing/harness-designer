import assert from "node:assert/strict";
import { after, before } from "node:test";
import {
  PROTOCOL,
  type Me,
  type ProjectList,
  type ProjectState,
  type ProjectSummary,
  type Version,
} from "../../src/collab/types.ts";
import type { Member } from "../project.ts";
import type { RunningServer } from "../server.ts";
import {
  Visitor,
  Window,
  dropFolder,
  makeFolder,
  sorted,
  startOpen,
  test,
  testPort,
  until,
} from "./tools.ts";

const PORT = testPort(0);
let folder: string;
let server: RunningServer;
let ann: Visitor;
let ben: Visitor;

before(async () => {
  folder = await makeFolder();
  server = await startOpen(folder, PORT);
  ann = await new Visitor(PORT).introduce("Ann");
  ben = await new Visitor(PORT).introduce("Ben");
});

after(async () => {
  await server.stop();
  await dropFolder(folder);
});

test("somebody new gets an id, is asked for a name, and stays the same person", async () => {
  const eve = new Visitor(PORT);
  const first = (await eve.ask<Me>("GET", "/api/v1/me")).body;
  assert.equal(first.needsName, true);
  const named = (await eve.ask<Me>("PUT", "/api/v1/me", { name: "  Eve \u202e  B\u0000 " })).body;
  assert.deepEqual(named, { person: { id: first.person.id, name: "Eve B" }, needsName: false });
  assert.deepEqual((await eve.ask<Me>("GET", "/api/v1/me")).body, named);
});

test("an edit goes to everybody, the one who made it too, and the next one has to be made on it", async () => {
  const project = await ann.create("Two people", [
    ["meta/title", "old"],
    ["node/n1/x", 4],
  ]);
  assert.equal(project.seq, 0);
  const a = ann.open(project.id);
  const b = ben.open(project.id);
  const joined = await a.join();
  assert.deepEqual(joined.state, [
    ["meta/title", "old"],
    ["node/n1/x", 4],
  ]);
  assert.equal(joined.you.name, "Ann");
  assert.deepEqual(joined.project, { id: project.id, name: "Two people" });
  await b.join();

  const id = a.edit([{ key: "meta/title", value: "new" }, { key: "node/n1/x" }], { label: "rename" });
  const mine = await a.answer(id);
  assert.equal(mine.type, "edit");
  await until("the edit at Ben's", () => b.seq === 1);
  assert.deepEqual(a.edits, b.edits);
  const { at, ...rest } = b.edits[0]!;
  assert.ok(Math.abs(Date.now() - at) < 5_000);
  assert.deepEqual(rest, {
    seq: 1,
    id,
    by: joined.you,
    label: "rename",
    changes: [{ key: "meta/title", value: "new" }, { key: "node/n1/x" }],
  });
  assert.deepEqual([...b.state], [["meta/title", "new"]]);

  const late = b.edit([{ key: "k", value: 1 }], { base: 0 });
  assert.deepEqual(await b.answer(late), { type: "behind", id: late, seq: 1 });
  assert.equal(b.seq, 1);
  await a.hangUp();
  await b.hangUp();
});

test("when two edits arrive at once one goes in, and the other hears about it before it is refused", async () => {
  const project = await ann.create("At once");
  const a = ann.open(project.id);
  const b = ben.open(project.id);
  await a.join();
  await b.join();
  const one = a.edit([{ key: "k", value: "a" }]);
  const two = b.edit([{ key: "k", value: "b" }]);
  const answers = [await a.answer(one), await b.answer(two)];
  assert.deepEqual(answers.map(({ type }) => type).sort(), ["behind", "edit"]);
  const loser = answers[0]!.type === "behind" ? a : b;
  const types = loser.heard.map(({ type }) => type).filter((type) => type === "edit" || type === "behind");
  assert.deepEqual(types, ["edit", "behind"]);
  await until("both", () => a.seq === 1 && b.seq === 1);
  assert.deepEqual(a.state, b.state);
  await a.hangUp();
  await b.hangUp();
});

test("coming back gives the edits that were missed, and says what became of the last one", async () => {
  const project = await ann.create("Away");
  const a = ann.open(project.id);
  const b = ben.open(project.id);
  await a.join();
  await b.join();
  await b.hangUp();
  for (let i = 0; i < 5; i++) await a.answer(a.edit([{ key: `k${i}`, value: i }]));
  const back = await b.rejoin("never-sent");
  assert.equal(back.state, undefined);
  assert.deepEqual(
    back.edits?.map(({ seq }) => seq),
    [1, 2, 3, 4, 5],
  );
  assert.equal(back.pending, "not-applied");
  assert.deepEqual(b.state, a.state);

  const last = a.edits.at(-1)!.id;
  await a.hangUp();
  const again = await a.rejoin(last);
  assert.equal(again.pending, "applied");
  assert.deepEqual(again.edits, []);
  assert.equal((await b.join()).pending, undefined);

  // another list: what it holds is worth nothing
  a.epoch = "something else";
  const over = await a.rejoin();
  assert.equal(over.edits, undefined);
  assert.equal(over.state?.length, 6);
  await a.hangUp();
  await b.hangUp();
});

test("a window that comes back takes the place of its old line, and nobody else can take it", async () => {
  const project = await ann.create("Ghosts");
  const a = ann.open(project.id);
  await a.join();
  const old = a.ws;
  let oldClosed = false;
  old.on("close", () => (oldClosed = true));
  const again = await a.rejoin();
  assert.equal(again.people.length, 1);
  await until("the end of the old line", () => oldClosed);

  const thief = new Window(ben, project.id, a.session);
  await assert.rejects(thief.join());
  assert.deepEqual(thief.of("closing"), [{ type: "closing", why: "refused" }]);
  assert.equal(a.closed, null);
  // nor while its owner is away
  await a.hangUp();
  thief.heard = [];
  await assert.rejects(thief.join());
  assert.deepEqual(thief.of("closing"), [{ type: "closing", why: "refused" }]);
  await a.rejoin();
  await a.hangUp();
});

test("not even a thousand other windows make a window that is open anybody else's", async () => {
  const project = server.store.projects.get((await ann.create("Crowd")).id)!;
  const come = async (person: string, session: string): Promise<{ why: string | null; member: Member }> => {
    const seen = { why: null as string | null };
    const member: Member = {
      session,
      person: { id: person, name: person },
      color: 0,
      where: "null",
      gone: false,
      closed: false,
      send: () => undefined,
      goodbye: (why) => (seen.why = why),
      replaced: () => (seen.why = "replaced"),
    };
    await project.join(member, { type: "join", protocol: PROTOCOL, session });
    return Object.assign(seen, { member });
  };
  const first = await come("ann", "window of Ann");
  for (let i = 0; i < 1_001; i++) project.leave((await come("eve", `window ${i}`)).member);
  assert.equal((await come("eve", "window of Ann")).why, "refused");
  assert.equal(first.why, null);
  project.leave(first.member);
});

test("everybody sees who is there, where, and under which color and name", async () => {
  const project = await ann.create("Who is here");
  const a = ann.open(project.id);
  const b = ben.open(project.id);
  await a.join();
  const joined = await b.join();
  assert.deepEqual(joined.people.map(({ person }) => person.name).sort(), ["Ann", "Ben"]);
  assert.equal(new Set(joined.people.map(({ color }) => color)).size, 2);
  b.say({ type: "where", where: { cell: [1, 2] } });
  const seen = (): unknown =>
    a
      .of("people")
      .at(-1)
      ?.people.find(({ session }) => session === b.session)?.where;
  await until("where Ben is", () => JSON.stringify(seen()) === '{"cell":[1,2]}');
  await ben.ask("PUT", "/api/v1/me", { name: "Benny" });
  await until("the new name", () =>
    a
      .of("people")
      .at(-1)!
      .people.some(({ person }) => person.name === "Benny"),
  );
  await ben.ask("PUT", "/api/v1/me", { name: "Ben" });
  const list = (await ann.ask<ProjectList>("GET", "/api/v1/projects")).body;
  assert.deepEqual(
    list.projects
      .find(({ id }) => id === project.id)
      ?.open.map(({ name }) => name)
      .sort(),
    ["Ann", "Ben"],
  );
  await b.hangUp();
  await until("Ben to be gone", () => a.of("people").at(-1)?.people.length === 1);
  await a.hangUp();
});

test("projects: names, renaming, deleting and getting back", async () => {
  const project = await ann.create("Main harness");
  const taken = await ben.ask("POST", "/api/v1/projects", { name: "main  HARNESS", state: [] });
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.body, { error: { code: "name-taken" } });
  const path = `/api/v1/projects/${project.id}`;

  const a = ann.open(project.id);
  await a.join();
  const renamed = await ben.ask<ProjectSummary>("PATCH", path, { name: "Front harness" });
  assert.equal(renamed.body.name, "Front harness");
  await until("the new name", () => a.of("renamed").length === 1);
  assert.equal(a.of("renamed")[0]!.name, "Front harness");
  assert.equal(a.of("renamed")[0]!.by.name, "Ben");

  await a.answer(a.edit([{ key: "k", value: 1 }]));
  const gone = (await ben.ask<ProjectSummary>("DELETE", path)).body;
  assert.equal(gone.deletedBy?.name, "Ben");
  await until("Ann to be told", () => a.closed !== null);
  assert.deepEqual(a.of("closing"), [{ type: "closing", why: "deleted" }]);
  const list = (await ann.ask<ProjectList>("GET", "/api/v1/projects")).body;
  assert.ok(!list.projects.some(({ id }) => id === project.id));
  assert.ok(list.deleted.some(({ id }) => id === project.id));
  assert.equal((await ann.ask("GET", `${path}/state`)).status, 404);

  // the name was given to something else meanwhile
  await ann.create("Front harness");
  const back = (await ann.ask<ProjectSummary>("POST", `${path}/restore`)).body;
  assert.equal(back.name, "Front harness (2)");
  assert.equal(back.deletedAt, undefined);
  assert.equal(back.seq, 1);
  const again = await a.rejoin();
  assert.equal(again.seq, 1);
  await a.hangUp();
});

test("an older state is worked out again, and can go on as a copy", async () => {
  const project = await ann.create("History", [["n", 0]]);
  const a = ann.open(project.id);
  await a.join();
  for (let i = 1; i <= 20; i++)
    await a.answer(a.edit([{ key: "n", value: i }, { key: `k${i}`, value: [i] }, { key: `k${i - 2}` }]));
  const path = `/api/v1/projects/${project.id}`;
  const at = async (seq: string): Promise<ProjectState> =>
    (await ann.ask<ProjectState>("GET", `${path}/state${seq}`)).body;
  assert.deepEqual(await at("?seq=0"), { name: "History", seq: 0, state: [["n", 0]] });
  const seven = await at("?seq=7");
  assert.deepEqual(sorted(seven.state), [
    ["k6", [6]],
    ["k7", [7]],
    ["n", 7],
  ]);
  assert.deepEqual(sorted((await at("")).state), sorted(a.state));
  assert.equal((await ann.ask("GET", `${path}/state?seq=21`)).status, 404);
  assert.equal((await ann.ask("GET", `${path}/state?seq=-1`)).status, 400);

  const versions = (await ann.ask<Version[]>("GET", `${path}/versions`)).body;
  assert.deepEqual(
    versions.map(({ seq, edits, by }) => ({ seq, edits, by: by.map(({ name }) => name) })),
    [
      { seq: 20, edits: 20, by: ["Ann"] },
      { seq: 0, edits: 0, by: ["Ann"] },
    ],
  );

  const copy = await ben.ask<ProjectSummary>("POST", `${path}/copy`, { name: "From seven", seq: 7 });
  assert.equal(copy.status, 201);
  assert.equal(copy.body.seq, 0);
  assert.equal(copy.body.updatedBy?.name, "Ben");
  const c = ben.open(copy.body.id);
  assert.deepEqual(sorted((await c.join()).state!), sorted(seven.state));
  await a.hangUp();
  await c.hangUp();
});

test("a browser of another version, a project that is not there", async () => {
  const project = await ann.create("Closing");
  const other = await ann.open(project.id).connect();
  other.say({ type: "join", protocol: 999, session: "s", something: "new" });
  await until("the end", () => other.closed !== null);
  assert.deepEqual(other.heard, [{ type: "closing", why: "protocol" }]);

  const lost = ann.open("0123456789abcdef");
  await assert.rejects(lost.join());
  assert.deepEqual(lost.heard, [{ type: "closing", why: "no-project" }]);
});
