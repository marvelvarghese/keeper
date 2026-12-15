import { describe, expect, it, vi } from "vitest";
import { Keeper, type PublicEnhanceRun, type PublicMeeting } from "../index.js";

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

  it("defaults the chunk type to audio/webm and takes a Blob", async () => {
    const fetchImpl = mockFetch(200, { chunk: {}, meeting });
    await client(fetchImpl).meetings.uploadAudio("org_1", meeting.id, 0, new Blob(["x"]), { durationMs: 1000 });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(new Headers(init?.headers).get("content-type")).toBe("audio/webm");
    expect(init?.body).toBeInstanceOf(Blob);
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
