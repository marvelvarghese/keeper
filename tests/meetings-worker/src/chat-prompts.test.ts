// KH-5: prompts members save for the chat: whose they are, who changes them.
import type { ListChatPromptsResponse, PublicChatPrompt } from "@saas/contracts/chat";
import { CHAT_PROMPTS_MAX } from "@saas/contracts/chat";
import { sweep } from "@meetings-worker/sweeper";
import { BUILDER, createWorld, ORG_A, ORG_B_PUBLIC, OUTSIDER, OWNER, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
beforeEach(() => (world = createWorld()));
afterEach(() => world.close());

const list = async (actor: Actor) => (await world.call("GET", "/chat-prompts", { actor })).body.data as ListChatPromptsResponse;
const saved = async (actor: Actor) => (await list(actor)).prompts.filter((p) => p.kind !== "builtin");
async function make(actor: Actor, body: Record<string, unknown>): Promise<PublicChatPrompt> {
  const res = await world.call("POST", "/chat-prompts", { actor, body });
  expect(res.status).toBe(201);
  return res.body.data.prompt as PublicChatPrompt;
}

it("everyone has the six built-in ones, which nobody changes", async () => {
  const { prompts, canShare } = await list(VIEWER);
  expect(prompts.map((p) => [p.name, p.scope])).toEqual([["Summarize", "page"], ["Decisions", "page"], ["My tasks", "all"], ["Follow-up email", "page"], ["Weekly review", "all"], ["Prepare for a meeting", "page"]]);
  expect(canShare).toBe(false);
  expect((await list(OWNER)).canShare).toBe(true);
  for (const method of ["PATCH", "DELETE"]) expect((await world.call(method, "/chat-prompts/builtin:summarize", { actor: OWNER, body: { name: "x" } })).status).toBe(404);
});

it("a member's own is theirs alone, and they change and delete it", async () => {
  const mine = await make(VIEWER, { name: "  Stand\nup ", text: " What did I do yesterday? " });
  expect(mine).toMatchObject({ id: expect.stringMatching(/^prm_[0-9a-f]{32}$/), name: "Stand up", text: "What did I do yesterday?", scope: "all", kind: "own" });
  expect(await saved(OWNER)).toEqual([]);
  for (const method of ["PATCH", "DELETE"]) expect((await world.call(method, `/chat-prompts/${mine.id}`, { actor: OWNER, body: { name: "x" } })).status).toBe(404);
  expect((await world.call("PATCH", `/chat-prompts/${mine.id}`, { actor: VIEWER, body: { scope: "page" } })).body.data.prompt).toEqual({ ...mine, scope: "page" });
  expect((await world.call("DELETE", `/chat-prompts/${mine.id}`, { actor: VIEWER })).status).toBe(200);
  expect((await world.call("DELETE", `/chat-prompts/${mine.id}`, { actor: VIEWER })).status).toBe(404);
  expect(await saved(VIEWER)).toEqual([]);
});

it("an admin shares one with the workspace; others run it and do not change it", async () => {
  expect((await world.call("POST", "/chat-prompts", { actor: BUILDER, body: { name: "x", text: "x", shared: true } })).status).toBe(403);
  const own = await make(BUILDER, { name: "Mine", text: "x" });
  const shared = await make(OWNER, { name: "Ours", text: "How are we doing?", scope: "page", shared: true });
  expect((await saved(BUILDER)).map((p) => [p.id, p.kind])).toEqual([[own.id, "own"], [shared.id, "workspace"]]);
  for (const method of ["PATCH", "DELETE"]) expect((await world.call(method, `/chat-prompts/${shared.id}`, { actor: BUILDER, body: { name: "x" } })).status).toBe(403);
  expect((await world.call("PATCH", `/chat-prompts/${shared.id}`, { actor: OWNER, body: { name: "Ours now" } })).status).toBe(200);
  expect((await saved(VIEWER))[0]).toMatchObject({ name: "Ours now", text: "How are we doing?" });
});

it("another workspace, a stranger and a key get nothing", async () => {
  await make(OWNER, { name: "Ours", text: "x", shared: true });
  expect((await world.call("GET", "/chat-prompts", { actor: OUTSIDER })).status).toBe(404);
  expect((await world.call("GET", "/chat-prompts", { actor: OWNER, org: ORG_B_PUBLIC })).status).toBe(404);
  expect((await world.call("GET", "/chat-prompts", { actor: { subjectId: OWNER.subjectId, subjectType: "service_principal" } })).status).toBe(404);
});

it("says what is wrong, and stops at the limit", async () => {
  for (const body of [{}, { name: "x" }, { name: " ", text: "x" }, { name: "x".repeat(81), text: "x" }, { name: "x", text: "x".repeat(8_001) }, { name: "x", text: "x", scope: "teamspace" }, { name: "x", text: "x", shared: "yes" }]) {
    expect((await world.call("POST", "/chat-prompts", { actor: BUILDER, body })).status).toBe(422);
  }
  for (let i = 0; i < CHAT_PROMPTS_MAX; i++) await make(BUILDER, { name: `p${i}`, text: "x" });
  const over = await world.call("POST", "/chat-prompts", { actor: BUILDER, body: { name: "one more", text: "x" } });
  expect([over.status, over.body.error?.code]).toEqual([422, "prompt_limit_reached"]);
  // Another member's, and the workspace's, are counted by themselves.
  await make(OWNER, { name: "x", text: "x" });
  await make(OWNER, { name: "x", text: "x", shared: true });
  expect((await world.call("PUT", "/chat-prompts", { actor: OWNER, body: {} })).status).toBe(405);
});

it("a member's own go when they are removed from the workspace, and the ones they shared stay", async () => {
  await make(OWNER, { name: "Mine", text: "x" });
  await make(OWNER, { name: "Ours", text: "x", shared: true });
  await make(BUILDER, { name: "Ben's", text: "x" });
  const insert = world.database.db.prepare(`INSERT INTO membership_organization_members (id, org_id, subject_id, status) VALUES (?, ?, ?, ?)`);
  insert.run(crypto.randomUUID(), ORG_A, OWNER.subjectId, "removed");
  insert.run(crypto.randomUUID(), ORG_A, BUILDER.subjectId, "active");
  await sweep({ ...world.env, AUDIO_STORE: undefined, NOTES_MODEL: undefined } as never);
  expect(world.database.db.prepare(`SELECT name FROM kh_prompts ORDER BY name`).all().map((r) => (r as { name: string }).name)).toEqual(["Ben's", "Ours"]);
});
