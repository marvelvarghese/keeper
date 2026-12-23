// KG-4: writes that come through an allow-listed internal worker
// (meetings-worker, for Enhance) are attributed on the page's versions, and
// an append may replace blocks a previous write made.
//
// The version keeps the member as its actor and names the worker in `via`;
// the state before the write is kept as its own version, so the member can
// restore it. Attribution is never authority: the member's access is checked
// as for any request. Only a request to the internal host with an
// allow-listed `x-internal-caller` is attributed; api-edge never forwards that
// header (tests/api-edge proves it), and anything else is an ordinary write.

import { createSqlExecutor } from "@saas/db/d1";
import { createPagesRepository } from "@saas/db/pages";
import { route } from "@pages-worker/router";
import {
  createWorld,
  ORG_A,
  ORG_A_PUBLIC,
  OWNER,
  pageUuid,
  VIEWER,
  type Envelope,
  type World,
} from "./harness.js";

let world: World;

beforeEach(() => {
  world = createWorld();
});

afterEach(() => {
  world.close();
});

const ENHANCE = { "x-internal-caller": "meetings-worker" };

async function createPage(): Promise<string> {
  const res = await world.call("POST", "/pages", { body: { title: "Weekly sync" }, actor: OWNER });
  expect(res.status).toBe(201);
  return res.body.data.page.id as string;
}

interface VersionRow {
  id: string;
  actor: string;
  actor_type: string;
  reason: string;
  via: string | null;
  state_b64: string;
}

function versions(pageId: string): VersionRow[] {
  return world.database.db
    .prepare(
      "SELECT id, actor, actor_type, reason, via, state_b64 FROM kp_page_versions WHERE page_id = ? ORDER BY created_at ASC, rowid ASC",
    )
    .all(pageUuid(pageId)) as unknown as VersionRow[];
}

function docState(pageId: string): string {
  const row = world.database.db
    .prepare("SELECT state_b64 FROM kp_page_docs WHERE page_id = ?")
    .get(pageUuid(pageId)) as { state_b64: string };
  return row.state_b64;
}

async function content(pageId: string): Promise<Array<{ id: string; type: string; content: unknown }>> {
  const res = await world.call("GET", `/pages/${pageId}/content`);
  expect(res.status).toBe(200);
  return res.body.data.blocks;
}

/** A request with any host, as something other than the harness would send it. */
async function callAt(
  host: string,
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<{ status: number; body: Envelope }> {
  const response = await route(
    new Request(`https://${host}/v1/organizations/${ORG_A_PUBLIC}${path}`, {
      method,
      headers: {
        "x-request-id": "req_test",
        "x-actor-subject-id": OWNER.subjectId,
        "x-actor-subject-type": OWNER.subjectType,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    world.env,
  );
  return { status: response.status, body: (await response.json()) as Envelope };
}

describe("internal-caller attribution (KG-4)", () => {
  it("records an Enhance append as the member via meetings-worker, after a version holding the state before it", async () => {
    const pageId = await createPage();
    const notes = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "My notes" }] },
    });
    expect(notes.status).toBe(201);
    const before = docState(pageId);
    // Start from no versions, so the rows below are exactly this write's.
    world.database.db.prepare("DELETE FROM kp_page_versions").run();

    const res = await world.call("POST", `/pages/${pageId}/blocks`, {
      headers: ENHANCE,
      body: { blocks: [{ type: "heading", props: { level: 1 }, content: "Enhanced notes" }] },
    });
    expect(res.status).toBe(201);

    const rows = versions(pageId);
    expect(rows.map(({ actor, actor_type, reason, via }) => ({ actor, actor_type, reason, via }))).toEqual([
      { actor: OWNER.subjectId, actor_type: "user", reason: "autosave", via: null },
      { actor: OWNER.subjectId, actor_type: "user", reason: "agent", via: "meetings-worker" },
    ]);
    // The version before Enhance holds the document exactly as it was.
    expect(rows[0]!.state_b64).toBe(before);
    // The response names the version the write made.
    expect(res.body.data.versionId).toBe(`ver_${rows[1]!.id.replace(/-/g, "")}`);

    // The page's last writer is still the member, not a worker.
    const page = world.database.db
      .prepare("SELECT updated_by FROM kp_pages WHERE id = ?")
      .get(pageUuid(pageId)) as { updated_by: string };
    expect(page.updated_by).toBe(OWNER.subjectId);

    // And the history is listable, newest first, without documents.
    const executor = createSqlExecutor(world.database.binding);
    const listed = await createPagesRepository(executor).listPageVersions(ORG_A, pageUuid(pageId), 10);
    await executor.dispose();
    expect(listed.ok && listed.value.map((v) => [v.reason, v.via])).toEqual([
      ["agent", "meetings-worker"],
      ["autosave", null],
    ]);
  });

  it("does not attribute an unknown caller, a caller on another host, or one alongside an agent connection", async () => {
    const pageId = await createPage();
    world.database.db.prepare("DELETE FROM kp_page_versions").run();

    // Not on the allow-list (mcp-worker's writes are attributed to their agent connection).
    const unknown = await world.call("POST", `/pages/${pageId}/blocks`, {
      headers: { "x-internal-caller": "mcp-worker" },
      body: { blocks: [{ type: "paragraph", content: "a" }] },
    });
    expect(unknown.status).toBe(201);
    // A public host: not a service-binding call.
    const outside = await callAt("api.example.com", "POST", `/pages/${pageId}/blocks`, {
      blocks: [{ type: "paragraph", content: "b" }],
    }, ENHANCE);
    expect(outside.status).toBe(201);
    expect(outside.body.data.versionId).toBeNull();

    expect(versions(pageId).every((row) => row.via === null)).toBe(true);
    expect(versions(pageId).every((row) => row.reason === "autosave")).toBe(true);
  });

  it("KG-9: an agent's Enhance through meetings-worker is recorded as the agent, not as meetings-worker", async () => {
    const pageId = await createPage();
    const made = await world.call("POST", "/agent-connections", {
      body: { name: "Claude", access: "write" },
      actor: OWNER,
    });
    expect(made.status).toBe(201);
    const conn = made.body.data.connection.id as string;
    world.database.db.prepare("DELETE FROM kp_page_versions").run();

    // meetings-worker sends both: the agent's connection wins, being the more specific.
    const res = await world.call("POST", `/pages/${pageId}/blocks`, {
      headers: { ...ENHANCE, "x-agent-connection-id": conn },
      body: { blocks: [{ type: "heading", props: { level: 1 }, content: "Enhanced notes" }] },
    });
    expect(res.status).toBe(201);

    const rows = versions(pageId);
    expect(rows.every((row) => row.via === null)).toBe(true);
    expect(rows.at(-1)).toMatchObject({ actor: conn, actor_type: "agent", reason: "agent" });
    const page = world.database.db
      .prepare("SELECT updated_by FROM kp_pages WHERE id = ?")
      .get(pageUuid(pageId)) as { updated_by: string };
    expect(page.updated_by).toBe(conn);
  });

  it("is attribution, not authority: a viewer through meetings-worker still cannot write", async () => {
    const pageId = await createPage();
    const res = await world.call("POST", `/pages/${pageId}/blocks`, {
      actor: VIEWER,
      headers: ENHANCE,
      body: { blocks: [{ type: "paragraph", content: "no" }] },
    });
    expect(res.status).toBe(404);
  });
});

