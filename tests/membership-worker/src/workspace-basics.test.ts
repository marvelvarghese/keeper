/// <reference types="@cloudflare/workers-types" />
/**
 * KP-6 — the workspace basics: rename an organization, tell the caller their
 * role, let every member list members, and say what an invitation link is for.
 *
 * Authorization here runs the REAL policy engine behind the policy-worker
 * binding (not an allow/deny stub), so "a viewer may list members and may not
 * rename" is asserted against the rules that ship.
 */
import crypto from "node:crypto";
import { authorize } from "../../../packages/policy-engine/src/index";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import type {
  Organization,
  OrganizationInvitation,
  OrganizationMember,
  RoleAssignment,
} from "@saas/db/membership";
import type { AppendEventWithAuditInput } from "@saas/db/events";
import type { Env } from "@membership-worker/env";
import { route } from "@membership-worker/router";
import { organizationRoleOf } from "@membership-worker/organization-role";
import { buildInviteUrl, maskEmail, parseAppOrigin } from "@membership-worker/invite-link";
import { createOrganizationService } from "@membership-worker/services/organization";
import { handleCreateOrganization } from "@membership-worker/handlers/create-organization";
import { handleListOrganizations } from "@membership-worker/handlers/list-organizations";
import { handleListMembers } from "@membership-worker/handlers/list-members";
import { handleUpdateOrganization, RENAME_ACTION } from "@membership-worker/handlers/update-organization";
import { handlePreviewInvitation } from "@membership-worker/handlers/preview-invitation";
import { handleUpdateMemberRole } from "@membership-worker/handlers/update-member-role";
import { handleRemoveMember } from "@membership-worker/handlers/remove-member";
import { handleCreateInvitation } from "@membership-worker/handlers/create-invitation";

if (!(globalThis as Record<string, unknown>).crypto) {
  (globalThis as Record<string, unknown>).crypto = crypto;
}

const ORG = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ORG_PUBLIC = `org_${ORG.replace(/-/g, "")}`;
const OTHER_ORG = "11111111-2222-4333-8444-555555555555";
const OTHER_ORG_PUBLIC = `org_${OTHER_ORG.replace(/-/g, "")}`;
const NOW = new Date("2026-01-15T10:00:00.000Z");
const LATER = new Date("2026-01-16T10:00:00.000Z");

type Json = {
  data: {
    organization: { id: string; name: string; slug: string; role: string | null; createdAt: string; status?: string };
    organizations: Array<{ id: string; name: string; slug: string; role: string | null }>;
    membership: { role: string; joinedAt: string } | null;
    members: Array<{ id: string; subjectId: string; roles: Array<{ role: string }> }>;
    invitation: {
      organizationId: string;
      organizationName: string;
      emailHint: string;
      emailMatches: boolean;
      status: string;
    };
  };
  error: { code: string; message: string; details: { fields: Record<string, string[]> } };
  meta: { requestId: string; cursor: string | null };
};

/** A policy-worker binding that evaluates the engine the fleet deploys. */
function realPolicy(seen?: AuthorizationRequest[]): Fetcher {
  return {
    fetch: async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as AuthorizationRequest;
      seen?.push(body);
      return Response.json({ data: authorize(body), meta: { requestId: "req_test", cursor: null } });
    },
  } as unknown as Fetcher;
}

function env(policy: Fetcher = realPolicy()): Env {
  return { POLICY_WORKER: policy, ENVIRONMENT: "test", DEBUG_DELIVERY: "false" };
}

function role(subjectId: string, roleName: string, orgId = ORG, extra: Partial<RoleAssignment> = {}): RoleAssignment {
  return {
    id: crypto.randomUUID(),
    orgId,
    subjectId,
    subjectType: "user",
    role: roleName,
    scopeKind: "organization",
    scopeRef: null,
    createdAt: NOW,
    revokedAt: null,
    ...extra,
  };
}

function member(subjectId: string, orgId = ORG, createdAt = NOW): OrganizationMember {
  return { id: crypto.randomUUID(), orgId, subjectId, subjectType: "user", status: "active", createdAt, updatedAt: createdAt };
}

function org(id = ORG, name = "Acme", slug = "acme"): Organization {
  return { id, name, slug, slugLower: slug, status: "active", parentOrgId: null, createdAt: NOW, updatedAt: NOW };
}

