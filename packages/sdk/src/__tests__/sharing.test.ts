import { describe, expect, it, vi } from "vitest";
import { Keeper } from "../index.js";

// KS-7: page access, grants, restriction, guests and shared-with-me.
function client(data: unknown) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
    Response.json({ data, meta: { requestId: "r", cursor: null } }),
  );
  const k = new Keeper({
    baseUrl: "https://api.example.com",
    auth: { kind: "bearer", token: "sps_ses_test" },
    fetch: fetchImpl as unknown as typeof fetch,
  });
  const call = (i = 0) => {
    const [url, init] = fetchImpl.mock.calls[i]!;
    return {
      path: new URL(url).pathname,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
  };
  return { k, call };
}

describe("client.pages sharing (KS-7)", () => {
  it("access reads the page's access list", async () => {
    const { k, call } = client({ read: true, write: true, level: "full", canShare: true, restricted: null, entries: [] });
    const res = await k.pages.access("org_1", "pg_1");
    expect(call()).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/access", method: "GET" });
    expect(res.canShare).toBe(true);
  });

  it("grant PUTs the principal and role", async () => {
    const { k, call } = client({ grant: { grantId: "grt_1" }, inviteLink: "https://x/p/pg_1" });
    const res = await k.pages.grant("org_1", "pg_1", { email: "g@example.com" }, "comment");
    expect(call()).toEqual({
      path: "/v1/organizations/org_1/pages/pg_1/grants",
      method: "PUT",
      body: { principal: { email: "g@example.com" }, role: "comment" },
    });
    expect(res.inviteLink).toBe("https://x/p/pg_1");
  });

  it("revokeGrant DELETEs the grant", async () => {
    const { k, call } = client({ grantId: "grt_1", removed: true });
    const res = await k.pages.revokeGrant("org_1", "pg_1", "grt_1");
    expect(call()).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/grants/grt_1", method: "DELETE" });
    expect(res.removed).toBe(true);
  });

  it("restrict and unrestrict PUT and DELETE the restriction", async () => {
    const { k, call } = client({ pageId: "pg_1", restricted: true });
    await k.pages.restrict("org_1", "pg_1");
    await k.pages.unrestrict("org_1", "pg_1");
    expect(call(0)).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/restriction", method: "PUT" });
    expect(call(1)).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/restriction", method: "DELETE" });
  });

  it("reclaim and restrictedPages", async () => {
    const { k, call } = client({ pages: [] });
    await k.pages.reclaim("org_1", "pg_1");
    await k.pages.restrictedPages("org_1");
    expect(call(0)).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/access/reclaim", method: "POST" });
    expect(call(1)).toMatchObject({ path: "/v1/organizations/org_1/restricted-pages", method: "GET" });
  });
});

describe("client.sharing (KS-7)", () => {
  it("sharedWithMe reads across workspaces", async () => {
    const { k, call } = client({ workspaces: [{ orgId: "org_1", name: "Acme", slug: "acme", pages: [] }] });
    const res = await k.sharing.sharedWithMe();
    expect(call()).toMatchObject({ path: "/v1/shared-with-me", method: "GET" });
    expect(res.workspaces[0]!.name).toBe("Acme");
  });

  it("shared, guests and removeGuest", async () => {
    const { k, call } = client({ guests: [] });
    await k.sharing.shared("org_1");
    await k.sharing.guests("org_1");
    await k.sharing.removeGuest("org_1", "g+1@example.com");
    expect(call(0)).toMatchObject({ path: "/v1/organizations/org_1/shared", method: "GET" });
    expect(call(1)).toMatchObject({ path: "/v1/organizations/org_1/guests", method: "GET" });
    expect(call(2)).toMatchObject({ path: "/v1/organizations/org_1/guests/g%2B1%40example.com", method: "DELETE" });
  });
});

describe("publish to web (KS-9)", () => {
  it("publicLink, publish and unpublish", async () => {
    const { k, call } = client({ publicLink: null });
    await k.pages.publicLink("org_1", "pg_1");
    await k.pages.publish("org_1", "pg_1", { indexable: true });
    await k.pages.unpublish("org_1", "pg_1");
    expect(call(0)).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/public-link", method: "GET" });
    expect(call(1)).toEqual({ path: "/v1/organizations/org_1/pages/pg_1/public-link", method: "PUT", body: { indexable: true } });
    expect(call(2)).toMatchObject({ path: "/v1/organizations/org_1/pages/pg_1/public-link", method: "DELETE" });
  });

  it("publicPages.get sends no credential", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ data: { slug: "s" }, meta: { requestId: "r", cursor: null } }));
    const k = new Keeper({ baseUrl: "https://api.example.com", auth: { kind: "bearer", token: "sps_ses_test" }, fetch: fetchImpl as unknown as typeof fetch });
    await k.publicPages.get("Abc123", "pg_2");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(new URL(url).pathname).toBe("/v1/public/pages/Abc123/pg_2");
    expect(new Headers(init?.headers).get("authorization")).toBeNull();
  });
});
