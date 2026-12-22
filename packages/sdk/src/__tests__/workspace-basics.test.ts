// KP-6 — the SDK's part of the workspace basics: rename an organization, page
// through members and invitations, preview an invitation, and say why a
// provider sign-in is happening.
import { describe, expect, it, vi } from "vitest";
import { Keeper, MAX_PAGE_SIZE, NotFoundError } from "../index.js";

interface Captured {
  url: string;
  method: string;
  body: unknown;
}

/** A fetch that answers each call with the next response in `responses`. */
function sequence(responses: Array<{ body: unknown; status?: number }>) {
  const calls: Captured[] = [];
  let i = 0;
  const fn: typeof fetch = vi.fn(async (input, init) => {
    const url = typeof input === "string" ? input : (input as URL | Request).toString();
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const next = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  });
  return { fetch: fn, calls };
}

const page = (data: unknown, cursor: string | null = null) => ({
  body: { data, meta: { requestId: "req_1", cursor } },
});

function client(fetchImpl: typeof fetch): Keeper {
  return new Keeper({ baseUrl: "https://api.test", fetch: fetchImpl });
}

describe("OrganizationsClient.update", () => {
  it("PATCHes the organization with the name", async () => {
    const org = { id: "org_1", name: "Acme & Sons", slug: "acme", createdAt: "2026-01-01T00:00:00.000Z", role: "owner" };
    const { fetch, calls } = sequence([page({ organization: org })]);
    const res = await client(fetch).organizations.update("org_1", { name: "Acme & Sons" });
    expect(calls).toEqual([{ url: "https://api.test/v1/organizations/org_1", method: "PATCH", body: { name: "Acme & Sons" } }]);
    expect(res.organization.name).toBe("Acme & Sons");
    expect(res.organization.role).toBe("owner");
  });

  it("surfaces the API's refusal as NotFoundError", async () => {
    const { fetch } = sequence([
      { status: 404, body: { error: { code: "not_found", message: "Organization not found", details: {}, requestId: "r" } } },
    ]);
    await expect(client(fetch).organizations.update("org_1", { name: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("MembershipsClient paging", () => {
  const m = (id: string) => ({ id, subjectType: "user", subjectId: `usr_${id}`, status: "active", joinedAt: "", roles: [] });

  it("listMembersPage sends limit and cursor and returns the next cursor", async () => {
    const { fetch, calls } = sequence([page({ members: [m("1")] }, "c2")]);
    const res = await client(fetch).memberships.listMembersPage("org_1", { limit: 25, cursor: "c1" });
    expect(calls[0]!.url).toBe("https://api.test/v1/organizations/org_1/members?limit=25&cursor=c1");
    expect(res).toEqual({ members: [m("1")], cursor: "c2" });
  });

  it("listMembersPage sends no query when none is given", async () => {
    const { fetch, calls } = sequence([page({ members: [] })]);
    const res = await client(fetch).memberships.listMembersPage("org_1");
    expect(calls[0]!.url).toBe("https://api.test/v1/organizations/org_1/members");
    expect(res.cursor).toBeNull();
  });

  it("listAllMembers follows the cursor to the end at the largest page size", async () => {
    const first = Array.from({ length: 100 }, (_, i) => m(`a${i}`));
    const second = Array.from({ length: 30 }, (_, i) => m(`b${i}`));
    const { fetch, calls } = sequence([page({ members: first }, "c2"), page({ members: second }, null)]);
    const all = await client(fetch).memberships.listAllMembers("org_1");
    expect(MAX_PAGE_SIZE).toBe(100);
    expect(all).toHaveLength(130);
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.test/v1/organizations/org_1/members?limit=100",
      "https://api.test/v1/organizations/org_1/members?limit=100&cursor=c2",
    ]);
  });

  it("listAllMembers stops on a cursor that repeats rather than looping", async () => {
    const { fetch } = sequence([page({ members: [m("1")] }, "same")]);
    await expect(client(fetch).memberships.listAllMembers("org_1")).rejects.toThrow("Pagination cursor repeated");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("listAllInvitations follows the cursor too", async () => {
    const inv = (id: string) => ({ id, email: `${id}@x.co`, role: "viewer", status: "pending" });
    const { fetch, calls } = sequence([page({ invitations: [inv("1")] }, "c2"), page({ invitations: [inv("2")] })]);
    const all = await client(fetch).memberships.listAllInvitations("org_1");
    expect(all.map((i) => i.id)).toEqual(["1", "2"]);
    expect(calls[1]!.url).toBe("https://api.test/v1/organizations/org_1/invitations?limit=100&cursor=c2");
  });
});

describe("MembershipsClient.previewInvitation", () => {
  it("POSTs the token in the body, not the address", async () => {
    const token = "ab".repeat(32);
    const invitation = { organizationId: "org_1", organizationName: "Acme", emailHint: "b***@x.co", emailMatches: true, status: "pending" };
    const { fetch, calls } = sequence([page({ invitation })]);
    const res = await client(fetch).memberships.previewInvitation({ token });
    expect(calls).toEqual([{ url: "https://api.test/v1/invitations/preview", method: "POST", body: { token } }]);
    expect(res.invitation).toEqual(invitation);
  });
});

describe("AuthClient sign-in intent", () => {
  it("adds intent=invite to the OAuth start address only when asked", () => {
    const { fetch } = sequence([page({})]);
    const auth = client(fetch).auth;
    expect(auth.oauthStartUrl("github", "https://app.test/auth/callback")).toBe(
      "https://api.test/v1/auth/oauth/github/start?return_to=https%3A%2F%2Fapp.test%2Fauth%2Fcallback",
    );
    expect(auth.oauthStartUrl("github", "https://app.test/auth/callback", "invite")).toBe(
      "https://api.test/v1/auth/oauth/github/start?return_to=https%3A%2F%2Fapp.test%2Fauth%2Fcallback&intent=invite",
    );
  });

  it("sends intent in the login/complete body", async () => {
    const { fetch, calls } = sequence([page({ token: "t", tokenType: "bearer", expiresAt: "", user: { id: "u", email: "e", displayName: null } })]);
    await client(fetch).auth.loginComplete({ challengeId: "chl_1", code: "123456", intent: "invite" });
    expect(calls[0]!.body).toEqual({ challengeId: "chl_1", code: "123456", intent: "invite" });
  });
});

describe("teamspace members (KT-1)", () => {
  it("lists, sets and removes on the teamspace's project", async () => {
    const { fetch, calls } = sequence([page({ members: [] }), page({ member: { subjectId: "usr_a", role: "project_viewer" } }), page({ removed: true })]);
    const c = client(fetch).memberships;
    expect((await c.listTeamspaceMembers("org_1", "prj_1")).members).toEqual([]);
    expect((await c.setTeamspaceMember("org_1", "prj_1", "usr_a", { role: "project_viewer" })).member.role).toBe("project_viewer");
    expect((await c.removeTeamspaceMember("org_1", "prj_1", "usr_a")).removed).toBe(true);
    expect(calls.map((x) => x.url)).toEqual([
      "https://api.test/v1/organizations/org_1/projects/prj_1/members",
      "https://api.test/v1/organizations/org_1/projects/prj_1/members/usr_a",
      "https://api.test/v1/organizations/org_1/projects/prj_1/members/usr_a",
    ]);
  });
});

describe("groups (KT-4)", () => {
  it("reads and changes groups, their people and their teamspace roles", async () => {
    const { fetch, calls } = sequence(Array.from({ length: 9 }, () => page({ groups: [] })));
    const c = client(fetch).groups;
    await c.list("org_1");
    await c.get("org_1", "grp_1");
    await c.create("org_1", { name: "Design" });
    await c.update("org_1", "grp_1", { name: "Product" });
    await c.delete("org_1", "grp_1");
    await c.addMember("org_1", "grp_1", "usr_a");
    await c.removeMember("org_1", "grp_1", "usr_a");
    await c.setInTeamspace("org_1", "prj_1", "grp_1", { role: "project_viewer" });
    await c.removeFromTeamspace("org_1", "prj_1", "grp_1");
    const base = "https://api.test/v1/organizations/org_1";
    expect(calls.map((x) => x.url)).toEqual([
      `${base}/groups`, `${base}/groups/grp_1`, `${base}/groups`, `${base}/groups/grp_1`, `${base}/groups/grp_1`,
      `${base}/groups/grp_1/members/usr_a`, `${base}/groups/grp_1/members/usr_a`,
      `${base}/projects/prj_1/groups/grp_1`, `${base}/projects/prj_1/groups/grp_1`,
    ]);
    expect(calls[7]!.body).toEqual({ role: "project_viewer" });
  });
});
