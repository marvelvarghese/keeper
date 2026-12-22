import { sendDueReminders } from "@pages-worker/reminders";
import { WorkspaceScheduler, alarmFor, type SchedulerState } from "@pages-worker/scheduler";
import { ORG_A, OWNER, VIEWER, createWorld, pageUuid, type World } from "./harness";

// keeper-blocks KB-7: reminders on date mentions. Derived from the document
// on every merge (only the actor's own are written; one gone from the
// document is cancelled), sent by the workspace scheduler when due: an inbox
// item and a page.reminder email, each once.

let world: World;
let sent: Array<{ templateKey: string; to: string; key: string; data: Record<string, unknown> }>;
let failSends: boolean;

const EMAILS: Record<string, string> = { [OWNER.subjectId]: "owner@example.com", [VIEWER.subjectId]: "viewer@example.com" };

beforeEach(() => {
  world = createWorld();
  sent = [];
  failSends = false;
  const env = world.env as unknown as Record<string, unknown>;
  env.APP_ORIGIN = "https://app.example";
  env.NOTIFICATIONS_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      if (failSends) return Response.json({ error: { code: "unavailable" } }, { status: 503 });
      const body = JSON.parse(String(init.body)) as { templateKey: string; recipient: { address: string }; idempotencyKey: string; templateData: Record<string, unknown> };
      sent.push({ templateKey: body.templateKey, to: body.recipient.address, key: body.idempotencyKey, data: body.templateData });
      return Response.json({ data: { notification: { id: "ntf_1" } } }, { status: 202 });
    },
  };
  env.IDENTITY_WORKER = {
    fetch: async (_url: string, init: RequestInit) => {
      const { userIds } = JSON.parse(String(init.body)) as { userIds: string[] };
      return Response.json({ data: { users: userIds.filter((id) => EMAILS[id]).map((id) => ({ id, email: EMAILS[id], displayName: null })) } });
    },
  };
});
afterEach(() => world.close());

const REM = "rem_0123456789abcdef0123456789abcdef";

function mention(reminder: { id?: string; userId: string; dueAt: string } | null, date = "2026-12-24") {
  return {
    type: "dateMention",
    props: {
      date,
      endDate: "",
      includeTime: false,
      reminder: reminder ? JSON.stringify({ id: reminder.id ?? REM, offset: "at", userId: reminder.userId, dueAt: reminder.dueAt }) : "",
    },
  };
}

async function pageWith(content: unknown[], actor = OWNER): Promise<{ page: string; blockId: string }> {
  const page = (await world.call("POST", "/pages", { body: { title: "Trip plan" } })).body.data.page.id as string;
  const res = await world.call("POST", `/pages/${page}/blocks`, { actor, body: { blocks: [{ type: "paragraph", content: [{ type: "text", text: "Book the train ", styles: {} }, ...content] }] } });
  expect(res.status).toBe(201);
  return { page, blockId: res.body.data.blockIds[0] as string };
}

function rows(): Array<{ id: string; status: string; user_id: string; due_at: string; page_id: string }> {
  return world.database.db.prepare(`SELECT id, status, user_id, due_at, page_id FROM kp_reminders ORDER BY id`).all() as never;
}

