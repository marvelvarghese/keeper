// KG-9: MCP agent connections reach meetings — only from mcp-worker, over the
// internal host, with a live connection of the same member in the same
// organization. Read-only connections may only GET; root-page confinement is
// pages-worker's (the harness stub refuses as it does), and the list filters
// with the pages repository's subtree check. An agent's Enhance write carries
// the agent's connection id, which pages-worker records in place of
// meetings-worker's attribution (tests/pages-worker proves that side).

import type { PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";
import { agentListLimit, AGENT_LIST_MAX_LIMIT, isAgentRoute } from "@meetings-worker/agent";
import { route } from "@meetings-worker/router";
import {
  BUILDER,
  createWorld,
  ORG_A,
  ORG_A_PUBLIC,
  ORG_B,
  OUTSIDER,
  OWNER,
  uuidOf,
  type Actor,
  type Envelope,
  type World,
} from "./harness.js";

let world: World;
const QUIET = ["warn", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);

beforeEach(() => {
  world = createWorld();
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
});

afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

interface ConnInput {
  user?: Actor;
  org?: string;
  access?: "read" | "write";
  rootPageId?: string | null;
  revoked?: boolean;
}

/** An agent connection row, as pages-worker writes it; its public id. */
function insertConn(input: ConnInput = {}): string {
  const id = crypto.randomUUID();
  world.database.db
    .prepare(
      `INSERT INTO kp_agent_connections (id, org_id, user_id, name, access, root_page_id, via, created_at, revoked_at)
       VALUES (?, ?, ?, 'Claude', ?, ?, 'token', ?, ?)`,
    )
    .run(
      id,
      input.org ?? ORG_A,
      (input.user ?? OWNER).subjectId,
      input.access ?? "write",
      input.rootPageId ? uuidOf(input.rootPageId) : null,
      new Date().toISOString(),
      input.revoked ? new Date().toISOString() : null,
    );
  return `agc_${id.replace(/-/g, "")}`;
}

/** As mcp-worker calls: the member's headers, the connection, `x-internal-caller: mcp-worker`. */
function asAgent(conn: string, caller: string | null = "mcp-worker"): Record<string, string> {
  return { "x-agent-connection-id": conn, ...(caller ? { "x-internal-caller": caller } : {}) };
}

function agentCall(method: string, path: string, conn: string, options: { body?: unknown; actor?: Actor } = {}) {
  return world.call(method, path, { headers: asAgent(conn), ...options });
}

async function createMeeting(title: string, parentId?: string): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body: { title, ...(parentId ? { parentId } : {}) } });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}

function seedTranscript(meeting: PublicMeeting, lines: Array<[number, string | null, string]>): void {
  const insert = world.database.db.prepare(
    "INSERT INTO kg_transcript_segments (meeting_id, seq, org_id, start_ms, end_ms, speaker, text) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  lines.forEach(([startMs, speaker, text], seq) =>
    insert.run(uuidOf(meeting.id), seq, ORG_A, startMs, startMs + 1000, speaker, text),
  );
}

