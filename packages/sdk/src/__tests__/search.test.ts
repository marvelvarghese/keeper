import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

// KS-2: client.pages.search and client.pages.backlinks.
function client(data: unknown) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "r", cursor: null } }),
  );
  const k = new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
  return { k, fetchImpl };
}

describe("client.pages.search and backlinks (KS-2)", () => {
  it("search sends q and the cursor and answers the results", async () => {
    const { k, fetchImpl } = client({ results: [{ page: { id: "pg_1" }, snippet: "\uE000hi\uE001", blockId: "b1" }], nextCursor: "c2" });
    const res = await k.pages.search("org_1", "hi there", "c1");
    const url = new URL(fetchImpl.mock.calls[0]![0]);
    expect(url.pathname).toBe("/v1/organizations/org_1/search");
    expect(url.searchParams.get("q")).toBe("hi there");
    expect(url.searchParams.get("cursor")).toBe("c1");
    expect(res.results[0]!.blockId).toBe("b1");
    expect(res.nextCursor).toBe("c2");
  });
  it("searchMeetings asks for meetings only (KG-32)", async () => {
    const { k, fetchImpl } = client({ results: [], nextCursor: null });
    await k.pages.searchMeetings("org_1", "stand up");
    const url = new URL(fetchImpl.mock.calls[0]![0]);
    expect([url.pathname, url.searchParams.get("q"), url.searchParams.get("only")]).toEqual(["/v1/organizations/org_1/search", "stand up", "meetings"]);
  });
  it("searchEditable asks for pages that can be changed, and the tree for filed meetings (KG-33)", async () => {
    const { k, fetchImpl } = client({ results: [], pages: [], nextCursor: null });
    await k.pages.searchEditable("org_1", "plan");
    await k.pages.list("org_1", { parent: null, teamspace: "none", meetings: "filed" });
    await k.pages.list("org_1", { parent: null });
    const params = fetchImpl.mock.calls.map((c) => Object.fromEntries(new URL(c[0]).searchParams));
    expect(params).toEqual([{ q: "plan", can: "edit" }, { parent: "root", teamspace: "none", meetings: "filed" }, { parent: "root" }]);
  });
  it("backlinks reads the page's backlinks", async () => {
    const { k, fetchImpl } = client({ pages: [{ id: "pg_2" }] });
    const res = await k.pages.backlinks("org_1", "pg_1");
    expect(new URL(fetchImpl.mock.calls[0]![0]).pathname).toBe("/v1/organizations/org_1/pages/pg_1/backlinks");
    expect(res.pages[0]!.id).toBe("pg_2");
  });
});
