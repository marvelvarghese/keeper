/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-7: an identity provider's SCIM client against the real edge,
// identity-worker and membership-worker, on one SQLite. What SCIM promises
// (out of the workspace, signed out, no other door) is kept by the three
// together, so a fake of any would not test it.

import edge from "../../../../apps/api-edge/src/index";
import { __resetRateLimitMemoryForTest } from "../../../../apps/api-edge/src/rate-limit";
import { route as identity } from "../../../../apps/identity-worker/src/router";
import { route as membership } from "../../../../apps/membership-worker/src/router";
import { ADMIN, API, BUILDER, createWorld, OTHER_ORG, OTHER_OWNER, ORG, orgPublic, OWNER, type Answer, type Json, type World } from "./sso-world";

export const EMAIL: Record<string, string> = { [OWNER]: "owner@acme.com", [ADMIN]: "admin@acme.com", [BUILDER]: "bea@acme.com", [OTHER_OWNER]: "boss@other.com" };
const uuid = (publicId: string) => publicId.replace(/^\w+_(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

export interface ScimWorld extends World {
  /** Somebody's request to the edge. */
  call(method: string, path: string, token: string | null, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
  /** The provider's, to the workspace's SCIM address. */
  scim(method: string, path: string, body?: unknown, options?: { token?: string; org?: string }): Promise<Answer>;
  /** Signs in with an email code; the session's token. */
  signIn(email: string): Promise<string>;
  newToken(session: string, org?: string): Promise<{ id: string; secret: string }>;
  /** The workspace's token. */
  token: string;
  tokenId: string;
  owner: string;
  /** The members the plan allows; null for no limit. */
  limit: number | null;
  /** What the edge is bound to. */
  edgeEnv: Record<string, unknown>;
  /** Teamspace checks pages-worker was asked for. */
  rechecks: Json[];
  /** Fails membership-worker's or identity's next statements that match. */
  breakSql: RegExp | null;
  /** Runs once, just before the first statement that matches: something else that happens in between. */
  meanwhile: { sql: RegExp; run: () => void } | null;
}

export async function createScimWorld(): Promise<ScimWorld> {
  __resetRateLimitMemoryForTest();
  const base = await createWorld();
  const { rows } = base;
  for (const [org, name] of [[ORG, "acme"], [OTHER_ORG, "other"]] as const) rows(`INSERT INTO membership_organizations (id, name, slug, slug_lower) VALUES (?, ?, ?, ?)`, org, name, name, name);
  const join = (org: string, who: string, role: string) => {
    rows(`INSERT INTO membership_organization_members (id, org_id, subject_id, subject_type) VALUES (?, ?, ?, 'user')`, crypto.randomUUID(), org, who);
    rows(`INSERT INTO membership_role_assignments (id, org_id, subject_id, subject_type, role, scope_kind) VALUES (?, ?, ?, 'user', ?, 'organization')`, crypto.randomUUID(), org, who, role);
  };
  for (const [id, email] of Object.entries(EMAIL)) rows(`INSERT INTO identity_users (id, email, email_lower, created_at, updated_at) VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`, uuid(id), email, email);
  join(ORG, OWNER, "owner");
  join(ORG, ADMIN, "admin");
  join(ORG, BUILDER, "builder");
  join(OTHER_ORG, OTHER_OWNER, "owner");

  const rechecks: Json[] = [];
  const db = base.env.PLATFORM_DB as unknown as { prepare(sql: string): unknown; batch(s: unknown[]): Promise<unknown> };
  const PLATFORM_DB = {
    prepare(sql: string) {
      if (world.breakSql?.test(sql)) throw new Error("D1 is down");
      const { meanwhile } = world;
      if (meanwhile?.sql.test(sql)) {
        world.meanwhile = null;
        meanwhile.run();
      }
      return db.prepare(sql);
    },
    batch: (s: unknown[]) => db.batch(s),
  };
  type Route = (request: Request, env: never) => Promise<Response>;
  const bind = (route: Route, env: () => unknown) => ({
    fetch: (url: string, init: RequestInit = {}) => route(new Request(url, { ...init, ...(init.body ? { duplex: "half" } : {}) } as RequestInit), env() as never),
  });
  const membershipEnv = {
    PLATFORM_DB, ENVIRONMENT: "test", POLICY_WORKER: base.env.POLICY_WORKER,
    BILLING_WORKER: { fetch: async () => Response.json({ data: { orgId: orgPublic(ORG), allowed: true, reason: "granted", entitlementKey: "limit.members", valueType: "quantity", limitValue: world.limit, enabled: true } }) },
    PAGES_WORKER: {
      fetch: async (_url: string, init?: RequestInit) => {
        rechecks.push(JSON.parse(String(init?.body)));
        return Response.json({ data: {} });
      },
    },
  };
  const MEMBERSHIP_WORKER = bind(membership as unknown as Route, () => (world.membershipDown ? { ENVIRONMENT: "test" } : membershipEnv));
  Object.assign(base.env as object, { PLATFORM_DB, MEMBERSHIP_WORKER });
  const edgeEnv = { ENVIRONMENT: "test", IDENTITY_WORKER: bind(identity as unknown as Route, () => base.env), MEMBERSHIP_WORKER };

  const world = Object.assign(base, {
    limit: null, edgeEnv, rechecks, breakSql: null, meanwhile: null, token: "", tokenId: "", owner: "",
    async call(method: string, path: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
      const request = new Request(`${API}${path}`, {
        method,
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { "content-type": "application/scim+json" }), ...headers },
        ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      const response = await (edge.fetch as unknown as (r: Request, e: unknown) => Promise<Response>)(request, edgeEnv);
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
    },
    scim: (method: string, path: string, body?: unknown, { token = world.token, org = ORG }: { token?: string; org?: string } = {}) => world.call(method, `/scim/v2/${orgPublic(org)}${path}`, token, body),
    async signIn(email: string) {
      const started = await world.send("POST", "/v1/auth/login/start", { body: { email } });
      const done = await world.send("POST", "/v1/auth/login/complete", { body: { challengeId: started.body.data.challengeId, code: started.body.data.delivery.code } });
      if (done.status !== 200) throw new Error(`sign in: ${JSON.stringify([started.body, done.body])}`);
      return done.body.data.token as string;
    },
    async newToken(session: string, org = ORG) {
      const made = await world.call("POST", `/v1/organizations/${orgPublic(org)}/scim/tokens`, session, { label: "Okta" });
      if (made.status !== 201) throw new Error(`token: ${JSON.stringify(made.body)}`);
      return made.body.data.token as { id: string; secret: string };
    },
  }) as ScimWorld;
  // A session's look-up is cached at the edge for half a minute; not here, where nothing provides that cache.
  world.owner = await world.signIn(EMAIL[OWNER]!);
  await world.verified("acme.com");
  const { id, secret } = await world.newToken(world.owner);
  Object.assign(world, { tokenId: id, token: secret });
  return world;
}