describe("agent connections (KG-9)", () => {
  it("accepts a live connection of the same member and sends it on to pages-worker", async () => {
    const meeting = await createMeeting("Weekly sync");
    const conn = insertConn();
    world.pages.calls.length = 0;

    const got = await agentCall("GET", `/meetings/${meeting.id}`, conn);
    expect(got.status).toBe(200);
    expect(got.body.data.meeting.id).toBe(meeting.id);

    const listed = await agentCall("GET", "/meetings", conn);
    expect(listed.status).toBe(200);
    expect((listed.body.data.meetings as PublicMeeting[]).map((m) => m.id)).toEqual([meeting.id]);

    seedTranscript(meeting, [[0, "Ana", "Hello"]]);
    const transcript = await agentCall("GET", `/meetings/${meeting.id}/transcript`, conn);
    expect(transcript.status).toBe(200);
    expect(transcript.body.data.segments).toHaveLength(1);

    expect(world.pages.calls.length).toBeGreaterThan(0);
    for (const call of world.pages.calls) expect(call.headers["x-agent-connection-id"]).toBe(conn);
  });

  it("answers 404 when the header does not come from mcp-worker over the internal host", async () => {
    const meeting = await createMeeting("Weekly sync");
    const conn = insertConn();
    const path = `/meetings/${meeting.id}`;

    expect((await world.call("GET", path, { headers: asAgent(conn, null) })).status).toBe(404);
    expect((await world.call("GET", path, { headers: asAgent(conn, "api-edge") })).status).toBe(404);

    const response = await route(
      new Request(`https://api.example.com/v1/organizations/${ORG_A_PUBLIC}${path}`, {
        headers: {
          "x-actor-subject-id": OWNER.subjectId,
          "x-actor-subject-type": OWNER.subjectType,
          ...asAgent(conn),
        },
      }),
      world.env,
    );
    expect(response.status).toBe(404);
    expect(((await response.json()) as Envelope).error?.code).toBe("not_found");
  });

  it("answers 404 for a malformed, unknown, revoked, foreign-org or another member's connection", async () => {
    const meeting = await createMeeting("Weekly sync");
    const path = `/meetings/${meeting.id}`;
    const cases = [
      "agc_nothex",
      "agc_0123456789abcdef0123456789abcdef",
      insertConn({ revoked: true }),
      insertConn({ user: OUTSIDER, org: ORG_B }),
      insertConn({ org: ORG_B }),
      insertConn({ user: BUILDER }),
    ];
    for (const conn of cases) {
      const res = await agentCall("GET", path, conn);
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
    }
    expect((await agentCall("GET", "/meetings", insertConn({ revoked: true }))).status).toBe(404);
  });

  it("refuses a read-only connection anything but GET, and every agent the routes the tools do not use", async () => {
    const meeting = await createMeeting("Weekly sync");
    seedTranscript(meeting, [[0, "Ana", "Hello"]]);
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    const read = insertConn({ access: "read" });
    const write = insertConn({ access: "write" });

    expect((await agentCall("GET", `/meetings/${meeting.id}/transcript`, read)).status).toBe(200);
    expect((await agentCall("GET", `/meetings/${meeting.id}/enhance-runs`, read)).status).toBe(200);
    const refused = await agentCall("POST", `/meetings/${meeting.id}/enhance`, read, { body: {} });
    expect(refused.status).toBe(404);
    expect(world.notes.inputs).toHaveLength(0);

    // Create, stop and audio are no agent's, whatever its access.
    for (const conn of [read, write]) {
      expect((await agentCall("POST", "/meetings", conn, { body: {} })).status).toBe(404);
      expect((await agentCall("POST", `/meetings/${meeting.id}/stop`, conn, { body: {} })).status).toBe(404);
      expect((await agentCall("PUT", `/meetings/${meeting.id}/audio/0`, conn)).status).toBe(404);
    }
    expect(world.database.count("kg_meetings")).toBe(1);
  });

  it("confines a rooted connection to meetings whose page is the root or under it", async () => {
    const root = await createMeeting("Team");
    const inside = await createMeeting("Inside", root.pageId);
    const outside = await createMeeting("Outside");
    seedTranscript(outside, [[0, "Ana", "secret"]]);
    const conn = insertConn({ access: "read", rootPageId: root.pageId });

    const listed = await agentCall("GET", "/meetings", conn);
    expect(listed.status).toBe(200);
    expect((listed.body.data.meetings as PublicMeeting[]).map((m) => m.id).sort()).toEqual([root.id, inside.id].sort());

    expect((await agentCall("GET", `/meetings/${inside.id}`, conn)).status).toBe(200);
    expect((await agentCall("GET", `/meetings/${root.id}`, conn)).status).toBe(200);
    for (const path of [`/meetings/${outside.id}`, `/meetings/${outside.id}/transcript`, `/meetings/${outside.id}/enhance-runs`]) {
      const res = await agentCall("GET", path, conn);
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe("not_found");
    }

    // A root in the trash denies the whole tree, the list included.
    world.database.db.prepare("UPDATE kp_pages SET trashed_at = ? WHERE id = ?").run(new Date().toISOString(), uuidOf(root.pageId));
    const after = await agentCall("GET", "/meetings", conn);
    expect(after.status).toBe(200);
    expect(after.body.data.meetings).toEqual([]);
  });

  it("an unconfined connection lists the workspace's meetings, as its member would", async () => {
    const a = await createMeeting("A");
    const b = await createMeeting("B");
    // Both can be made in the same millisecond, and the list then orders by
    // the random id: put A a second earlier so "newest first" is B.
    world.database.db
      .prepare("UPDATE kg_meetings SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), uuidOf(a.id));
    const res = await agentCall("GET", "/meetings?limit=1", insertConn({ access: "read" }));
    expect(res.status).toBe(200);
    expect((res.body.data.meetings as PublicMeeting[]).map((m) => m.id)).toEqual([b.id]);
    const next = await agentCall("GET", `/meetings?limit=1&cursor=${encodeURIComponent(res.body.data.nextCursor as string)}`, insertConn());
    expect((next.body.data.meetings as PublicMeeting[]).map((m) => m.id)).toEqual([a.id]);
  });

  it("caps an agent's list at 50 and leaves a member's alone", () => {
    const agent = { subjectId: OWNER.subjectId, subjectType: "user", email: null, agent: { connectionId: "agc_x", access: "read" as const, rootPageId: null } };
    const member = { subjectId: OWNER.subjectId, subjectType: "user", email: null };
    expect(agentListLimit(agent, 100)).toBe(AGENT_LIST_MAX_LIMIT);
    expect(agentListLimit(agent, 10)).toBe(10);
    expect(agentListLimit(member, 100)).toBe(100);
    expect(isAgentRoute("GET", [])).toBe(true);
    expect(isAgentRoute("POST", [])).toBe(false);
    // KG-8: of the templates, an agent only lists them; a meeting's template is set in the app.
    expect(isAgentRoute("GET", [], "meeting-templates")).toBe(true);
    expect(isAgentRoute("POST", [], "meeting-templates")).toBe(false);
    expect(isAgentRoute("PATCH", ["tpl_0123456789abcdef0123456789abcdef"], "meeting-templates")).toBe(false);
    expect(isAgentRoute("DELETE", ["tpl_0123456789abcdef0123456789abcdef"], "meeting-templates")).toBe(false);
    expect(isAgentRoute("PATCH", ["mtg_0123456789abcdef0123456789abcdef"])).toBe(false);
    expect(isAgentRoute("POST", ["mtg_x", "enhance"])).toBe(true);
    expect(isAgentRoute("PUT", ["mtg_x", "audio", "0"])).toBe(false);
  });

  it("runs Enhance for a write connection: the page write and the run carry the agent", async () => {
    const meeting = await createMeeting("Weekly sync");
    seedTranscript(meeting, [[0, "Ana", "We ship Friday."]]);
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(meeting.id));
    const conn = insertConn({ access: "write" });
    world.pages.calls.length = 0;

    const res = await agentCall("POST", `/meetings/${meeting.id}/enhance`, conn, { body: {} });
    expect(res.status).toBe(200);
    const run = res.body.data.run as PublicEnhanceRun;
    expect(run.state).toBe("succeeded");
    expect(run.createdBy).toBe(conn);

    const append = world.pages.calls.find((call) => call.method === "POST" && call.path.endsWith("/blocks"));
    expect(append?.headers["x-agent-connection-id"]).toBe(conn);
    // Both are sent; pages-worker lets the agent's attribution win.
    expect(append?.headers["x-internal-caller"]).toBe("meetings-worker");
    expect(append?.headers["x-actor-subject-id"]).toBe(OWNER.subjectId);
  });

  it("a confined write connection cannot Enhance a meeting outside its tree", async () => {
    const root = await createMeeting("Team");
    const outside = await createMeeting("Outside");
    seedTranscript(outside, [[0, "Ana", "Hello"]]);
    world.database.db.prepare("UPDATE kg_meetings SET state = 'ready' WHERE id = ?").run(uuidOf(outside.id));
    const conn = insertConn({ access: "write", rootPageId: root.pageId });

    const res = await agentCall("POST", `/meetings/${outside.id}/enhance`, conn, { body: {} });
    expect(res.status).toBe(404);
    expect(world.notes.inputs).toHaveLength(0);
  });
});

