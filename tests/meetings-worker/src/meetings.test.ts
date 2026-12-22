import type { PublicMeeting } from "@saas/contracts/meetings";
import type { Env } from "@meetings-worker/env";
import { route } from "@meetings-worker/router";
import {
  BUILDER,
  createWorld,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  uuidOf,
  VIEWER,
  type World,
} from "./harness.js";

const MTG_RE = /^mtg_[0-9a-f]{32}$/;
const PG_RE = /^pg_[0-9a-f]{32}$/;
// created_by holds the public subject id, as kp_pages.created_by does.
const OWNER_ID = OWNER.subjectId;

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

async function createMeeting(body: unknown = { title: "Standup" }, actor = OWNER): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body, actor });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}

describe("POST /meetings", () => {
  it("creates the page through pages-worker as the actor, then the row in state idle", async () => {
    const res = await world.call("POST", "/meetings", { body: { title: "Weekly sync" } });
    expect(res.status).toBe(201);
    const meeting = res.body.data.meeting as PublicMeeting;
    expect(meeting.id).toMatch(MTG_RE);
    expect(meeting.pageId).toMatch(PG_RE);
    expect(meeting).toMatchObject({
      title: "Weekly sync",
      state: "idle",
      templateId: null,
      startedAt: null,
      endedAt: null,
      language: null,
      createdBy: OWNER_ID,
    });

    // One call to pages-worker: the create, with the edge's actor headers.
    expect(world.pages.calls).toHaveLength(1);
    const call = world.pages.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.path).toBe(`/v1/organizations/${ORG_A_PUBLIC}/pages`);
    expect(call.headers["x-actor-subject-id"]).toBe(OWNER.subjectId);
    expect(call.headers["x-actor-subject-type"]).toBe("user");
    expect(call.headers["x-actor-email"]).toBe("member@example.com");
    expect(call.headers["x-request-id"]).toBe("req_test");
    expect(call.body).toEqual({ title: "Weekly sync" });

    expect(world.database.count("kg_meetings")).toBe(1);
    const row = world.database.db.prepare("SELECT * FROM kg_meetings").get() as Record<string, string>;
    expect(row.id).toBe(uuidOf(meeting.id));
    expect(row.page_id).toBe(uuidOf(meeting.pageId));
    expect(row.state).toBe("idle");
    expect(world.policy.actions).toEqual(["meeting.write"]);
  });

  it("titles the page Meeting <date> when no title is given, and passes parentId through", async () => {
    const parent = await createMeeting({ title: "Parent" });
    world.pages.calls.length = 0;
    const res = await world.call("POST", "/meetings", { body: { parentId: parent.pageId } });
    expect(res.status).toBe(201);
    const today = new Date().toISOString().slice(0, 10);
    expect(res.body.data.meeting.title).toBe(`Meeting ${today}`);
    expect(world.pages.calls[0]!.body).toEqual({ title: `Meeting ${today}`, parentId: parent.pageId });
  });

  it("accepts an empty body", async () => {
    const res = await world.call("POST", "/meetings");
    expect(res.status).toBe(201);
    expect(res.body.data.meeting.title).toMatch(/^Meeting \d{4}-\d{2}-\d{2}$/);
  });

  it("lets a builder create one", async () => {
    await createMeeting({ title: "From a builder" }, BUILDER);
  });

  it("answers 404 to a viewer and makes no page", async () => {
    const res = await world.call("POST", "/meetings", { body: { title: "Nope" }, actor: VIEWER });
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe("not_found");
    expect(world.pages.calls).toHaveLength(0);
    expect(world.database.count("kg_meetings")).toBe(0);
  });

  it("answers 404 to a member of another organization", async () => {
    const res = await world.call("POST", "/meetings", { body: {}, actor: OUTSIDER });
    expect(res.status).toBe(404);
    expect(world.pages.calls).toHaveLength(0);
  });

  it("refuses a malformed body with 422 before anything is written", async () => {
    for (const body of [{ title: 5 }, { title: "x".repeat(501) }, { parentId: "nope" }, { parentId: 7 }]) {
      const res = await world.call("POST", "/meetings", { body });
      expect(res.status).toBe(422);
      expect(res.body.error?.code).toBe("validation_failed");
    }
    const notJson = await world.call("POST", "/meetings", { rawBody: "{nope" });
    expect(notJson.status).toBe(422);
    const array = await world.call("POST", "/meetings", { rawBody: "[]" });
    expect(array.status).toBe(422);
    expect(world.pages.calls).toHaveLength(0);
  });

  it("passes on pages-worker's refusal unchanged and writes no row", async () => {
    world.pages.refuseCreate = new Response(
      JSON.stringify({ error: { code: "page_in_trash", message: "The parent page is in the trash", details: {}, requestId: "req_test" } }),
      { status: 409, headers: { "content-type": "application/json" } },
    );
    const res = await world.call("POST", "/meetings", { body: { title: "x" } });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("page_in_trash");
    expect(world.database.count("kg_meetings")).toBe(0);
  });

  it("answers 503 when pages-worker fails, and writes no row", async () => {
    world.pages.failCreate = true;
    const res = await world.call("POST", "/meetings", { body: { title: "x" } });
    expect(res.status).toBe(503);
    expect(world.database.count("kg_meetings")).toBe(0);
  });

  it("trashes the page when the row cannot be written", async () => {
    world.database.intercept = (query) => {
      if (query.includes("INSERT INTO kg_meetings")) throw new Error("D1_ERROR: simulated failure");
    };
    const res = await world.call("POST", "/meetings", { body: { title: "Doomed" } });
    world.database.intercept = null;

    expect(res.status).toBe(503);
    expect(world.database.count("kg_meetings")).toBe(0);
    expect(world.pages.calls.map((c) => c.method)).toEqual(["POST", "DELETE"]);
    const del = world.pages.calls[1]!;
    expect(del.path).toMatch(new RegExp(`^/v1/organizations/${ORG_A_PUBLIC}/pages/pg_[0-9a-f]{32}$`));
    expect(del.headers["x-actor-subject-id"]).toBe(OWNER.subjectId);
    // The page the create made is in the trash, not live.
    expect(world.database.count("kp_pages", "trashed_at IS NULL")).toBe(0);
    expect(world.database.count("kp_pages", "trashed_at IS NOT NULL")).toBe(1);
  });

  it("gives a page one meeting only: a second row for it is refused and the page trashed", async () => {
    const first = await createMeeting();
    // Just before the second row is inserted, point the first meeting at the
    // page the second create just made: the unique page_id index refuses it.
    world.database.intercept = (query) => {
      if (query.includes("INSERT INTO kg_meetings")) {
        world.database.db
          .prepare("UPDATE kg_meetings SET page_id = (SELECT p.id FROM kp_pages p WHERE p.id <> kg_meetings.page_id LIMIT 1) WHERE id = ?")
          .run(uuidOf(first.id));
      }
    };
    const res = await world.call("POST", "/meetings", { body: { title: "Second" } });
    world.database.intercept = null;
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("conflict");
    expect(world.database.count("kg_meetings")).toBe(1);
    expect(world.pages.calls.at(-1)!.method).toBe("DELETE");
  });
});

