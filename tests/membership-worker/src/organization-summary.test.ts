// KS-7: membership-worker's internal summary route — a workspace's name and
// slug, to pages-worker only.

import { handleOrganizationSummary } from "@membership-worker/handlers/organization-summary";
import type { Env } from "@membership-worker/env";
import type { MembershipResult, Organization } from "@saas/db/membership";

const env = { ENVIRONMENT: "test" } as Env;
const ORG_HEX = "2f65ddde-1f5b-4e93-8c0b-80e030e31229";
const ORG_PUB = "org_2f65ddde1f5b4e938c0b80e030e31229";

function req(caller: string | null): Request {
  return new Request(`https://m/v1/internal/membership/organizations/${ORG_PUB}/summary`, {
    headers: caller ? { "x-internal-caller": caller } : {},
  });
}
const found = {
  repo: {
    getOrganizationById: async (): Promise<MembershipResult<Organization>> => ({
      ok: true,
      value: { id: ORG_HEX, name: "Acme", slug: "acme", slugLower: "acme", status: "active", parentOrgId: null, createdAt: new Date(), updatedAt: new Date() },
    }),
  },
};

describe("GET /v1/internal/membership/organizations/{org}/summary", () => {
  it("answers pages-worker with the name and slug only", async () => {
    const res = await handleOrganizationSummary(req("pages-worker"), env, "req", ORG_PUB, found);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toEqual({ organization: { id: ORG_PUB, name: "Acme", slug: "acme" } });
  });
  it("answers anyone else 404", async () => {
    expect((await handleOrganizationSummary(req(null), env, "req", ORG_PUB, found)).status).toBe(404);
    expect((await handleOrganizationSummary(req("api-edge"), env, "req", ORG_PUB, found)).status).toBe(404);
  });
  it("404 for an unknown or malformed org", async () => {
    const missing = { repo: { getOrganizationById: async (): Promise<MembershipResult<Organization>> => ({ ok: false, error: { kind: "not_found" } }) } };
    expect((await handleOrganizationSummary(req("pages-worker"), env, "req", ORG_PUB, missing)).status).toBe(404);
    expect((await handleOrganizationSummary(req("pages-worker"), env, "req", "nope", found)).status).toBe(404);
  });
});
