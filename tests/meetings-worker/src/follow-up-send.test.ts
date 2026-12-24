// KX-3: a follow-up sent from the member's own mail, once, and only as they saw
// it. integrations-worker is a fetcher; the draft and its states are real.

import type { FollowUpDraft, GetFollowUpResponse, SendFollowUpResponse } from "@saas/contracts/follow-ups";
import { MAIL_SEND_PATH, type SendMailRequest } from "@saas/contracts/mail";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { createWorld, ORG_A_PUBLIC, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

let world: World;
let sends: Array<{ url: string; headers: Headers; mail: SendMailRequest }>;
let answer: () => Response | Promise<Response>;
const ok = (data: unknown) => Response.json({ data });
const FROM = "ada@gmail.example";

beforeEach(() => {
  world = createWorld();
  sends = [];
  answer = () => ok({ outcome: "sent" });
  (world.env as { INTEGRATIONS_WORKER?: Fetcher }).INTEGRATIONS_WORKER = {
    fetch: async (url: string, init: RequestInit) => {
      sends.push({ url, headers: new Headers(init.headers), mail: JSON.parse(String(init.body)) as SendMailRequest });
      return answer();
    },
  } as unknown as Fetcher;
});
afterEach(() => world.close());

async function draft(to: string[] = ["gina@x.example"]): Promise<FollowUpDraft> {
  const meeting = (await world.call("POST", "/meetings", { body: { title: "Launch" } })).body.data.meeting as PublicMeeting;
  world.pages.blocks.set(meeting.pageId, [{ id: crypto.randomUUID(), type: "bulletListItem", props: {}, content: [{ type: "text", text: "We ship", styles: {} }] }]);
  const made = await world.call("POST", "/follow-ups", { body: { pageId: meeting.pageId, plain: true } });
  expect(made.status).toBe(201);
  return change(made.body.data.draft.id as string, { to, subject: "The launch", body: "Hi,\nWe ship." });
}
async function change(id: string, body: Record<string, unknown>): Promise<FollowUpDraft> {
  const res = await world.call("PATCH", `/follow-ups/${id}`, { body });
  expect(res.status).toBe(200);
  return res.body.data.draft as FollowUpDraft;
}
const send = (d: FollowUpDraft, more: Record<string, unknown> = {}, actor: Actor = OWNER, headers: Record<string, string> = {}) =>
  world.call("POST", `/follow-ups/${d.id}/send`, { actor, headers, body: { provider: "google", from: FROM, updatedAt: d.updatedAt, ...more } });
const settle = (d: FollowUpDraft, sent: unknown, actor: Actor = OWNER) => world.call("POST", `/follow-ups/${d.id}/settle`, { actor, body: { sent } });
const read = async (d: FollowUpDraft, actor: Actor = OWNER) => (await world.call("GET", `/follow-ups?pageId=${d.pageId}`, { actor })).body.data as GetFollowUpResponse;
const setSending = (minutesAgo: number) => world.database.db.prepare("UPDATE kx_drafts SET state = 'sending', sent_via = 'google', sent_from = ?, sending_at = ?").run(FROM, new Date(Date.now() - minutesAgo * 60_000).toISOString());

describe("pressing Send", () => {
  it("sends the draft as it is, as the member, and records it for them alone", async () => {
    const d = await draft();
    const res = await send(d);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ draft: null, sent: { id: d.id, to: ["gina@x.example"], subject: "The launch", from: FROM, provider: "google" } });
    expect(sends).toHaveLength(1);
    expect(sends[0]!.url).toBe(`https://integrations.internal${MAIL_SEND_PATH}`);
    expect(sends[0]!.headers.get("x-internal-caller")).toBe("meetings-worker");
    expect(sends[0]!.headers.get("x-actor-subject-id")).toBe(OWNER.subjectId);
    expect(sends[0]!.mail).toEqual({ orgId: ORG_A_PUBLIC, provider: "google", from: FROM, to: ["gina@x.example"], subject: "The launch", body: "Hi,\nWe ship." });
    expect(await read(d)).toMatchObject({ draft: null, sent: [{ id: d.id, from: FROM }] });
    expect(await read(d, VIEWER)).toMatchObject({ draft: null, sent: [] });
  });

  it("twice sends once, at the same time or after", async () => {
    const d = await draft();
    const both = await Promise.all([send(d), send(d)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const third = await send(d);
    expect([third.status, third.body.error?.code]).toEqual([409, "follow_up_not_as_shown"]);
    expect(sends).toHaveLength(1);
    // Nor can what went out be changed or deleted.
    expect((await world.call("PATCH", `/follow-ups/${d.id}`, { body: { subject: "Other" } })).status).toBe(409);
    expect((await world.call("DELETE", `/follow-ups/${d.id}`)).status).toBe(404);
  });

  it("does nothing when the draft is not what they had before them", async () => {
    const old = await draft();
    world.database.db.prepare("UPDATE kx_drafts SET updated_at = '2026-12-23T00:00:00.000Z'").run();
    const res = await send(old);
    expect([res.status, res.body.error?.details]).toEqual([409, { state: "draft" }]);
    expect(sends).toEqual([]);
  });

  it("is a person's, for their own draft, of a page they can open", async () => {
    const d = await draft();
    expect((await send(d, {}, VIEWER)).status).toBe(404);
    expect((await send(d, {}, { subjectId: OWNER.subjectId, subjectType: "service_principal" })).status).toBe(404);
    world.pages.unreadable.add(d.pageId);
    expect((await send(d)).status).toBe(404);
    expect(sends).toEqual([]);
  });

  it("is never an agent's or a key's, nor is saying what became of it", async () => {
    const d = await draft();
    const agent = { "x-agent-connection-id": `agc_${"0".repeat(32)}`, "x-internal-caller": "mcp-worker" };
    const key: Actor = { subjectId: OWNER.subjectId, subjectType: "service_principal" };
    const settling = (actor: Actor, headers: Record<string, string>) => world.call("POST", `/follow-ups/${d.id}/settle`, { actor, headers, body: { sent: false } });
    setSending(60);
    for (const [actor, headers] of [[OWNER, agent], [OWNER, { "x-agent-connection-id": "anything" }], [key, {}]] as Array<[Actor, Record<string, string>]>) {
      expect((await send(d, {}, actor, headers)).status).toBe(404);
      expect((await settling(actor, headers)).status).toBe(404);
    }
    expect(sends).toEqual([]);
    // It was there to settle: for the member it is.
    expect((await settling(OWNER, {})).status).toBe(200);
  });

  it("needs someone to send to, something to say, and to know from where", async () => {
    const d = await draft([]);
    expect((await send(d)).status).toBe(422);
    expect((await send(await change(d.id, { to: ["å@x.example"] }))).status).toBe(422);
    const empty = await change(d.id, { to: ["a@x.example"], body: "  " });
    expect((await send(empty)).status).toBe(422);
    for (const bad of [{ provider: "yahoo" }, { from: "nobody" }, { updatedAt: "soon" }]) expect((await send(await change(d.id, { body: "x" }), bad)).status).toBe(422);
    expect(sends).toEqual([]);
  });
});

describe("what came of it", () => {
  it("certainly not sent: it is a draft again, with the reason, and can be sent", async () => {
    const d = await draft();
    answer = () => ok({ outcome: "not_sent", reason: "reconnect" });
    const res = await send(d);
    expect([res.status, res.body.error?.code, res.body.error?.details]).toEqual([409, "follow_up_not_sent", { reason: "reconnect" }]);
    expect((await read(d)).draft).toMatchObject({ id: d.id, state: "draft", updatedAt: d.updatedAt });
    answer = () => ok({ outcome: "sent" });
    expect((await send(d)).status).toBe(200);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["it says so", () => ok({ outcome: "unknown" })],
    ["no answer", () => Promise.reject(new Error("lost"))],
    ["an error", () => new Response("", { status: 500 })],
    ["an answer of another kind", () => ok({ outcome: "not_sent", reason: "because" })],
  ])("not known (%s): it can't be sent, changed or written over until the member says", async (_name, given) => {
    const d = await draft();
    answer = given;
    const res = await send(d);
    expect([res.status, res.body.data.sent, res.body.data.draft.state]).toEqual([200, null, "unknown"]);
    expect((await send(d)).status).toBe(409);
    expect((await world.call("PATCH", `/follow-ups/${d.id}`, { body: { subject: "Other" } })).status).toBe(409);
    expect((await world.call("POST", "/follow-ups", { body: { pageId: d.pageId, plain: true } })).status).toBe(409);
    expect(sends).toHaveLength(1);
    expect((await settle(d, "yes")).status).toBe(422);
    expect((await settle(d, true, VIEWER)).status).toBe(404);
    world.pages.unreadable.add(d.pageId);
    expect((await settle(d, false)).status).toBe(404);
    world.pages.unreadable.delete(d.pageId);
    const told = (await settle(d, true)).body.data as SendFollowUpResponse;
    expect(told).toMatchObject({ draft: null, sent: { id: d.id } });
    expect((await settle(d, false)).status).toBe(409);
  });

  it("not known, and not in their Sent: a draft again", async () => {
    const d = await draft();
    answer = () => ok({ outcome: "unknown" });
    await send(d);
    expect((await settle(d, false)).body.data).toMatchObject({ sent: null, draft: { id: d.id, state: "draft" } });
    answer = () => ok({ outcome: "sent" });
    expect((await send((await read(d)).draft!)).status).toBe(200);
  });

  it("cut off midway: being sent for a while, and then not known", async () => {
    const d = await draft();
    setSending(1);
    expect((await read(d)).draft).toMatchObject({ state: "sending" });
    expect((await settle(d, false)).status).toBe(409);
    setSending(4);
    expect((await read(d)).draft).toMatchObject({ state: "unknown" });
    expect((await settle(d, false)).status).toBe(200);
  });

  it("nothing of a message, nor to whom, is in the log or an event", async () => {
    const lines: string[] = [];
    const real = { warn: console.warn, info: console.info, error: console.error };
    for (const level of ["warn", "info", "error"] as const) Reflect.set(console, level, (line: string) => lines.push(line));
    const d = await draft();
    answer = () => Promise.reject(new Error("gina@x.example"));
    await send(d);
    Object.assign(console, real);
    expect(JSON.stringify([lines, world.database.db.prepare("SELECT * FROM events_event_log").all()])).not.toMatch(/gina|We ship\./);
  });

  it("where it is not set up, nothing is sent and the draft stays", async () => {
    const d = await draft();
    delete (world.env as { INTEGRATIONS_WORKER?: Fetcher }).INTEGRATIONS_WORKER;
    expect((await send(d)).body.error?.details).toEqual({ reason: "not_connected" });
    expect((await read(d)).draft).toMatchObject({ state: "draft" });
  });
});

it("a sent one is kept 30 days from then, and a new draft can be written meanwhile", async () => {
  const d = await draft();
  await send(d);
  const [row] = world.database.db.prepare("SELECT sent_at, expires_at FROM kx_drafts WHERE id = ?").all(uuidOf(d.id)) as Array<{ sent_at: string; expires_at: string }>;
  expect(Date.parse(row!.expires_at) - Date.parse(row!.sent_at)).toBe(30 * 86_400_000);
  expect((await world.call("POST", "/follow-ups", { body: { pageId: d.pageId, plain: true } })).status).toBe(201);
  expect(await read(d)).toMatchObject({ draft: { state: "draft" }, sent: [{ id: d.id }] });
});
