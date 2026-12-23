import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { handleCreateOrganization } from "@membership-worker/handlers/create-organization";
import { isSoloMode } from "@membership-worker/solo-mode";
import { decideOrgCreationGate } from "@membership-worker/billing-client";
import type { Env } from "@membership-worker/env";
import { route, type ActorContext } from "@membership-worker/router";
import { BUILDER, OWNER, createWorld, sp, type Json, type World } from "./harness";
import type { CheckBillingEntitlementResponse } from "@saas/contracts/billing";
import type {
  Organization,
  MembershipResult,
  BootstrapOrganizationInput,
  RoleAssignment,
} from "@saas/db/membership";

const ACTOR: ActorContext = { subjectId: "usr_1", subjectType: "user" };
const env = { ENVIRONMENT: "test" } as Env;

function allowed(
  key: string,
  valueType: "boolean" | "quantity",
  limitValue: number | null,
): CheckBillingEntitlementResponse {
  return { allowed: true, orgId: "org_x", entitlementKey: key, valueType, limitValue, source: "plan", subscriptionId: null };
}
function denied(key: string, reason: "disabled" | "not_configured"): CheckBillingEntitlementResponse {
  return { allowed: false, orgId: "org_x", entitlementKey: key, reason };
}

const MULTI = "feature.multi_org";
const LIMIT = "limit.organizations";

describe("who creates a workspace", () => {
  let world: World;
  beforeEach(() => {
    world = createWorld();
    world.join(OWNER, "owner");
  });
  afterEach(() => world.close());

  const create = async (subjectId: string, subjectType: string) => {
    const response = await route(
      new Request("https://membership.internal/v1/organizations", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-subject-id": subjectId, "x-actor-subject-type": subjectType },
        body: JSON.stringify({ name: "Acme" }),
      }),
      world.env,
    );
    return { status: response.status, body: (await response.json()) as Json };
  };
  const workspaces = () => Number(world.rows(`SELECT COUNT(*) AS n FROM membership_organizations`)[0]!.n);

  it("a signed-in person does, and owns it", async () => {
    const before = workspaces();
    const res = await create(BUILDER, "user");
    expect([res.status, res.body.data.organization.role]).toEqual([201, "owner"]);
    expect(workspaces()).toBe(before + 1);
  });

  it.each([
    ["an API key", sp(1), "service_principal"],
    ["an agent", "agc_1", "agent"],
    ["a workflow", "wf_1", "workflow"],
    ["the system", "system", "system"],
    ["a directory", "scim_1", "scim"],
  ])("%s does not", async (_who, subjectId, subjectType) => {
    world.rows(`DELETE FROM membership_role_assignments WHERE subject_id = ?`, subjectId);
    if (subjectType === "service_principal") world.join(subjectId, "owner");
    const before = workspaces();
    const res = await create(subjectId, subjectType);
    expect([res.status, res.body.error?.code]).toEqual([403, "forbidden"]);
    expect(workspaces()).toBe(before);
  });
});

describe("decideOrgCreationGate", () => {
  it("denies when multi_org is disabled", () => {
    const g = decideOrgCreationGate(denied(MULTI, "disabled"), allowed(LIMIT, "quantity", 1), 1);
    expect(g).toMatchObject({ kind: "deny", reason: "disabled" });
  });
  it("denies when multi_org is not configured", () => {
    const g = decideOrgCreationGate(denied(MULTI, "not_configured"), allowed(LIMIT, "quantity", 1), 1);
    expect(g).toMatchObject({ kind: "deny", reason: "not_configured" });
  });
  it("allows when enabled and unlimited", () => {
    const g = decideOrgCreationGate(allowed(MULTI, "boolean", null), allowed(LIMIT, "quantity", null), 99);
    expect(g.kind).toBe("allow");
  });
  it("allows when under the org limit", () => {
    const g = decideOrgCreationGate(allowed(MULTI, "boolean", null), allowed(LIMIT, "quantity", 5), 1);
    expect(g.kind).toBe("allow");
  });
  it("denies limit_reached at/over the org limit", () => {
    const g = decideOrgCreationGate(allowed(MULTI, "boolean", null), allowed(LIMIT, "quantity", 5), 5);
    expect(g).toMatchObject({ kind: "deny", reason: "limit_reached" });
  });
  it("denies malformed when the limit is not a quantity", () => {
    const g = decideOrgCreationGate(allowed(MULTI, "boolean", null), allowed(LIMIT, "boolean", null), 1);
    expect(g).toMatchObject({ kind: "deny", reason: "malformed_limit" });
  });
});

function org(id: string, createdAt: string): Organization {
  return {
    id,
    name: "Acme",
    slug: "acme",
    slugLower: "acme",
    status: "active",
    parentOrgId: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
  };
}

