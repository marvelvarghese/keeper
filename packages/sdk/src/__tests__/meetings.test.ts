import { describe, expect, it, vi } from "vitest";
import { isClientMeetingId } from "@saas/contracts/meetings";
import { Keeper, type PublicEnhanceRun, type PublicMeeting, type PublicMeetingTemplate } from "../index.js";

function mockFetch(status: number, data: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status }),
  );
}

function client(fetchImpl: ReturnType<typeof mockFetch>): Keeper {
  return new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
}

const meeting: PublicMeeting = {
  id: "mtg_0123456789abcdef0123456789abcdef",
  pageId: "pg_0123456789abcdef0123456789abcdef",
  title: "Weekly sync",
  state: "idle",
  templateId: null,
  startedAt: null,
  endedAt: null,
  language: null,
  createdBy: "usr_1",
  calendarEvent: null,
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
};

describe("client.meetings", () => {
  it("creates a meeting with a title and parent, and an idempotency key", async () => {
    const fetchImpl = mockFetch(201, { meeting });
    const res = await client(fetchImpl).meetings.create(
      "org_1",
      { title: "Weekly sync", parentId: "pg_parent" },
      { idempotencyKey: "meeting-0001" },
    );
    expect(res.meeting).toEqual(meeting);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/v1/organizations/org_1/meetings");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ title: "Weekly sync", parentId: "pg_parent" });
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("meeting-0001");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sps_ses_test");
  });

  it("asks a question across meetings (KG-17)", async () => {
    const answer = { answer: "Friday [1].", sources: [{ n: 1, meetingId: "mtg_1", pageId: "pg_1", title: "Sync", date: "2026-12-16" }] };
    const fetchImpl = mockFetch(200, answer);
    expect(await client(fetchImpl).meetings.ask("org_1", { question: "When?", day: "2026-12-23" })).toEqual(answer);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/v1/organizations/org_1/meeting-questions");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ question: "When?", day: "2026-12-23" });
  });

  it("sends a client id and the page to attach (KG-10)", async () => {
    const fetchImpl = mockFetch(200, { meeting });
    const id = "mtg_0123456789ab4def8123456789abcdef";
    const pageId = "pg_0123456789ab4def8123456789abcdef";
    await client(fetchImpl).meetings.create("org_1", { id, pageId }, { idempotencyKey: "kn-1" });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({ id, pageId });
    expect(isClientMeetingId(id)).toBe(true);
    expect(isClientMeetingId("mtg_0123456789ab1def8123456789abcdef")).toBe(false);
  });

  it("creates with an empty body when nothing is given", async () => {
    const fetchImpl = mockFetch(201, { meeting });
    await client(fetchImpl).meetings.create("org_1");
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({});
  });

  it("gets a meeting", async () => {
    const fetchImpl = mockFetch(200, { meeting });
    const res = await client(fetchImpl).meetings.get("org_1", meeting.id);
    expect(res.meeting.id).toBe(meeting.id);
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("lists meetings with a limit and a cursor", async () => {
    const fetchImpl = mockFetch(200, { meetings: [meeting], nextCursor: "abc=" });
    const res = await client(fetchImpl).meetings.list("org_1", { limit: 10, cursor: "xyz=" });
    expect(res).toEqual({ meetings: [meeting], nextCursor: "abc=" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/v1/organizations/org_1/meetings");
    expect(parsed.searchParams.get("limit")).toBe("10");
    expect(parsed.searchParams.get("cursor")).toBe("xyz=");
    expect(init?.method).toBe("GET");
  });

  it("asks for only the caller's own meetings with mine (KG-32)", async () => {
    for (const [query, sent] of [[{ mine: true }, "1"], [{ mine: false }, null], [{}, null]] as const) {
      const fetchImpl = mockFetch(200, { meetings: [], nextCursor: null });
      await client(fetchImpl).meetings.list("org_1", query);
      expect(new URL(fetchImpl.mock.calls[0]![0]).searchParams.get("mine")).toBe(sent);
    }
  });

  it("finds the meeting a page holds, or null (KG-5)", async () => {
    const found = mockFetch(200, { meetings: [meeting], nextCursor: null });
    expect(await client(found).meetings.getByPage("org_1", meeting.pageId)).toEqual(meeting);
    const parsed = new URL(found.mock.calls[0]![0]);
    expect(parsed.pathname).toBe("/v1/organizations/org_1/meetings");
    expect(parsed.searchParams.get("pageId")).toBe(meeting.pageId);

    const none = mockFetch(200, { meetings: [], nextCursor: null });
    expect(await client(none).meetings.getByPage("org_1", "pg_plain")).toBeNull();

    // An older server ignores the filter and lists everything: another page's meeting is not this one's.
    const unfiltered = mockFetch(200, { meetings: [meeting], nextCursor: null });
    expect(await client(unfiltered).meetings.getByPage("org_1", "pg_plain")).toBeNull();
  });

  it("surfaces a 404 as an error", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json(
        { error: { code: "not_found", message: "Not found", details: {}, requestId: "req_1" } },
        { status: 404 },
      ),
    );
    await expect(client(fetchImpl as never).meetings.get("org_1", meeting.id)).rejects.toThrow();
  });
});

describe("client.meetings audio and transcript (KG-3)", () => {
  it("uploads a chunk raw with its type and duration", async () => {
    const chunk = { seq: 3, bytes: 4, durationMs: 30000, receivedAt: "2026-12-15T00:00:00.000Z", transcribed: false };
    const fetchImpl = mockFetch(201, { chunk, meeting: { ...meeting, state: "recording" } });
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const res = await client(fetchImpl).meetings.uploadAudio(
      "org_1",
      meeting.id,
      3,
      bytes,
      { durationMs: 30000.4, contentType: "audio/webm;codecs=opus" },
      { idempotencyKey: "chunk-3" },
    );
    expect(res.chunk).toEqual(chunk);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}/audio/3`);
    expect(init?.method).toBe("PUT");
    const headers = new Headers(init?.headers);
    expect(headers.get("content-type")).toBe("audio/webm;codecs=opus");
    expect(headers.get("x-audio-duration-ms")).toBe("30000");
    expect(headers.get("idempotency-key")).toBe("chunk-3");
    expect(new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer())).toEqual(bytes);
  });

  it("sends which source was loud when, for a recording of two (KV-2)", async () => {
    const fetchImpl = mockFetch(201, { chunk: {}, meeting });
    const activity = [{ fromMs: 0, toMs: 1200, source: "mic" as const }, { fromMs: 1300, toMs: 2500, source: "call" as const }];
    const url = async (value?: typeof activity) => {
      await client(fetchImpl).meetings.uploadAudio("org_1", meeting.id, 0, new Blob(["x"]), { durationMs: 1000, ...(value ? { activity: value } : {}) });
      return new URL(String(fetchImpl.mock.calls.at(-1)![0])).searchParams.get("activity");
    };
    expect(await url(activity)).toBe("m0-1200,c1300-2500");
    expect(await url([])).toBe("");
    expect(await url()).toBeNull();
  });

  it("defaults the chunk type to audio/webm and takes a Blob", async () => {
    const fetchImpl = mockFetch(200, { chunk: {}, meeting });
    await client(fetchImpl).meetings.uploadAudio("org_1", meeting.id, 0, new Blob(["x"]), { durationMs: 1000 });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(new Headers(init?.headers).get("content-type")).toBe("audio/webm");
    expect(init?.body).toBeInstanceOf(Blob);
  });

  it("sends a chunk's device transcript as JSON (KG-12)", async () => {
    const chunk = { seq: 2, bytes: 0, durationMs: 30000, receivedAt: "2026-12-15T00:00:00.000Z", transcribed: true };
    const fetchImpl = mockFetch(201, { chunk, meeting: { ...meeting, state: "recording" } });
    const body = { durationMs: 30000, segments: [{ startMs: 0, endMs: 1200, text: "hello" }] };
    const res = await client(fetchImpl).meetings.putDeviceTranscript("org_1", meeting.id, 2, body, {
      idempotencyKey: "device-2",
    });
    expect(res.chunk).toEqual(chunk);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}/transcript/device/2`);
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("device-2");
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it("stops a meeting", async () => {
    const fetchImpl = mockFetch(202, { meeting: { ...meeting, state: "ready" } });
    const res = await client(fetchImpl).meetings.stop("org_1", meeting.id);
    expect(res.meeting.state).toBe("ready");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}/stop`);
    expect(init?.method).toBe("POST");
  });

  it("reads the transcript with a limit and a cursor", async () => {
    const segments = [{ seq: 0, startMs: 0, endMs: 1000, speaker: null, text: "hi", source: "batch" }];
    const fetchImpl = mockFetch(200, { segments, nextCursor: null });
    const res = await client(fetchImpl).meetings.getTranscript("org_1", meeting.id, { limit: 2, cursor: "c=" });
    expect(res).toEqual({ segments, nextCursor: null });
    const parsed = new URL(fetchImpl.mock.calls[0]![0]);
    expect(parsed.pathname).toBe(`/v1/organizations/org_1/meetings/${meeting.id}/transcript`);
    expect(parsed.searchParams.get("limit")).toBe("2");
    expect(parsed.searchParams.get("cursor")).toBe("c=");
  });

  const run: PublicEnhanceRun = {
    id: "enh_0123456789abcdef0123456789abcdef",
    meetingId: meeting.id,
    state: "succeeded",
    model: "claude-opus-5-5",
    inputTokens: 1200,
    outputTokens: 300,
    pageVersion: "ver_0123456789abcdef0123456789abcdef",
    blockIds: ["b1", "b2"],
    templateId: "builtin:general",
    error: null,
    createdBy: "usr_1",
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:01.000Z",
  };

  it("enhances a meeting, with confirm when asked", async () => {
    const fetchImpl = mockFetch(200, { run, meeting });
    const res = await client(fetchImpl).meetings.enhance("org_1", meeting.id, { confirm: true });
    expect(res.run).toEqual(run);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}/enhance`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ confirm: true });
  });

  it("enhances with an empty body by default", async () => {
    const fetchImpl = mockFetch(200, { run, meeting });
    await client(fetchImpl).meetings.enhance("org_1", meeting.id);
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({});
  });

  it("lists enhance runs", async () => {
    const fetchImpl = mockFetch(200, { runs: [run] });
    const res = await client(fetchImpl).meetings.listEnhanceRuns("org_1", meeting.id);
    expect(res.runs).toEqual([run]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}/enhance-runs`);
    expect(init?.method).toBe("GET");
  });
});

describe("client.meetings templates (KG-8)", () => {
  const template: PublicMeetingTemplate = {
    id: "tpl_0123456789abcdef0123456789abcdef",
    name: "Retro",
    instructions: "## Went well",
    builtIn: false,
    createdBy: "usr_1",
    createdAt: "2026-12-15T00:00:00.000Z",
    updatedAt: "2026-12-15T00:00:00.000Z",
  };

  it("lists the templates", async () => {
    const fetchImpl = mockFetch(200, { templates: [template] });
    const res = await client(fetchImpl).meetings.templates.list("org_1");
    expect(res.templates).toEqual([template]);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example.com/v1/organizations/org_1/meeting-templates");
    expect(init?.method).toBe("GET");
  });

  it("creates, updates and deletes a template", async () => {
    const created = mockFetch(201, { template });
    await client(created).meetings.templates.create("org_1", { name: "Retro", instructions: "## Went well" });
    expect(created.mock.calls[0]![0]).toBe("https://api.example.com/v1/organizations/org_1/meeting-templates");
    expect(created.mock.calls[0]![1]?.method).toBe("POST");
    expect(JSON.parse(String(created.mock.calls[0]![1]?.body))).toEqual({ name: "Retro", instructions: "## Went well" });

    const updated = mockFetch(200, { template });
    await client(updated).meetings.templates.update("org_1", template.id, { name: "Retro 2" });
    expect(updated.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/org_1/meeting-templates/${template.id}`);
    expect(updated.mock.calls[0]![1]?.method).toBe("PATCH");
    expect(JSON.parse(String(updated.mock.calls[0]![1]?.body))).toEqual({ name: "Retro 2" });

    const deleted = mockFetch(200, { id: template.id, deleted: true });
    const res = await client(deleted).meetings.templates.delete("org_1", template.id);
    expect(res).toEqual({ id: template.id, deleted: true });
    expect(deleted.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/org_1/meeting-templates/${template.id}`);
    expect(deleted.mock.calls[0]![1]?.method).toBe("DELETE");
  });

  it("sets a meeting's template, and enhances with one", async () => {
    const patched = mockFetch(200, { meeting: { ...meeting, templateId: "builtin:standup" } });
    const res = await client(patched).meetings.update("org_1", meeting.id, { templateId: "builtin:standup" });
    expect(res.meeting.templateId).toBe("builtin:standup");
    expect(patched.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/org_1/meetings/${meeting.id}`);
    expect(patched.mock.calls[0]![1]?.method).toBe("PATCH");
    expect(JSON.parse(String(patched.mock.calls[0]![1]?.body))).toEqual({ templateId: "builtin:standup" });

    const enhanced = mockFetch(200, { run: {}, meeting });
    await client(enhanced).meetings.enhance("org_1", meeting.id, { templateId: template.id });
    expect(JSON.parse(String(enhanced.mock.calls[0]![1]?.body))).toEqual({ templateId: template.id });
  });
});