describe("reminders (KB-7)", () => {
  it("a merge stores the actor's reminder; a page holding a date mention needs schema 9; search text holds the date", async () => {
    const { page } = await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    expect(rows()).toEqual([{ id: REM, status: "scheduled", user_id: OWNER.subjectId, due_at: "2026-12-24T09:00:00.000Z", page_id: pageUuid(page) }]);
    expect((await world.call("GET", `/pages/${page}/doc`)).body.data.schemaVersion).toBe(9);
    const blocks = (await world.call("GET", `/pages/${page}/blocks`)).body.data.blocks as Array<{ text: string }>;
    expect(blocks.some((b) => b.text.includes("2026-12-24"))).toBe(true);
    // Listed for its owner only.
    const mine = await world.call("GET", "/reminders?mine=1");
    expect(mine.body.data.reminders).toEqual([{ id: REM, pageId: page, blockId: expect.any(String), dueAt: "2026-12-24T09:00:00.000Z" }]);
    expect((await world.call("GET", "/reminders?mine=1", { actor: VIEWER })).body.data.reminders).toEqual([]);
    expect((await world.call("GET", "/reminders")).status).toBe(422);
  });

  it("nobody sets a reminder for someone else", async () => {
    await pageWith([mention({ userId: VIEWER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })], OWNER);
    expect(rows()).toEqual([]);
  });

  it("deleting the mention cancels the reminder; re-dating reschedules it", async () => {
    const { page, blockId } = await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    const redated = await world.call("PATCH", `/pages/${page}/blocks/${encodeURIComponent(blockId)}`, {
      body: { block: { type: "paragraph", content: [{ type: "text", text: "Later ", styles: {} }, mention({ userId: OWNER.subjectId, dueAt: "2026-12-26T09:00:00.000Z" }, "2026-12-26")] } },
    });
    expect(redated.status).toBe(200);
    expect(rows()[0]).toMatchObject({ status: "scheduled", due_at: "2026-12-26T09:00:00.000Z" });
    expect((await world.call("DELETE", `/pages/${page}/blocks/${encodeURIComponent(blockId)}`)).status).toBe(200);
    expect(rows()[0]!.status).toBe("cancelled");
  });

  it("when due: an inbox item and a page.reminder email, once each, then sent", async () => {
    const { page } = await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    // Not yet due.
    expect((await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T08:59:00Z"))).sent).toBe(0);
    const summary = await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T09:00:30Z"));
    expect(summary).toMatchObject({ sent: 1, cancelled: 0, retried: 0, next: null });
    expect(rows()[0]!.status).toBe("sent");
    expect(sent).toEqual([
      {
        templateKey: "page.reminder",
        to: "owner@example.com",
        key: expect.stringContaining(REM),
        data: expect.objectContaining({ pageTitle: "Trip plan", snippet: expect.stringContaining("Book the train") }),
      },
    ]);
    const inbox = await world.call("GET", "/inbox?tab=all");
    expect(inbox.status).toBe(200);
    const items = (inbox.body.data.items ?? []) as Array<{ kind: string; pageId: string }>;
    expect(items.filter((i) => i.kind === "reminder").map((i) => i.pageId)).toEqual([page]);
    // A second alarm sends nothing more.
    expect((await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T09:05:00Z"))).sent).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("a failed email is tried again at the next alarm, and failed after five", async () => {
    await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    failSends = true;
    for (let i = 0; i < 5; i++) await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T10:00:00Z"));
    expect(rows()[0]!.status).toBe("failed");
  });

  it("a reminder on a page in the trash is cancelled, not sent", async () => {
    const { page } = await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    expect((await world.call("DELETE", `/pages/${page}`)).status).toBe(200);
    const summary = await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T10:00:00Z"));
    expect(summary.cancelled).toBe(1);
    expect(sent).toEqual([]);
  });

  it("the scheduler sets its alarm for the earliest reminder and sends at it, keeping nothing but the workspace", async () => {
    // Already due by the real clock, so the alarm is as soon as it may be.
    await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2020-01-01T09:00:00.000Z" })]);
    const store = new Map<string, unknown>();
    let alarm: number | null = null;
    const state: SchedulerState = {
      storage: {
        get: async <T,>(k: string) => store.get(k) as T | undefined,
        put: async <T,>(k: string, v: T) => void store.set(k, v),
        setAlarm: async (when: number | Date) => void (alarm = Number(when)),
        deleteAlarm: async () => void (alarm = null),
      },
    };
    const scheduler = new WorkspaceScheduler(state, world.env);
    const res = await scheduler.fetch(new Request("https://scheduler.internal/schedule", { method: "POST", body: JSON.stringify({ orgId: ORG_A }) }));
    expect(res.status).toBe(204);
    expect([...store.keys()]).toEqual(["org"]);
    expect(alarm).toBeGreaterThan(Date.now());
    expect(alarm).toBeLessThanOrEqual(Date.now() + 1000);
    await scheduler.alarm();
    // Sent; no alarm is left.
    expect(rows()[0]!.status).toBe("sent");
    expect(alarm).toBeNull();
    expect(alarmFor(null, 0)).toBeNull();
    expect(alarmFor("2030-01-01T00:00:00Z", 0)).toBe(Date.parse("2030-01-01T00:00:00Z"));
  });

  it("one whose page access cannot be decided is tried again, not cancelled (KT-2 review)", async () => {
    await pageWith([mention({ userId: OWNER.subjectId, dueAt: "2026-12-24T09:00:00.000Z" })]);
    world.database.db.exec(`ALTER TABLE kp_teamspaces RENAME TO kp_teamspaces_gone`);
    const during = await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T09:00:30Z"));
    expect([during.sent, during.cancelled, during.retried]).toEqual([0, 0, 1]);
    expect(rows()[0]?.status).toBe("scheduled");
    world.database.db.exec(`ALTER TABLE kp_teamspaces_gone RENAME TO kp_teamspaces`);
    expect((await sendDueReminders(world.env, ORG_A, new Date("2026-12-24T10:00:00Z"))).sent).toBe(1);
  });
});
