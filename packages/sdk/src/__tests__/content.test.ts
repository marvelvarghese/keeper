import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

// KU-1: a page's content as Markdown.
function client(data: unknown) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "r", cursor: null } }),
  );
  const k = new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
  return { k, fetchImpl };
}

describe("client.pages Markdown content (KU-1)", () => {
  it("getMarkdown asks for Markdown, and for block ids only when told to", async () => {
    const { k, fetchImpl } = client({ markdown: "# Hi", seq: 3 });
    expect(await k.pages.getMarkdown("org_1", "pg_1")).toEqual({ markdown: "# Hi", seq: 3 });
    await k.pages.getMarkdown("org_1", "pg_1", { blockIds: true });
    const [plain, ids] = fetchImpl.mock.calls.map((c) => new URL(c[0]));
    expect(plain!.pathname + plain!.search).toBe("/v1/organizations/org_1/pages/pg_1/content?format=markdown");
    expect(ids!.searchParams.get("blockIds")).toBe("1");
  });
  it("appendMarkdown posts the body with its idempotency key", async () => {
    const { k, fetchImpl } = client({ seq: 4, blockIds: ["b"] });
    await k.pages.appendMarkdown("org_1", "pg_1", { markdown: "x", after: "a" }, { idempotencyKey: "k1" });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(new URL(url).pathname).toBe("/v1/organizations/org_1/pages/pg_1/content");
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual({ markdown: "x", after: "a" });
    expect(new Headers(init!.headers).get("idempotency-key")).toBe("k1");
  });
});
