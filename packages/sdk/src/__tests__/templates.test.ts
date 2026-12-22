import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

const ORG = "org_0123456789abcdef0123456789abcdef";
const PG = "pg_0123456789abcdef0123456789abcdef";

function client(status: number, data: unknown) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ data, meta: { requestId: "req_1", cursor: null } }, { status }),
  );
  const keeper = new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { keeper, fetch };
}

describe("client.templates (KR-7)", () => {
  it("lists, marks and unmarks", async () => {
    const list = client(200, { templates: [{ id: PG, title: "Weekly", icon: null, kind: "page", markedAt: "2026-12-22T00:00:00Z", markedBy: "usr_1" }] });
    const listed = await list.keeper.templates.list(ORG);
    expect(listed.templates[0]!.id).toBe(PG);
    expect(list.fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/templates`);
    expect(list.fetch.mock.calls[0]![1].method).toBe("GET");

    const mark = client(200, { template: { id: PG } });
    await mark.keeper.templates.mark(ORG, PG);
    expect(mark.fetch.mock.calls[0]![0]).toBe(`https://api.example.com/v1/organizations/${ORG}/pages/${PG}/template`);
    expect(mark.fetch.mock.calls[0]![1].method).toBe("PUT");

    const unmark = client(200, { pageId: PG, unmarked: true });
    const res = await unmark.keeper.templates.unmark(ORG, PG);
    expect(res.unmarked).toBe(true);
    expect(unmark.fetch.mock.calls[0]![1].method).toBe("DELETE");
  });

  it("uses a template with its parent, title and idempotency key", async () => {
    const { keeper, fetch } = client(201, { page: { id: "pg_new" }, copied: 3 });
    const res = await keeper.templates.use(ORG, PG, { parentId: "pg_parent", title: "Launch" }, { idempotencyKey: "use-1" });
    expect(res.copied).toBe(3);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://api.example.com/v1/organizations/${ORG}/templates/${PG}/use`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ parentId: "pg_parent", title: "Launch" });
    expect(new Headers(init.headers).get("idempotency-key")).toBe("use-1");
  });
});