describe("append with replaceBlockIds (KG-4)", () => {
  it("puts the new blocks where the replaced ones were and removes them, in one version", async () => {
    const pageId = await createPage();
    const notes = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "Member notes" }] },
    });
    const [notesId] = notes.body.data.blockIds as string[];
    const first = await world.call("POST", `/pages/${pageId}/blocks`, {
      headers: ENHANCE,
      body: {
        blocks: [
          { type: "heading", props: { level: 1 }, content: "Enhanced notes" },
          { type: "paragraph", content: "Old summary" },
        ],
      },
    });
    const oldIds = first.body.data.blockIds as string[];
    // The member writes more after the section.
    const later = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { blocks: [{ type: "paragraph", content: "Added later" }] },
    });
    const [laterId] = later.body.data.blockIds as string[];
    const versionsBefore = versions(pageId).length;

    const second = await world.call("POST", `/pages/${pageId}/blocks`, {
      headers: ENHANCE,
      body: {
        replaceBlockIds: oldIds,
        blocks: [
          { type: "heading", props: { level: 1 }, content: "Enhanced notes" },
          { type: "paragraph", content: "New summary" },
        ],
      },
    });
    expect(second.status).toBe(201);
    const newIds = second.body.data.blockIds as string[];

    const blocks = await content(pageId);
    const ids = blocks.map((block) => block.id);
    expect(ids).not.toContain(oldIds[0]);
    expect(ids).not.toContain(oldIds[1]);
    const notesAt = ids.indexOf(notesId!);
    expect(ids.slice(notesAt + 1, notesAt + 3)).toEqual(newIds);
    expect(ids.indexOf(laterId!)).toBe(notesAt + 3);
    // One agent version for the replacement (the state before it is already the newest version).
    const added = versions(pageId).slice(versionsBefore);
    expect(added.filter((row) => row.reason === "agent")).toHaveLength(1);
  });

  it("is a plain append when none of the ids is on the page, and validates the ids", async () => {
    const pageId = await createPage();
    const gone = await world.call("POST", `/pages/${pageId}/blocks`, {
      body: { replaceBlockIds: ["not-here"], blocks: [{ type: "paragraph", content: "x" }] },
    });
    expect(gone.status).toBe(201);
    const blocks = await content(pageId);
    expect(blocks[blocks.length - 1]!.id).toBe(gone.body.data.blockIds[0]);

    for (const bad of ["x", [1], [""], Array.from({ length: 201 }, (_, i) => `b${i}`)]) {
      const res = await world.call("POST", `/pages/${pageId}/blocks`, {
        body: { replaceBlockIds: bad, blocks: [{ type: "paragraph" }] },
      });
      expect(res.status).toBe(422);
    }
  });
});
