import { describe, expect, it, vi } from "vitest";
import { Keeper, type PublicMeeting } from "../index.js";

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