/** A small in-memory membership store: only what these handlers read and write. */
function store(seed: {
  orgs?: Organization[];
  members?: OrganizationMember[];
  roles?: RoleAssignment[];
  invitations?: Array<OrganizationInvitation & { tokenHash: string }>;
}) {
  const orgs = new Map((seed.orgs ?? [org()]).map((o) => [o.id, o]));
  const members = seed.members ?? [];
  const roles = seed.roles ?? [];
  const invitations = seed.invitations ?? [];
  const events: AppendEventWithAuditInput[] = [];
  const renames: Array<{ orgId: string; name: string }> = [];

  const repo = {
    async listRoleAssignments(orgId: string, subjectId: string) {
      return {
        ok: true as const,
        value: roles.filter((r) => r.orgId === orgId && r.subjectId === subjectId && !r.revokedAt),
      };
    },
    async listRoleAssignmentsForSubjects(orgId: string, subjectIds: string[]) {
      const map = new Map<string, RoleAssignment[]>();
      for (const id of subjectIds) {
        map.set(id, roles.filter((r) => r.orgId === orgId && r.subjectId === id && !r.revokedAt));
      }
      return { ok: true as const, value: map };
    },
    async listOrganizationRolesForSubject(subjectId: string, orgIds: string[]) {
      const map = new Map<string, RoleAssignment[]>();
      for (const id of orgIds) {
        map.set(
          id,
          roles.filter((r) => r.orgId === id && r.subjectId === subjectId && r.scopeKind === "organization" && !r.revokedAt),
        );
      }
      return { ok: true as const, value: map };
    },
    async getOrganizationById(id: string) {
      const found = orgs.get(id);
      return found ? { ok: true as const, value: found } : { ok: false as const, error: { kind: "not_found" as const } };
    },
    async updateOrganizationName(orgId: string, name: string, updatedAt: Date) {
      const found = orgs.get(orgId);
      if (!found) return { ok: false as const, error: { kind: "not_found" as const } };
      const next = { ...found, name, updatedAt };
      orgs.set(orgId, next);
      renames.push({ orgId, name });
      return { ok: true as const, value: next };
    },
    async getActiveMemberBySubject(orgId: string, subjectId: string) {
      const found = members.find((m) => m.orgId === orgId && m.subjectId === subjectId && m.status === "active");
      return found ? { ok: true as const, value: found } : { ok: false as const, error: { kind: "not_found" as const } };
    },
    async listMembersPaged(orgId: string) {
      return {
        ok: true as const,
        value: { items: members.filter((m) => m.orgId === orgId && m.status === "active"), nextCursor: null },
      };
    },
    async listOrganizationsForSubjectPaged(subjectId: string) {
      const mine = members.filter((m) => m.subjectId === subjectId && m.status === "active").map((m) => orgs.get(m.orgId)!);
      return { ok: true as const, value: { items: mine, nextCursor: null } };
    },
    async findInvitationByTokenHash(tokenHash: string) {
      const found = invitations.find((i) => i.tokenHash === tokenHash);
      if (!found) return { ok: false as const, error: { kind: "not_found" as const } };
      const invitation: Partial<typeof found> = { ...found };
      delete invitation.tokenHash;
      return { ok: true as const, value: invitation as OrganizationInvitation };
    },
  };

  const eventsRepo = {
    async appendEventWithAudit(input: AppendEventWithAuditInput) {
      events.push(input);
      return { ok: true as const, value: {} as never };
    },
  };

  return { repo, eventsRepo, events, renames, orgs };
}

const owner = { subjectId: "usr_owner", subjectType: "user" };
const admin = { subjectId: "usr_admin", subjectType: "user" };
const builder = { subjectId: "usr_builder", subjectType: "user" };
const viewer = { subjectId: "usr_viewer", subjectType: "user" };
const billing = { subjectId: "usr_billing", subjectType: "user" };
const stranger = { subjectId: "usr_stranger", subjectType: "user" };

function team() {
  return store({
    members: [
      member("usr_owner"),
      member("usr_admin"),
      member("usr_builder"),
      member("usr_viewer"),
      member("usr_billing"),
    ],
    roles: [
      role("usr_owner", "owner"),
      role("usr_admin", "admin"),
      role("usr_builder", "builder"),
      role("usr_viewer", "viewer"),
      role("usr_billing", "billing_admin"),
    ],
  });
}