describe("GET /meetings/{id}", () => {
  it("answers the meeting after pages-worker confirms the actor can open its page", async () => {
    const created = await createMeeting();
    world.pages.calls.length = 0;
    const res = await world.call("GET", `/meetings/${created.id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.meeting).toEqual(created);
    expect(world.pages.calls).toHaveLength(1);
    expect(world.pages.calls[0]).toMatchObject({
      method: "GET",
      path: `/v1/organizations/${ORG_A_PUBLIC}/pages/${created.pageId}`,
    });
    expect(world.pages.calls[0]!.headers["x-actor-subject-id"]).toBe(OWNER.subjectId);
  });

  it("lets a viewer read", async () => {
    const created = await createMeeting();
    const res = await world.call("GET", `/meetings/${created.id}`, { actor: VIEWER });
    expect(res.status).toBe(200);
  });

  it("answers 404 when pages-worker says the actor cannot open the page", async () => {
    const created = await createMeeting();
    world.pages.unreadable.add(created.pageId);
    const res = await world.call("GET", `/meetings/${created.id}`, { actor: VIEWER });
    expect(res.status).toBe(404);
    expect(res.body.error).toMatchObject({ code: "not_found", message: "Not found" });
  });

  it("answers 404 to a member of another organization, on either organization's path", async () => {
    const created = await createMeeting();
    const own = await world.call("GET", `/meetings/${created.id}`, { actor: OUTSIDER });
    expect(own.status).toBe(404);
    const theirs = await world.call("GET", `/meetings/${created.id}`, { actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect(theirs.status).toBe(404);
  });

  it("answers 404 for an unknown meeting, a malformed id and an unknown organization", async () => {
    const created = await createMeeting();
    const ids = [
      "mtg_0123456789abcdef0123456789abcdef",
      "mtg_xyz",
      `mtg_${created.id.slice(4).toUpperCase()}`,
      `${created.id}0`,
      created.pageId,
      created.id.replace("mtg_", "pg_"),
      created.id.replace("mtg_", "MTG_"),
    ];
    for (const id of ids) {
      const res = await world.call("GET", `/meetings/${id}`);
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
    }
    const badOrg = await world.call("GET", `/meetings/${created.id}`, { org: "org_nope" });
    expect(badOrg.status).toBe(404);
  });

  it("answers 404 once the page is purged", async () => {
    const created = await createMeeting();
    world.database.db.prepare("DELETE FROM kp_pages WHERE id = ?").run(uuidOf(created.pageId));
    const res = await world.call("GET", `/meetings/${created.id}`);
    expect(res.status).toBe(404);
  });
});

describe("GET /meetings", () => {
  it("lists newest first with a cursor", async () => {
    const a = await createMeeting({ title: "A" });
    await new Promise((r) => setTimeout(r, 5));
    const b = await createMeeting({ title: "B" });
    await new Promise((r) => setTimeout(r, 5));
    const c = await createMeeting({ title: "C" });

    const first = await world.call("GET", "/meetings?limit=2");
    expect(first.status).toBe(200);
    expect(first.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([c.id, b.id]);
    expect(typeof first.body.data.nextCursor).toBe("string");

    const second = await world.call("GET", `/meetings?limit=2&cursor=${encodeURIComponent(first.body.data.nextCursor)}`);
    expect(second.status).toBe(200);
    expect(second.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([a.id]);
    expect(second.body.data.nextCursor).toBeNull();
  });

  it("leaves out meetings whose page is in the trash, and those of other organizations", async () => {
    const kept = await createMeeting({ title: "Kept" });
    const trashed = await createMeeting({ title: "Trashed" });
    world.database.db
      .prepare("UPDATE kp_pages SET trashed_at = ?, trashed_root = id WHERE id = ?")
      .run(new Date().toISOString(), uuidOf(trashed.pageId));

    const res = await world.call("GET", "/meetings");
    expect(res.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([kept.id]);
    expect(res.body.data.meetings[0].title).toBe("Kept");

    const other = await world.call("GET", "/meetings", { actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect(other.status).toBe(200);
    expect(other.body.data.meetings).toEqual([]);
  });

  it("leaves out meetings whose page the caller cannot open (KT-2), and pages on past them", async () => {
    const kept = await createMeeting({ title: "Kept" });
    await new Promise((r) => setTimeout(r, 5));
    const secret = await createMeeting({ title: "Secret" });
    world.pages.unreadable.add(secret.pageId);
    const res = await world.call("GET", "/meetings");
    expect(res.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([kept.id]);
    expect(JSON.stringify(res.body)).not.toContain("Secret");
    const first = await world.call("GET", "/meetings?limit=1");
    expect(first.body.data.meetings).toEqual([]);
    const next = await world.call("GET", `/meetings?limit=1&cursor=${encodeURIComponent(first.body.data.nextCursor)}`);
    expect(next.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([kept.id]);
  });

  it("asks for meeting.read and page.read", async () => {
    await world.call("GET", "/meetings", { actor: VIEWER });
    expect(world.policy.actions).toEqual(["meeting.read", "page.read"]);
  });

  it("answers 404 to a member of another organization", async () => {
    await createMeeting();
    const res = await world.call("GET", "/meetings", { actor: OUTSIDER });
    expect(res.status).toBe(404);
  });

  it("refuses a bad limit or cursor with 422", async () => {
    for (const query of ["limit=0", "limit=101", "limit=x", "cursor=nope"]) {
      const res = await world.call("GET", `/meetings?${query}`);
      expect(res.status).toBe(422);
    }
  });
});

describe("GET /meetings?pageId= (KG-5)", () => {
  it("answers the page's meeting as a list of one, asking pages-worker as the actor", async () => {
    await createMeeting({ title: "Other" });
    const created = await createMeeting({ title: "Mine" });
    world.pages.calls.length = 0;
    world.policy.actions.length = 0;
    const res = await world.call("GET", `/meetings?pageId=${created.pageId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([created.id]);
    expect(res.body.data.nextCursor).toBeNull();
    expect(world.policy.actions).toEqual(["meeting.read", "page.read"]);
    expect(world.pages.calls).toHaveLength(1);
    expect(world.pages.calls[0]!.method).toBe("GET");
    expect(world.pages.calls[0]!.path).toBe(`/v1/organizations/${ORG_A_PUBLIC}/pages/${created.pageId}`);
  });

  it("answers an empty list for a page that holds no meeting, or one the actor cannot open", async () => {
    const created = await createMeeting();
    const plain = `pg_${"ab".repeat(16)}`;
    const none = await world.call("GET", `/meetings?pageId=${plain}`);
    expect(none.status).toBe(200);
    expect(none.body.data).toEqual({ meetings: [], nextCursor: null });

    world.pages.unreadable.add(created.pageId);
    const hidden = await world.call("GET", `/meetings?pageId=${created.pageId}`);
    expect(hidden.status).toBe(200);
    expect(hidden.body.data.meetings).toEqual([]);
  });

  it("includes a meeting whose page is in the trash, as GET /meetings/{id} does", async () => {
    const created = await createMeeting();
    world.database.db
      .prepare("UPDATE kp_pages SET trashed_at = ?, trashed_root = id WHERE id = ?")
      .run(new Date().toISOString(), uuidOf(created.pageId));
    const res = await world.call("GET", `/meetings?pageId=${created.pageId}`);
    expect(res.body.data.meetings.map((m: PublicMeeting) => m.id)).toEqual([created.id]);
  });

  it("never answers about another organization's page", async () => {
    const created = await createMeeting();
    const res = await world.call("GET", `/meetings?pageId=${created.pageId}`, { actor: OUTSIDER, org: ORG_B_PUBLIC });
    expect(res.status).toBe(200);
    expect(res.body.data.meetings).toEqual([]);
    const outsider = await world.call("GET", `/meetings?pageId=${created.pageId}`, { actor: OUTSIDER });
    expect(outsider.status).toBe(404);
  });

  it("refuses something that is not a page id with 422", async () => {
    for (const value of ["nope", "mtg_" + "ab".repeat(16), ""]) {
      const res = await world.call("GET", `/meetings?pageId=${encodeURIComponent(value)}`);
      expect(res.status).toBe(422);
    }
  });
});

describe("the router", () => {
  it("answers 401 without actor headers", async () => {
    const res = await world.call("GET", "/meetings", { actor: null });
    expect(res.status).toBe(401);
  });

  it("answers 404 to a request made through an agent connection", async () => {
    const created = await createMeeting();
    for (const [method, path] of [
      ["GET", "/meetings"],
      ["POST", "/meetings"],
      ["GET", `/meetings/${created.id}`],
    ] as const) {
      const res = await world.call(method, path, {
        headers: { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" },
        ...(method === "POST" ? { body: {} } : {}),
      });
      expect(res.status).toBe(404);
    }
  });

  it("answers 405 to a method it does not serve, and 404 to a path it does not know", async () => {
    expect((await world.call("DELETE", "/meetings")).status).toBe(405);
    // KG-8: PATCH on a meeting sets its template; DELETE is not served.
    expect((await world.call("DELETE", "/meetings/mtg_0123456789abcdef0123456789abcdef")).status).toBe(405);
    expect((await world.call("GET", "/meetings/mtg_0123456789abcdef0123456789abcdef/audio")).status).toBe(404);
    expect((await world.call("GET", "/meetings/")).status).toBe(404);
  });

  it("answers 503 when a binding is missing", async () => {
    const env = { ...world.env, PAGES_WORKER: undefined } as unknown as Env;
    const res = await route(
      new Request(`https://meetings.internal/v1/organizations/${ORG_A_PUBLIC}/meetings`, {
        headers: { "x-actor-subject-id": OWNER.subjectId, "x-actor-subject-type": "user" },
      }),
      env,
    );
    expect(res.status).toBe(503);
  });

  it("reports its bindings on /health", async () => {
    const res = await route(new Request("https://meetings.internal/health"), world.env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { service: string; checks: Record<string, { configured: boolean }> } };
    expect(body.data.service).toBe("meetings-worker");
    expect(Object.values(body.data.checks).every((c) => c.configured)).toBe(true);
  });
});

describe("KG-24: a window, and whether a meeting has notes", () => {
  it("lists only meetings that happened in [from, to), by start or else creation", async () => {
    const early = await createMeeting({ title: "Early" });
    const inside = await createMeeting({ title: "Inside" });
    const recorded = await createMeeting({ title: "Recorded" });
    const set = world.database.db.prepare("UPDATE kg_meetings SET created_at = ?, started_at = ? WHERE id = ?");
    set.run("2026-12-07T10:00:00.000Z", null, uuidOf(early.id));
    set.run("2026-12-15T10:00:00.000Z", null, uuidOf(inside.id));
    // Made a week before, recorded this week: it counts by when it recorded.
    set.run("2026-12-01T10:00:00.000Z", "2026-12-16T09:15:00.000Z", uuidOf(recorded.id));

    const week = await world.call("GET", "/meetings?from=2026-12-14T00:00:00.000Z&to=2026-12-19T00:00:00.000Z");
    expect(week.status).toBe(200);
    expect(week.body.data.meetings.map((m: PublicMeeting) => m.title).sort()).toEqual(["Inside", "Recorded"]);
  });

  it("refuses a half, backwards or too-long window", async () => {
    expect((await world.call("GET", "/meetings?from=2026-12-14T00:00:00Z")).status).toBe(422);
    expect((await world.call("GET", "/meetings?from=nope&to=2026-12-19T00:00:00Z")).status).toBe(422);
    expect((await world.call("GET", "/meetings?from=2026-12-19T00:00:00Z&to=2026-12-14T00:00:00Z")).status).toBe(422);
    expect((await world.call("GET", "/meetings?from=2026-11-01T00:00:00Z&to=2026-12-14T00:00:00Z")).status).toBe(422);
  });

  it("says when notes were last written, from the newest Enhance run that succeeded", async () => {
    const meeting = await createMeeting({ title: "Sync" });
    const run = world.database.db.prepare(
      "INSERT INTO kg_enhance_runs (id, meeting_id, org_id, state, created_by, created_at, updated_at) SELECT ?, id, org_id, ?, ?, ?, ? FROM kg_meetings WHERE id = ?",
    );
    const before = await world.call("GET", `/meetings/${meeting.id}`);
    expect(before.body.data.meeting.notesAt).toBeNull();
    run.run("run-1", "failed", OWNER_ID, "2026-12-16T10:00:00.000Z", "2026-12-16T10:00:01.000Z", uuidOf(meeting.id));
    run.run("run-2", "succeeded", OWNER_ID, "2026-12-16T11:00:00.000Z", "2026-12-16T11:00:09.000Z", uuidOf(meeting.id));
    const listed = await world.call("GET", "/meetings");
    expect(listed.body.data.meetings[0].notesAt).toBe("2026-12-16T11:00:09.000Z");
  });
});
