import { isClientMeetingId, type PublicMeeting } from "@saas/contracts/meetings";
import {
  createWorld,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B_PUBLIC,
  OUTSIDER,
  OWNER,
  uuidOf,
  VIEWER,
  type World,
} from "./harness.js";

// KG-10: a meeting made offline arrives as two outbox ops — the page's create
// (KN-1, a client id) and then the meeting's, with a client `mtg_` id and the
// page to attach. These are the meeting create's rules for those ids.

// created_by holds the public subject id, as kp_pages.created_by does.
const OWNER_ID = OWNER.subjectId;

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

function v4Hex(): string {
  return crypto.randomUUID().replace(/-/g, "");
}

function clientMeetingId(): string {
  return `mtg_${v4Hex()}`;
}

/** The outbox's `page.create`, as pages-worker would make it (KN-1). */
async function makePage(title = "Meeting 2026-12-16", org = ORG_A_PUBLIC): Promise<string> {
  const id = `pg_${v4Hex()}`;
  const res = await world.pages.fetch(`https://pages.internal/v1/organizations/${org}/pages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-actor-subject-id": OWNER_ID, "x-request-id": "req_test" },
    body: JSON.stringify({ id, title, parentId: null }),
  });
  expect(res.status).toBe(201);
  world.pages.calls.length = 0;
  return id;
}

describe("POST /meetings with a client id and a page (KG-10)", () => {
  it("attaches the meeting to the existing page, under the client's id, and makes no page", async () => {
    const pageId = await makePage("Offline sync");
    const id = clientMeetingId();
    const res = await world.call("POST", "/meetings", { body: { id, pageId } });
    expect(res.status).toBe(201);
    const meeting = res.body.data.meeting as PublicMeeting;
    expect(meeting).toMatchObject({ id, pageId, title: "Offline sync", state: "idle", createdBy: OWNER_ID });
    // Asked pages-worker whether the actor can edit the page (KT-2 review); created nothing.
    expect(world.pages.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /v1/organizations/${ORG_A_PUBLIC}/pages/${pageId}/access`,
    ]);
    expect(world.policy.actions).toEqual(["meeting.write", "page.update"]);
    expect(world.database.count("kg_meetings")).toBe(1);
    expect(world.database.count("kp_pages")).toBe(1);
  });

  it("answers the same create again with 200 and the meeting as it is, writing nothing", async () => {
    const pageId = await makePage();
    const id = clientMeetingId();
    expect((await world.call("POST", "/meetings", { body: { id, pageId } })).status).toBe(201);
    // Audio arrived meanwhile: the replay shows the meeting as it is now.
    world.database.db.prepare(`UPDATE kg_meetings SET state = 'recording'`).run();
    const again = await world.call("POST", "/meetings", { body: { id, pageId } });
    expect(again.status).toBe(200);
    expect(again.body.data.meeting).toMatchObject({ id, pageId, state: "recording" });
    expect(world.database.count("kg_meetings")).toBe(1);
  });

  it("answers 409 for the id with another page, the id without a page, or a page that holds another meeting", async () => {
    const pageId = await makePage();
    const other = await makePage("Other");
    const id = clientMeetingId();
    expect((await world.call("POST", "/meetings", { body: { id, pageId } })).status).toBe(201);

    const otherPage = await world.call("POST", "/meetings", { body: { id, pageId: other } });
    expect(otherPage.status).toBe(409);
    expect(otherPage.body.error?.code).toBe("conflict");

    world.pages.calls.length = 0;
    const noPage = await world.call("POST", "/meetings", { body: { id } });
    expect(noPage.status).toBe(409);
    // Refused before a page was made.
    expect(world.pages.calls.filter((c) => c.method === "POST")).toHaveLength(0);

    const samePage = await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId } });
    expect(samePage.status).toBe(409);
    expect(world.database.count("kg_meetings")).toBe(1);
  });

  it("answers 409, and nothing more, for an id taken in another workspace", async () => {
    const pageB = await makePage("B's", ORG_B_PUBLIC);
    const id = clientMeetingId();
    // Another workspace already holds a meeting under this id.
    world.database.db
      .prepare(
        `INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, created_at, updated_at)
         VALUES (?, ?, ?, 'idle', ?, ?, ?)`,
      )
      .run(uuidOf(id), uuidOf(ORG_B_PUBLIC), uuidOf(pageB), "usr_other", new Date().toISOString(), new Date().toISOString());
    const pageA = await makePage("A's");
    const res = await world.call("POST", "/meetings", { body: { id, pageId: pageA } });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("conflict");
    expect(res.body.error?.details ?? {}).toEqual({});
    expect(world.database.count("kg_meetings")).toBe(1);
  });

  it("refuses malformed ids with 422 before anything is asked", async () => {
    const pageId = await makePage();
    const notV4 = `mtg_${"a".repeat(32)}`;
    const upper = clientMeetingId().toUpperCase().replace("MTG_", "mtg_");
    const bodies: unknown[] = [
      { id: notV4, pageId },
      { id: upper, pageId },
      { id: `pg_${v4Hex()}`, pageId },
      { id: 7, pageId },
      { id: clientMeetingId(), pageId: "nope" },
      { id: clientMeetingId(), pageId: 5 },
      { pageId },
      { id: clientMeetingId(), pageId, title: "x" },
      { id: clientMeetingId(), pageId, parentId: pageId },
      { id: notV4 },
    ];
    for (const body of bodies) {
      const res = await world.call("POST", "/meetings", { body });
      expect(res.status).toBe(422);
      expect(res.body.error?.code).toBe("validation_failed");
    }
    expect(world.pages.calls).toHaveLength(0);
    expect(world.policy.actions).toEqual([]);
    expect(world.database.count("kg_meetings")).toBe(0);
    expect(isClientMeetingId(notV4)).toBe(false);
  });

  it("answers 404 to a viewer, for a page the actor cannot open, and for a page that does not exist", async () => {
    const pageId = await makePage();
    expect((await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId }, actor: VIEWER })).status).toBe(404);
    expect((await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId }, actor: OUTSIDER })).status).toBe(404);

    world.pages.unreadable.add(pageId);
    expect((await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId } })).status).toBe(404);
    world.pages.unreadable.clear();

    const missing = `pg_${v4Hex()}`;
    expect((await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId: missing } })).status).toBe(404);

    // Another workspace's page, through this one's path.
    const pageB = await makePage("B's", ORG_B_PUBLIC);
    expect((await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId: pageB } })).status).toBe(404);
    expect(world.database.count("kg_meetings")).toBe(0);
  });

  it("answers 409 for a page in the trash, and leaves the page where it is", async () => {
    const pageId = await makePage();
    world.database.db.prepare(`UPDATE kp_pages SET trashed_at = ?, trashed_root = id`).run(new Date().toISOString());
    const res = await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId } });
    expect(res.status).toBe(409);
    expect(world.database.count("kg_meetings")).toBe(0);
    expect(world.pages.calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("is a replay when the same create lands twice at once", async () => {
    const pageId = await makePage();
    const id = clientMeetingId();
    // The other copy of the request inserts between this one's read and its
    // insert: before the batch, not in it, or it would roll back with it.
    let raced = false;
    const binding = world.database.binding as unknown as { batch(statements: unknown[]): Promise<unknown> };
    const batch = binding.batch.bind(binding);
    binding.batch = (statements) => {
      if (!raced) {
        raced = true;
        const now = new Date().toISOString();
        world.database.db
          .prepare(
            `INSERT INTO kg_meetings (id, org_id, page_id, state, created_by, created_at, updated_at)
             VALUES (?, ?, ?, 'idle', ?, ?, ?)`,
          )
          .run(uuidOf(id), ORG_A, uuidOf(pageId), OWNER_ID, now, now);
      }
      return batch(statements);
    };
    const res = await world.call("POST", "/meetings", { body: { id, pageId } });
    binding.batch = batch;
    expect(raced).toBe(true);
    expect(res.status).toBe(200);
    expect(res.body.data.meeting).toMatchObject({ id, pageId });
    expect(world.database.count("kg_meetings")).toBe(1);
    expect(world.database.count("events_event_log")).toBe(0);
  });

  it("answers 503 and never trashes the client's page when the row cannot be written", async () => {
    const pageId = await makePage();
    world.database.intercept = (query) => {
      if (query.includes("INSERT INTO kg_meetings")) throw new Error("D1_ERROR: simulated failure");
    };
    const res = await world.call("POST", "/meetings", { body: { id: clientMeetingId(), pageId } });
    world.database.intercept = null;
    expect(res.status).toBe(503);
    expect(world.pages.calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(world.database.count("kp_pages", "trashed_at IS NULL")).toBe(1);
  });
});

describe("POST /meetings with a client id alone (KG-10)", () => {
  it("makes the page and the meeting under the client's id", async () => {
    const id = clientMeetingId();
    const res = await world.call("POST", "/meetings", { body: { id, title: "Planning" } });
    expect(res.status).toBe(201);
    expect(res.body.data.meeting).toMatchObject({ id, title: "Planning" });
    expect(world.policy.actions).toEqual(["meeting.write"]);
  });
});