function patch(body: unknown): Request {
  return new Request(`https://membership.internal/v1/organizations/${ORG_PUBLIC}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

// ── The caller's role ───────────────────────────────────────────────────────

describe("organizationRoleOf", () => {
  it("is the one organization-wide role held", () => {
    expect(organizationRoleOf([role("u", "viewer")])).toBe("viewer");
  });

  it("is the highest when several are held", () => {
    expect(organizationRoleOf([role("u", "viewer"), role("u", "admin"), role("u", "builder")])).toBe("admin");
    expect(organizationRoleOf([role("u", "billing_admin"), role("u", "viewer")])).toBe("viewer");
    expect(organizationRoleOf([role("u", "admin"), role("u", "owner")])).toBe("owner");
  });

  it("ignores project-scoped and revoked assignments", () => {
    expect(
      organizationRoleOf([
        role("u", "project_admin", ORG, { scopeKind: "project", scopeRef: "prj_1" }),
        role("u", "owner", ORG, { revokedAt: NOW }),
      ]),
    ).toBeNull();
    expect(organizationRoleOf([])).toBeNull();
  });

  it("returns a role it does not know rather than hiding it", () => {
    expect(organizationRoleOf([role("u", "custom")])).toBe("custom");
  });
});

describe("GET /v1/organizations/{org} carries the caller's role", () => {
  const allow = async () => ({ allow: true });

  it("returns role on the organization and membership in the shape POST returns", async () => {
    const s = store({ members: [member("usr_viewer", ORG, LATER)], roles: [role("usr_viewer", "viewer")] });
    const service = createOrganizationService({ repo: s.repo, now: () => NOW });
    const result = await service.getOrganization(viewer, ORG as never, allow);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.organization).toEqual({
      id: ORG_PUBLIC,
      name: "Acme",
      slug: "acme",
      createdAt: NOW.toISOString(),
      role: "viewer",
    });
    expect(result.value.membership).toEqual({ role: "viewer", joinedAt: LATER.toISOString() });
  });

  it("returns a null role and membership for a caller with no organization-wide role", async () => {
    const s = store({
      members: [member("usr_p")],
      roles: [role("usr_p", "project_viewer", ORG, { scopeKind: "project", scopeRef: "prj_1" })],
    });
    const service = createOrganizationService({ repo: s.repo, now: () => NOW });
    const result = await service.getOrganization({ subjectId: "usr_p", subjectType: "user" }, ORG as never, allow);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.organization.role).toBeNull();
    expect(result.value.membership).toBeNull();
  });

  it("returns the role with a null membership when there is no member row", async () => {
    const s = store({ members: [], roles: [role("sp_1", "admin")] });
    const service = createOrganizationService({ repo: s.repo, now: () => NOW });
    const result = await service.getOrganization({ subjectId: "sp_1", subjectType: "service_principal" }, ORG as never, allow);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.organization.role).toBe("admin");
    expect(result.value.membership).toBeNull();
  });

  it("still answers 404 to a caller policy denies, with no role in it", async () => {
    const s = team();
    const service = createOrganizationService({ repo: s.repo, now: () => NOW });
    const result = await service.getOrganization(stranger, ORG as never, async () => ({ allow: false }));
    expect(result).toEqual({ ok: false, code: "not_found", message: "Organization not found", status: 404 });
  });
});

describe("GET /v1/organizations carries the caller's role in each", () => {
  it("returns each organization with the caller's own role there", async () => {
    const s = store({
      orgs: [org(), org(OTHER_ORG, "Beta", "beta")],
      members: [member("usr_x"), member("usr_x", OTHER_ORG), member("usr_y")],
      roles: [role("usr_x", "viewer"), role("usr_x", "owner", OTHER_ORG), role("usr_y", "owner")],
    });
    const res = await handleListOrganizations(
      env(),
      "req_test",
      { subjectId: "usr_x", subjectType: "user" },
      new URL("https://membership.internal/v1/organizations"),
      { repo: s.repo },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.organizations.map((o) => [o.id, o.role])).toEqual([
      [ORG_PUBLIC, "viewer"],
      [OTHER_ORG_PUBLIC, "owner"],
    ]);
  });

  it("returns role null where the caller holds only a project role", async () => {
    const s = store({
      members: [member("usr_p")],
      roles: [role("usr_p", "project_builder", ORG, { scopeKind: "project", scopeRef: "prj_1" })],
    });
    const res = await handleListOrganizations(
      env(),
      "req_test",
      { subjectId: "usr_p", subjectType: "user" },
      new URL("https://membership.internal/v1/organizations"),
      { repo: s.repo },
    );
    const json = (await res.json()) as Json;
    expect(json.data.organizations).toHaveLength(1);
    expect(json.data.organizations[0]!.role).toBeNull();
  });

  it("answers 500, not a list without roles, when the roles cannot be read", async () => {
    const s = team();
    const res = await handleListOrganizations(
      env(),
      "req_test",
      owner,
      new URL("https://membership.internal/v1/organizations"),
      {
        repo: {
          ...s.repo,
          listOrganizationRolesForSubject: async () => ({ ok: false as const, error: { kind: "internal" as const, message: "x" } }),
        },
      },
    );
    expect(res.status).toBe(500);
  });
});

describe("POST /v1/organizations returns the creator's role on the organization too", () => {
  it("says owner in both places", async () => {
    const res = await handleCreateOrganization(
      new Request("https://membership.internal/v1/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Acme" }),
      }),
      env(),
      "req_test",
      owner,
      {
        repo: {
          async bootstrapOrganization(input) {
            return {
              ok: true as const,
              value: {
                org: { ...input.org, status: "active", parentOrgId: null, updatedAt: input.org.createdAt },
                member: { ...input.member, status: "active", updatedAt: input.member.createdAt },
                roleAssignment: { ...input.roleAssignment, scopeRef: null, revokedAt: null },
              },
            };
          },
        },
      },
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as Json;
    expect(json.data.organization.role).toBe("owner");
    expect(json.data.membership?.role).toBe("owner");
  });
});

// ── Rename ──────────────────────────────────────────────────────────────────

describe("PATCH /v1/organizations/{org} renames an organization", () => {
  it("lets an owner rename, keeps the slug, and records organization.renamed", async () => {
    const s = team();
    const seen: AuthorizationRequest[] = [];
    const res = await handleUpdateOrganization(patch({ name: "Acme & Sons" }), env(realPolicy(seen)), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
      now: () => LATER,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.organization).toEqual({
      id: ORG_PUBLIC,
      name: "Acme & Sons",
      slug: "acme",
      status: "active",
      createdAt: NOW.toISOString(),
      role: "owner",
    });
    expect(s.orgs.get(ORG)?.name).toBe("Acme & Sons");
    expect(s.orgs.get(ORG)?.slug).toBe("acme");

    expect(seen).toHaveLength(1);
    expect(seen[0]!.action).toBe(RENAME_ACTION);
    expect(seen[0]!.action).toBe("organization.settings.update");
    expect(seen[0]!.resource).toEqual({ kind: "organization", id: ORG, orgId: ORG });

    expect(s.events).toHaveLength(1);
    const { event, audit } = s.events[0]!;
    expect(event.type).toBe("organization.renamed");
    expect(event.source).toBe("membership-worker");
    expect(event.actorId).toBe("usr_owner");
    expect(event.orgId).toBe(ORG);
    expect(event.subjectKind).toBe("organization");
    expect(event.subjectName).toBe("Acme & Sons");
    expect(event.occurredAt).toBe(LATER);
    expect(event.payload).toEqual({ orgId: ORG_PUBLIC, name: "Acme & Sons", previousName: "Acme", slug: "acme" });
    expect(audit.category).toBe("membership");
    expect(audit.description).toBe(`Organization ${ORG_PUBLIC} renamed`);
  });

  it("lets an admin rename", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "New" }), env(), "req_test", admin, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).data.organization.role).toBe("admin");
    expect(s.events).toHaveLength(1);
  });

  it.each([
    ["a builder", builder],
    ["a viewer", viewer],
    ["a billing admin", billing],
    ["somebody who is not a member", stranger],
  ])("tells %s the organization is not found, and changes nothing", async (_who, actor) => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "Mine now" }), env(), "req_test", actor, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(404);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("not_found");
    expect(json.error.message).toBe("Organization not found");
    expect(s.orgs.get(ORG)?.name).toBe("Acme");
    expect(s.renames).toHaveLength(0);
    expect(s.events).toHaveLength(0);
  });

  it("does not let an owner of one organization rename another", async () => {
    const s = store({
      orgs: [org(), org(OTHER_ORG, "Beta", "beta")],
      members: [member("usr_owner")],
      roles: [role("usr_owner", "owner")],
    });
    const res = await handleUpdateOrganization(
      new Request(`https://membership.internal/v1/organizations/${OTHER_ORG_PUBLIC}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Taken" }),
      }),
      env(),
      "req_test",
      owner,
      OTHER_ORG_PUBLIC,
      { repo: s.repo, eventsRepo: s.eventsRepo },
    );
    expect(res.status).toBe(404);
    expect(s.orgs.get(OTHER_ORG)?.name).toBe("Beta");
  });

  it("trims the name", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "  Tidy  " }), env(), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(((await res.json()) as Json).data.organization.name).toBe("Tidy");
  });

  it("accepts a name of exactly 100 characters and of 1", async () => {
    for (const name of ["x", "n".repeat(100)]) {
      const s = team();
      const res = await handleUpdateOrganization(patch({ name }), env(), "req_test", owner, ORG_PUBLIC, {
        repo: s.repo,
        eventsRepo: s.eventsRepo,
      });
      expect(res.status).toBe(200);
    }
  });

  it.each([
    ["empty", { name: "" }],
    ["only spaces", { name: "   " }],
    ["101 characters", { name: "n".repeat(101) }],
    ["not a string", { name: 42 }],
    ["missing", {}],
    ["null", { name: null }],
  ])("refuses a name that is %s with 422 on `name`, before any read", async (_what, body) => {
    const s = team();
    const seen: AuthorizationRequest[] = [];
    const res = await handleUpdateOrganization(patch(body), env(realPolicy(seen)), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(422);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.details.fields.name).toEqual(["Must be between 1 and 100 characters"]);
    expect(seen).toHaveLength(0);
    expect(s.renames).toHaveLength(0);
  });

  it("refuses to change the slug, or anything but the name", async () => {
    const s = team();
    const res = await handleUpdateOrganization(
      patch({ name: "Fine", slug: "new-slug", status: "suspended" }),
      env(),
      "req_test",
      owner,
      ORG_PUBLIC,
      { repo: s.repo, eventsRepo: s.eventsRepo },
    );
    expect(res.status).toBe(422);
    const json = (await res.json()) as Json;
    expect(json.error.details.fields).toEqual({ slug: ["Cannot be changed"], status: ["Cannot be changed"] });
    expect(s.orgs.get(ORG)).toMatchObject({ name: "Acme", slug: "acme", status: "active" });
  });

  it("answers 400 to a body that is not JSON and 422 to one that is not an object", async () => {
    const s = team();
    const bad = await handleUpdateOrganization(patch("{not json"), env(), "req_test", owner, ORG_PUBLIC, { repo: s.repo });
    expect(bad.status).toBe(400);
    const arr = await handleUpdateOrganization(patch(["Acme"]), env(), "req_test", owner, ORG_PUBLIC, { repo: s.repo });
    expect(arr.status).toBe(422);
  });

  it("saves nothing and records nothing when the name is the one it has", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "Acme" }), env(), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).data.organization.name).toBe("Acme");
    expect(s.renames).toHaveLength(0);
    expect(s.events).toHaveLength(0);
  });

  it("still asks policy before answering an unchanged name", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "Acme" }), env(), "req_test", viewer, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(404);
  });

  it("answers 404 for an id that is not an organization id", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "x" }), env(), "req_test", owner, "not-an-org", { repo: s.repo });
    expect(res.status).toBe(404);
  });

  it("fails closed without a policy worker, a database, or a readable policy answer", async () => {
    const s = team();
    const noPolicy = await handleUpdateOrganization(
      patch({ name: "x" }),
      { ENVIRONMENT: "test" },
      "req_test",
      owner,
      ORG_PUBLIC,
      { repo: s.repo },
    );
    expect(noPolicy.status).toBe(503);

    const noDb = await handleUpdateOrganization(patch({ name: "x" }), env(), "req_test", owner, ORG_PUBLIC);
    expect(noDb.status).toBe(503);

    const broken = { fetch: async () => new Response("nope", { status: 500 }) } as unknown as Fetcher;
    const denied = await handleUpdateOrganization(patch({ name: "x" }), env(broken), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
    });
    expect(denied.status).toBe(404);
    expect(s.renames).toHaveLength(0);
  });

  it("answers 500 when the audit event cannot be written", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "x" }), env(), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: {
        async appendEventWithAudit() {
          return { ok: false as const, error: { kind: "internal" as const, message: "down" } };
        },
      },
    });
    expect(res.status).toBe(500);
  });

  it("is routed: PATCH needs an actor, and other methods are refused", async () => {
    const unauth = await route(patch({ name: "x" }), env());
    expect(unauth.status).toBe(401);

    const put = await route(
      new Request(`https://membership.internal/v1/organizations/${ORG_PUBLIC}`, { method: "PUT" }),
      env(),
    );
    expect(put.status).toBe(405);

    // With an actor and no database the handler is reached and says so.
    const routed = await route(
      new Request(`https://membership.internal/v1/organizations/${ORG_PUBLIC}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-actor-subject-id": "usr_owner", "x-actor-subject-type": "user" },
        body: JSON.stringify({ name: "x" }),
      }),
      env(),
    );
    expect(routed.status).toBe(503);
  });
});

// ── Members: everyone reads, owner and admin manage ─────────────────────────

describe("members: every member lists, only owner and admin manage", () => {
  it.each([
    ["an owner", owner],
    ["an admin", admin],
    ["a builder", builder],
    ["a viewer", viewer],
    ["a billing admin", billing],
  ])("lets %s list the members", async (_who, actor) => {
    const s = team();
    const res = await handleListMembers(env(), "req_test", actor, ORG_PUBLIC, undefined, { repo: s.repo });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.members.map((m) => m.subjectId).sort()).toEqual([
      "usr_admin",
      "usr_billing",
      "usr_builder",
      "usr_owner",
      "usr_viewer",
    ]);
  });

  it("tells somebody who is not a member the organization is not found", async () => {
    const s = team();
    const res = await handleListMembers(env(), "req_test", stranger, ORG_PUBLIC, undefined, { repo: s.repo });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("usr_owner");
  });

  it("does not let a member of one organization list another's", async () => {
    const s = store({
      orgs: [org(), org(OTHER_ORG, "Beta", "beta")],
      members: [member("usr_viewer"), member("usr_secret", OTHER_ORG)],
      roles: [role("usr_viewer", "viewer"), role("usr_secret", "owner", OTHER_ORG)],
    });
    const res = await handleListMembers(env(), "req_test", viewer, OTHER_ORG_PUBLIC, undefined, { repo: s.repo });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("usr_secret");
  });

  it.each([
    ["a builder", builder],
    ["a viewer", viewer],
    ["a billing admin", billing],
  ])("still refuses %s a role change, a removal and an invitation", async (_who, actor) => {
    const s = team();
    const memberId = "mem_" + "ab".repeat(16);
    const deny = { listRoleAssignments: s.repo.listRoleAssignments } as never;

    const change = await handleUpdateMemberRole(
      new Request("https://membership.internal/x", { method: "PATCH", body: JSON.stringify({ role: "owner" }) }),
      env(),
      "req_test",
      actor,
      ORG_PUBLIC,
      memberId,
      { repo: deny },
    );
    expect(change.status).toBe(404);

    const remove = await handleRemoveMember(env(), "req_test", actor, ORG_PUBLIC, memberId, { repo: deny });
    expect(remove.status).toBe(404);

    const invite = await handleCreateInvitation(
      new Request("https://membership.internal/x", { method: "POST", body: JSON.stringify({ email: "a@b.co", role: "viewer" }) }),
      env(),
      "req_test",
      actor,
      ORG_PUBLIC,
      { repo: deny },
    );
    expect(invite.status).toBe(404);
  });
});

// ── The invitation link ─────────────────────────────────────────────────────

describe("invite-link helpers", () => {
  it("builds <origin>/invite/<token>", () => {
    expect(buildInviteUrl("https://app.example.com", "ab12")).toBe("https://app.example.com/invite/ab12");
  });

  it("accepts only a bare https origin, or http for a local host", () => {
    expect(parseAppOrigin("https://app.example.com")).toBe("https://app.example.com");
    expect(parseAppOrigin("https://app.example.com:8443")).toBe("https://app.example.com:8443");
    expect(parseAppOrigin("http://localhost:3001")).toBe("http://localhost:3001");
    expect(parseAppOrigin("http://127.0.0.1:3001")).toBe("http://127.0.0.1:3001");
    for (const bad of [
      null,
      undefined,
      "",
      "app.example.com",
      "http://app.example.com",
      "https://app.example.com/",
      "https://app.example.com/x",
      "https://app.example.com?x=1",
      "https://app.example.com#x",
      "https://u:p@app.example.com",
      "HTTPS://APP.EXAMPLE.COM",
      "ftp://app.example.com",
      "https://" + "a".repeat(300) + ".com",
    ]) {
      expect(parseAppOrigin(bad)).toBeNull();
    }
  });

  it("masks an email to its first letter and its domain", () => {
    expect(maskEmail("ada@example.com")).toBe("a***@example.com");
    expect(maskEmail("a@example.com")).toBe("a***@example.com");
    expect(maskEmail("not-an-email")).toBe("***");
    expect(maskEmail("@example.com")).toBe("***");
  });
});

describe("POST /v1/invitations/preview", () => {
  const TOKEN = "ab".repeat(32);
  const HASH = "hash-of-" + TOKEN;
  const hashToken = async (raw: string) => "hash-of-" + raw;
  const invited = { subjectId: "usr_bo", subjectType: "user", email: "Bo@Example.com" };
  const someoneElse = { subjectId: "usr_eve", subjectType: "user", email: "eve@example.com" };

  function invitation(over: Partial<OrganizationInvitation> = {}): OrganizationInvitation & { tokenHash: string } {
    return {
      id: crypto.randomUUID(),
      orgId: ORG,
      email: "bo@example.com",
      emailLower: "bo@example.com",
      role: "builder",
      status: "pending",
      invitedBy: "usr_owner",
      expiresAt: new Date("2026-01-22T10:00:00.000Z"),
      acceptedAt: null,
      revokedAt: null,
      createdAt: NOW,
      tokenHash: HASH,
      ...over,
    };
  }

  function post(body: unknown): Request {
    return new Request("https://membership.internal/v1/invitations/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  async function preview(
    actor: typeof invited,
    inv: (OrganizationInvitation & { tokenHash: string }) | null,
    token: unknown = TOKEN,
  ) {
    const s = store({ invitations: inv ? [inv] : [] });
    const res = await handlePreviewInvitation(post({ token }), env(), "req_test", actor, {
      repo: s.repo,
      hashToken,
      now: () => NOW,
    });
    return { res, text: await res.clone().text() };
  }

  const NOT_FOUND = { error: { code: "not_found", message: "Invitation not found", details: {}, requestId: "req_test" } };

  it("shows the invited person the workspace and that the invitation is theirs", async () => {
    const { res } = await preview(invited, invitation());
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).data).toEqual({
      invitation: {
        organizationId: ORG_PUBLIC,
        organizationName: "Acme",
        emailHint: "b***@example.com",
        emailMatches: true,
        status: "pending",
      },
    });
  });

  it("shows somebody else holding a live link the workspace name and a masked address only", async () => {
    const { res, text } = await preview(someoneElse, invitation());
    expect(res.status).toBe(200);
    const json = JSON.parse(text) as Json;
    expect(json.data.invitation).toEqual({
      organizationId: ORG_PUBLIC,
      organizationName: "Acme",
      emailHint: "b***@example.com",
      emailMatches: false,
      status: "pending",
    });
    // Nothing else about the invitation: not the address, the role, who sent
    // it, its id or its dates.
    expect(Object.keys(json.data)).toEqual(["invitation"]);
    expect(text).not.toContain("bo@example.com");
    expect(text).not.toContain("builder");
    expect(text).not.toContain("usr_owner");
    expect(text).not.toContain("inv_");
    expect(text).not.toContain("2026-01-22");
  });

  it.each([
    ["expired", invitation({ expiresAt: new Date("2026-01-01T00:00:00.000Z") })],
    ["revoked", invitation({ status: "revoked", revokedAt: NOW })],
    ["accepted", invitation({ status: "accepted", acceptedAt: NOW })],
  ])("tells the invited person their invitation is %s", async (status, inv) => {
    const { res } = await preview(invited, inv);
    expect(res.status).toBe(200);
    const json = (await res.json()) as Json;
    expect(json.data.invitation.status).toBe(status);
    expect(json.data.invitation.emailMatches).toBe(true);
    expect(json.data.invitation.organizationName).toBe("Acme");
  });

  it("answers anybody else one and the same 404 for unknown, expired, revoked and accepted", async () => {
    const answers = await Promise.all([
      preview(someoneElse, null),
      preview(someoneElse, invitation({ expiresAt: new Date("2026-01-01T00:00:00.000Z") })),
      preview(someoneElse, invitation({ status: "revoked", revokedAt: NOW })),
      preview(someoneElse, invitation({ status: "accepted", acceptedAt: NOW })),
      // A string that could not be a token, and a real-looking one in the wrong case.
      preview(someoneElse, invitation(), "short"),
      preview(someoneElse, invitation(), TOKEN.toUpperCase()),
    ]);
    for (const { res, text } of answers) {
      expect(res.status).toBe(404);
      expect(JSON.parse(text)).toEqual(NOT_FOUND);
      expect([...res.headers.keys()].sort()).toEqual(["content-type"]);
    }
  });

  it("answers the invited person the same 404 for a token nobody issued", async () => {
    const { res, text } = await preview(invited, null);
    expect(res.status).toBe(404);
    expect(JSON.parse(text)).toEqual(NOT_FOUND);
  });

  it("matches the invited address whatever its case", async () => {
    const { res } = await preview({ ...invited, email: "  BO@EXAMPLE.COM " }, invitation());
    expect(((await res.json()) as Json).data.invitation.emailMatches).toBe(true);
  });

  it("treats an invitation expiring this instant as expired", async () => {
    const { res } = await preview(invited, invitation({ expiresAt: NOW }));
    expect(((await res.json()) as Json).data.invitation.status).toBe("expired");
  });

  it("never echoes the token or its hash", async () => {
    for (const actor of [invited, someoneElse]) {
      const { text } = await preview(actor, invitation());
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(HASH);
    }
  });

  it("looks the invitation up by the token's hash, never the token", async () => {
    const lookups: string[] = [];
    const s = store({ invitations: [invitation()] });
    await handlePreviewInvitation(post({ token: TOKEN }), env(), "req_test", invited, {
      repo: {
        ...s.repo,
        findInvitationByTokenHash: async (hash: string) => {
          lookups.push(hash);
          return s.repo.findInvitationByTokenHash(hash);
        },
      },
      hashToken,
      now: () => NOW,
    });
    expect(lookups).toEqual([HASH]);
  });

  it("validates the body", async () => {
    const s = store({});
    const deps = { repo: s.repo, hashToken, now: () => NOW };
    expect((await handlePreviewInvitation(post("{nope"), env(), "req_test", invited, deps)).status).toBe(400);
    expect((await handlePreviewInvitation(post({}), env(), "req_test", invited, deps)).status).toBe(422);
    expect((await handlePreviewInvitation(post({ token: 7 }), env(), "req_test", invited, deps)).status).toBe(422);
  });

  it("answers 404 when the workspace is gone, and 500 when the store fails", async () => {
    const gone = store({ orgs: [], invitations: [invitation()] });
    const res = await handlePreviewInvitation(post({ token: TOKEN }), env(), "req_test", invited, {
      repo: gone.repo,
      hashToken,
      now: () => NOW,
    });
    expect(res.status).toBe(404);

    const failing = await handlePreviewInvitation(post({ token: TOKEN }), env(), "req_test", invited, {
      repo: {
        findInvitationByTokenHash: async () => ({ ok: false as const, error: { kind: "internal" as const, message: "down" } }),
        getOrganizationById: gone.repo.getOrganizationById,
      },
      hashToken,
      now: () => NOW,
    });
    expect(failing.status).toBe(500);
  });

  it("is routed: it needs a signed-in actor with an email, and only POST", async () => {
    const noActor = await route(post({ token: TOKEN }), env());
    expect(noActor.status).toBe(401);

    const noEmail = await route(
      new Request("https://membership.internal/v1/invitations/preview", {
        method: "POST",
        headers: { "content-type": "application/json", "x-actor-subject-id": "usr_bo", "x-actor-subject-type": "user" },
        body: JSON.stringify({ token: TOKEN }),
      }),
      env(),
    );
    expect(noEmail.status).toBe(401);

    const get = await route(new Request("https://membership.internal/v1/invitations/preview"), env());
    expect(get.status).toBe(405);

    // With an actor and no database the handler is reached and says so.
    const routed = await route(
      new Request("https://membership.internal/v1/invitations/preview", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-subject-id": "usr_bo",
          "x-actor-subject-type": "user",
          "x-actor-email": "bo@example.com",
        },
        body: JSON.stringify({ token: TOKEN }),
      }),
      env(),
    );
    expect(routed.status).toBe(503);
  });
});

// ── One rule for a workspace name, on create and on rename ─────────────────

describe("a workspace name refuses control and bidi characters and collapses whitespace", () => {
  const forbidden: Array<[string, string]> = [
    ["a CR LF header break", "Acme\r\nBcc: victim@example.com"],
    ["a NUL", "Ac\u0000me"],
    ["a tab", "Ac\tme"],
    ["DEL", "Ac\u007fme"],
    ["a C1 NEL", "Ac\u0085me"],
    ["a right-to-left override", "Acme\u202egnp.exe"],
    ["a left-to-right embedding", "\u202aAcme"],
    ["a first-strong isolate", "Ac\u2068me\u2069"],
  ];

  async function create(name: unknown) {
    const created: string[] = [];
    const res = await handleCreateOrganization(
      new Request("https://membership.internal/v1/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      }),
      env(),
      "req_test",
      owner,
      {
        repo: {
          async bootstrapOrganization(input) {
            created.push(input.org.name);
            return {
              ok: true as const,
              value: {
                org: { ...input.org, status: "active", parentOrgId: null, updatedAt: input.org.createdAt },
                member: { ...input.member, status: "active", updatedAt: input.member.createdAt },
                roleAssignment: { ...input.roleAssignment, scopeRef: null, revokedAt: null },
              },
            };
          },
        },
      },
    );
    return { res, created };
  }

  it.each(forbidden)("create refuses a name with %s with 422 on `name`", async (_what, name) => {
    const { res, created } = await create(name);
    expect(res.status).toBe(422);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.message).toBe("Validation failed");
    expect(json.error.details.fields.name).toEqual(["Must not contain control or text-direction characters"]);
    expect(created).toHaveLength(0);
  });

  it.each(forbidden)("rename refuses a name with %s with 422 on `name`, before any read", async (_what, name) => {
    const s = team();
    const seen: AuthorizationRequest[] = [];
    const res = await handleUpdateOrganization(patch({ name }), env(realPolicy(seen)), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(422);
    const json = (await res.json()) as Json;
    expect(json.error.code).toBe("validation_failed");
    expect(json.error.details.fields.name).toEqual(["Must not contain control or text-direction characters"]);
    expect(seen).toHaveLength(0);
    expect(s.renames).toHaveLength(0);
    expect(s.orgs.get(ORG)?.name).toBe("Acme");
  });

  it("create collapses whitespace runs and trims, and refuses a name of only spaces", async () => {
    const { res, created } = await create("  Acme \u00a0  and\u2003Sons  ");
    expect(res.status).toBe(201);
    expect(((await res.json()) as Json).data.organization.name).toBe("Acme and Sons");
    expect(created).toEqual(["Acme and Sons"]);

    const blank = await create("   ");
    expect(blank.res.status).toBe(422);
    expect(((await blank.res.json()) as Json).error.details.fields.name).toEqual(["Must be between 1 and 100 characters"]);
  });

  it("rename collapses whitespace runs to one space", async () => {
    const s = team();
    const res = await handleUpdateOrganization(patch({ name: "Acme \u00a0  and   Sons" }), env(), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Json).data.organization.name).toBe("Acme and Sons");
    expect(s.orgs.get(ORG)?.name).toBe("Acme and Sons");
  });

  it("keeps the length bound on the collapsed name", async () => {
    const s = team();
    // 100 characters once the runs collapse, 198 before.
    const name = Array.from({ length: 50 }, () => "n").join("   ") + "n";
    const res = await handleUpdateOrganization(patch({ name }), env(), "req_test", owner, ORG_PUBLIC, {
      repo: s.repo,
      eventsRepo: s.eventsRepo,
    });
    expect(res.status).toBe(200);
  });
});