// ── Templates (KG-8) ─────────────────────────────────────────

describe("agent connections and meeting templates (KG-8)", () => {
  it("a connection, read-only included, lists the templates; it cannot add, edit or delete one", async () => {
    const created = await world.call("POST", "/meeting-templates", {
      body: { name: "Retro", instructions: "## Went well\nWhat went well." },
    });
    expect(created.status).toBe(201);
    const id = created.body.data.template.id as string;

    const listed = await agentCall("GET", "/meeting-templates", insertConn({ access: "read" }));
    expect(listed.status).toBe(200);
    expect((listed.body.data.templates as Array<{ id: string }>).map((t) => t.id)).toContain(id);

    const write = insertConn({ access: "write" });
    expect((await agentCall("POST", "/meeting-templates", write, { body: { name: "X", instructions: "Y" } })).status).toBe(404);
    expect((await agentCall("PATCH", `/meeting-templates/${id}`, write, { body: { name: "X" } })).status).toBe(404);
    expect((await agentCall("DELETE", `/meeting-templates/${id}`, write)).status).toBe(404);
    expect(world.database.count("kg_templates", "deleted_at IS NULL")).toBe(1);
  });

  it("an agent's Enhance may name a template, and the run records it", async () => {
    const meeting = await createMeeting("Standup");
    world.pages.blocks.set(meeting.pageId, [
      { id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "Ana: shipped", styles: {} }] },
    ]);
    const res = await agentCall("POST", `/meetings/${meeting.id}/enhance`, insertConn({ access: "write" }), {
      body: { templateId: "builtin:standup" },
    });
    expect(res.status).toBe(200);
    expect((res.body.data.run as PublicEnhanceRun).templateId).toBe("builtin:standup");
    expect((res.body.data.meeting as PublicMeeting).templateId).toBe("builtin:standup");
  });

  it("an agent cannot set a meeting's default template", async () => {
    const meeting = await createMeeting("Sync");
    const res = await agentCall("PATCH", `/meetings/${meeting.id}`, insertConn({ access: "write" }), {
      body: { templateId: "builtin:standup" },
    });
    expect(res.status).toBe(404);
  });
});