function makeDeps(opts: {
  existing: Organization[];
  entitlements: Record<string, CheckBillingEntitlementResponse>;
}) {
  return {
    repo: {
      bootstrapOrganization: async () => ({
        ok: true as const,
        value: {
          org: org("00000000-0000-0000-0000-0000000000aa", "2026-06-01T00:00:00Z"),
          member: { id: "m", orgId: "o", subjectId: "usr_1", subjectType: "user", status: "active", createdAt: new Date(), updatedAt: new Date() },
          roleAssignment: { id: "r", orgId: "o", subjectId: "usr_1", subjectType: "user", role: "owner", scopeKind: "organization", scopeRef: null, createdAt: new Date(), revokedAt: null },
        },
      }),
    },
    listOrgsForSubject: async (): Promise<MembershipResult<Organization[]>> => ({ ok: true, value: opts.existing }),
    checkEntitlement: async (_b: Fetcher, _o: string, key: string) => ({
      kind: "decision" as const,
      decision: opts.entitlements[key]!,
    }),
  };
}

function req(): Request {
  return new Request("https://membership/v1/organizations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "New Org", slug: "new-org" }),
  });
}

describe("handleCreateOrganization — MO2 additional-org gate", () => {
  it("allows the first/bootstrap org (no existing orgs)", async () => {
    const deps = makeDeps({ existing: [], entitlements: {} });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
  });

  it("blocks a second org on a non-multi-org plan with 412 (disabled)", async () => {
    const deps = makeDeps({
      existing: [org("00000000-0000-0000-0000-0000000000a1", "2026-01-01T00:00:00Z")],
      entitlements: { [MULTI]: denied(MULTI, "disabled"), [LIMIT]: allowed(LIMIT, "quantity", 1) },
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(412);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("precondition_failed");
    expect(JSON.stringify(body)).toContain("disabled");
  });

  it("allows an additional org on a multi-org plan under the limit", async () => {
    const deps = makeDeps({
      existing: [org("00000000-0000-0000-0000-0000000000a1", "2026-01-01T00:00:00Z")],
      entitlements: { [MULTI]: allowed(MULTI, "boolean", null), [LIMIT]: allowed(LIMIT, "quantity", 5) },
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
  });

  it("blocks at the org limit with 412 (limit_reached)", async () => {
    const existing = Array.from({ length: 5 }, (_, i) =>
      org(`00000000-0000-0000-0000-00000000000${i}`, `2026-0${i + 1}-01T00:00:00Z`),
    );
    const deps = makeDeps({
      existing,
      entitlements: { [MULTI]: allowed(MULTI, "boolean", null), [LIMIT]: allowed(LIMIT, "quantity", 5) },
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(412);
    expect(JSON.stringify(await res.json())).toContain("limit_reached");
  });

  // M0 / Solo profile: the account is capped at its one personal org. The
  // BOOTSTRAP org must stay creatable — that is what login-time
  // auto-provisioning (and the console's onboarding fallback when it didn't
  // land) uses; blanket-blocking the verb at the edge stranded those accounts.
  describe("with SOLO_MODE on", () => {
    const soloEnv = { ENVIRONMENT: "test", SOLO_MODE: "true" } as Env;

    it("still allows the first/bootstrap org", async () => {
      const deps = makeDeps({ existing: [], entitlements: {} });
      const res = await handleCreateOrganization(req(), soloEnv, "req_t", ACTOR, deps);
      expect(res.status).toBe(201);
    });

    it("blocks a second org with 403 even on a multi-org plan", async () => {
      const deps = makeDeps({
        existing: [org("00000000-0000-0000-0000-0000000000a1", "2026-01-01T00:00:00Z")],
        entitlements: { [MULTI]: allowed(MULTI, "boolean", null), [LIMIT]: allowed(LIMIT, "quantity", 5) },
      });
      const res = await handleCreateOrganization(req(), soloEnv, "req_t", ACTOR, deps);
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe("forbidden");
      expect(JSON.stringify(body)).toContain("solo_profile");
    });
  });

  it("links an allowed additional org as a child and fans out the parent plan (MO3)", async () => {
    const PARENT_HEX = "00000000-0000-0000-0000-0000000000a1";
    let capturedParentOrgId: string | null | undefined;
    const fanOutCalls: Array<{ parent: string; child: string }> = [];
    const deps = {
      repo: {
        bootstrapOrganization: async (input: BootstrapOrganizationInput) => {
          capturedParentOrgId = input.org.parentOrgId;
          return {
            ok: true as const,
            value: {
              org: org("00000000-0000-0000-0000-0000000000bb", "2026-06-01T00:00:00Z"),
              member: { id: "m", orgId: "o", subjectId: "usr_1", subjectType: "user", status: "active", createdAt: new Date(), updatedAt: new Date() },
              roleAssignment: { id: "r", orgId: "o", subjectId: "usr_1", subjectType: "user", role: "owner", scopeKind: "organization", scopeRef: null, createdAt: new Date(), revokedAt: null },
            },
          };
        },
      },
      listOrgsForSubject: async () => ({ ok: true as const, value: [org(PARENT_HEX, "2026-01-01T00:00:00Z")] }),
      checkEntitlement: async (_b: Fetcher, _o: string, key: string) => ({
        kind: "decision" as const,
        decision: key === MULTI ? allowed(MULTI, "boolean", null) : allowed(LIMIT, "quantity", 5),
      }),
      fanOut: async (parent: string, child: string) => {
        fanOutCalls.push({ parent, child });
        return { kind: "ok" as const };
      },
    };
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
    expect(capturedParentOrgId).toBe(PARENT_HEX);
    expect(fanOutCalls).toHaveLength(1);
    expect(fanOutCalls[0]!.parent).toBe("org_000000000000000000000000000000a1");
    expect(fanOutCalls[0]!.child).toBe("org_000000000000000000000000000000bb");
  });
});

// KP-2: with members and invitations on, a user is often a member of someone
// else's workspace. "The account" the gate reasons about is the organizations
// the actor OWNS; a membership in another tenant must not be read as theirs.
describe("handleCreateOrganization — the account is the orgs the actor owns", () => {
  const THEIRS = "00000000-0000-0000-0000-0000000000a1"; // older, somebody else's
  const MINE = "00000000-0000-0000-0000-0000000000b2"; // newer, the actor's own

  function role(orgId: string, name: string, over: Partial<RoleAssignment> = {}): RoleAssignment {
    return {
      id: `ra_${orgId}_${name}`,
      orgId,
      subjectId: ACTOR.subjectId,
      subjectType: "user",
      role: name,
      scopeKind: "organization",
      scopeRef: null,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      revokedAt: null,
      ...over,
    };
  }

  function makeOwnershipDeps(opts: {
    existing: Organization[];
    roles: Record<string, RoleAssignment[]> | "error";
    multiOrg?: CheckBillingEntitlementResponse;
    limit?: number;
  }) {
    const seen = {
      parentOrgId: undefined as string | null | undefined,
      entitlementOrgs: [] as string[],
      roleLookups: [] as string[],
      assignedPlanTo: [] as string[],
      fannedOutFrom: [] as string[],
    };
    const deps = {
      repo: {
        bootstrapOrganization: async (input: BootstrapOrganizationInput) => {
          seen.parentOrgId = input.org.parentOrgId;
          return {
            ok: true as const,
            value: {
              org: org("00000000-0000-0000-0000-0000000000cc", "2026-06-01T00:00:00Z"),
              member: { id: "m", orgId: "o", subjectId: "usr_1", subjectType: "user", status: "active", createdAt: new Date(), updatedAt: new Date() },
              roleAssignment: role("o", "owner"),
            },
          };
        },
      },
      listOrgsForSubject: async (): Promise<MembershipResult<Organization[]>> => ({ ok: true, value: opts.existing }),
      listRolesForSubject: async (orgId: string, subjectId: string): Promise<MembershipResult<RoleAssignment[]>> => {
        seen.roleLookups.push(`${orgId}:${subjectId}`);
        if (opts.roles === "error") return { ok: false, error: { kind: "internal", message: "db down" } };
        return { ok: true, value: opts.roles[orgId] ?? [] };
      },
      checkEntitlement: async (_b: Fetcher, orgId: string, key: string) => {
        seen.entitlementOrgs.push(orgId);
        return {
          kind: "decision" as const,
          decision:
            key === MULTI
              ? (opts.multiOrg ?? allowed(MULTI, "boolean", null))
              : allowed(LIMIT, "quantity", opts.limit ?? 3),
        };
      },
      assignPlan: async (orgId: string) => {
        seen.assignedPlanTo.push(orgId);
        return { kind: "ok" as const };
      },
      fanOut: async (parent: string) => {
        seen.fannedOutFrom.push(parent);
        return { kind: "ok" as const };
      },
    };
    return { deps, seen };
  }

  it("a member of someone else's workspace who owns none creates a standalone first org", async () => {
    const { deps, seen } = makeOwnershipDeps({
      existing: [org(THEIRS, "2026-01-01T00:00:00Z")],
      roles: { [THEIRS]: [role(THEIRS, "builder")] },
      // Were the other tenant's plan consulted, this would be a 412.
      multiOrg: denied(MULTI, "disabled"),
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
    expect(seen.roleLookups).toEqual([`${THEIRS}:usr_1`]);
    expect(seen.entitlementOrgs).toEqual([]); // nobody's plan was read
    expect(seen.parentOrgId).toBeNull(); // not a child of the other tenant
    expect(seen.fannedOutFrom).toEqual([]);
    expect(seen.assignedPlanTo).toEqual(["org_000000000000000000000000000000cc"]); // free, its own
  });

  it("the billing parent is the actor's own org, not an older org they only belong to", async () => {
    const { deps, seen } = makeOwnershipDeps({
      existing: [org(THEIRS, "2026-01-01T00:00:00Z"), org(MINE, "2026-03-01T00:00:00Z")],
      roles: { [THEIRS]: [role(THEIRS, "admin")], [MINE]: [role(MINE, "owner")] },
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
    expect(seen.parentOrgId).toBe(MINE);
    expect(new Set(seen.entitlementOrgs)).toEqual(new Set(["org_000000000000000000000000000000b2"]));
    expect(seen.fannedOutFrom).toEqual(["org_000000000000000000000000000000b2"]);
  });

  it("memberships in other tenants do not spend the actor's limit.organizations", async () => {
    // Belongs to three orgs, owns one; the plan allows two.
    const others = ["a1", "a3", "a4"].map((n) => `00000000-0000-0000-0000-0000000000${n}`);
    const { deps } = makeOwnershipDeps({
      existing: [...others.map((id) => org(id, "2026-01-01T00:00:00Z")), org(MINE, "2026-03-01T00:00:00Z")],
      roles: { [MINE]: [role(MINE, "owner")], ...Object.fromEntries(others.map((id) => [id, [role(id, "viewer")]])) },
      limit: 2,
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201);
  });

  it("still blocks at the limit when the actor owns that many", async () => {
    const mine2 = "00000000-0000-0000-0000-0000000000b3";
    const { deps } = makeOwnershipDeps({
      existing: [org(MINE, "2026-03-01T00:00:00Z"), org(mine2, "2026-04-01T00:00:00Z")],
      roles: { [MINE]: [role(MINE, "owner")], [mine2]: [role(mine2, "owner")] },
      limit: 2,
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(412);
    expect(JSON.stringify(await res.json())).toContain("limit_reached");
  });

  it("only an active, organization-wide owner role counts as owning", async () => {
    const { deps, seen } = makeOwnershipDeps({
      existing: [org(THEIRS, "2026-01-01T00:00:00Z"), org(MINE, "2026-03-01T00:00:00Z")],
      roles: {
        [THEIRS]: [role(THEIRS, "owner", { revokedAt: new Date("2026-02-01T00:00:00Z") })],
        [MINE]: [role(MINE, "owner", { scopeKind: "project", scopeRef: "prj" })],
      },
      multiOrg: denied(MULTI, "disabled"),
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(201); // owns neither → a first org
    expect(seen.parentOrgId).toBeNull();
  });

  it("fails closed (503) when the roles cannot be read", async () => {
    const { deps, seen } = makeOwnershipDeps({
      existing: [org(MINE, "2026-03-01T00:00:00Z")],
      roles: "error",
    });
    const res = await handleCreateOrganization(req(), env, "req_t", ACTOR, deps);
    expect(res.status).toBe(503);
    expect(seen.parentOrgId).toBeUndefined(); // nothing was created
  });
});

// ── What ships: the committed template every environment is rendered from ──

describe("shipped wrangler.template.jsonc (KP-2: Keeper is not a Solo product)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = readFileSync(
    resolve(here, "../../../apps/membership-worker/wrangler.template.jsonc"),
    "utf8",
  );
  // The template only carries whole-line comments.
  const template = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as {
    vars: Record<string, string>;
    env: Record<string, { vars: Record<string, string> }>;
  };
  const blocks: Array<[string, Record<string, string>]> = [
    ["top-level (local)", template.vars],
    ...Object.entries(template.env).map(([name, block]): [string, Record<string, string>] => [
      name,
      block.vars,
    ]),
  ];

  it("covers local, dev, stage and prod", () => {
    expect(blocks.map(([name]) => name)).toEqual(["top-level (local)", "dev", "stage", "prod"]);
  });

  it.each(blocks)('%s: SOLO_MODE is "false"', (_name, vars) => {
    expect(vars.SOLO_MODE).toBe("false");
    expect(isSoloMode(vars as unknown as Env)).toBe(false);
  });

  it("with the shipped stage vars a second workspace is the plan's call, not a 403", async () => {
    const shipped = { ...template.env.stage!.vars } as unknown as Env;
    const second = makeDeps({
      existing: [org("00000000-0000-0000-0000-0000000000a1", "2026-01-01T00:00:00Z")],
      entitlements: { [MULTI]: allowed(MULTI, "boolean", null), [LIMIT]: allowed(LIMIT, "quantity", 3) },
    });
    const res = await handleCreateOrganization(req(), shipped, "req_t", ACTOR, second);
    expect(res.status).toBe(201);
  });
});
