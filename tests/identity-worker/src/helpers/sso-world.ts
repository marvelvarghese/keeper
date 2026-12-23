/// <reference types="@cloudflare/workers-types" />
// keeper-teams KT-6: the worker's real router and repositories on a real
// SQLite with every migration applied, the real policy engine, DNS, and a fake
// identity provider that speaks OpenID Connect and SAML, signing for real.
// What single sign-on promises lives in SQL and in signatures; a fake of
// either would not test it.

import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import type { AuthorizationRequest } from "@saas/contracts/policy";
import type { D1Binding } from "@saas/db/d1";
import { D1ApiAdapter } from "../../../../packages/db/src/runner/index";
import { authorize } from "../../../../packages/policy-engine/src/index";
import type { Env } from "../../../../apps/identity-worker/src/env";
import { route } from "../../../../apps/identity-worker/src/router";

const require = createRequire(import.meta.url);
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Array<Record<string, unknown>> };
  close(): void;
}
const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };
const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..", "packages/db/src/migrations");

export const API = "https://api.keeper.test";
export const APP = "https://app.keeper.test";
export const RETURN_TO = `${APP}/auth/callback`;
export const ISSUER = "https://idp.acme.test";
export const GOOGLE = "https://accounts.google.com";
export const CLIENT_ID = "keeper-client";
export const CLIENT_SECRET = "a client secret: with/odd+characters";

const hex = (letter: string) => `${letter.repeat(8)}-${letter.repeat(4)}-4${letter.repeat(3)}-8${letter.repeat(3)}-${letter.repeat(12)}`;
export const ORG = hex("a");
export const OTHER_ORG = hex("b");
export const orgPublic = (id: string) => `org_${id.replace(/-/g, "")}`;
export const usr = (n: number) => `usr_${String(n).padStart(32, "0")}`;
export const OWNER = usr(1);
export const ADMIN = usr(2);
export const BUILDER = usr(3);
export const OTHER_OWNER = usr(4);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;
export interface Answer {
  status: number;
  body: Json;
  headers: Headers;
}

export interface World {
  env: Env;
  rows(sql: string, ...values: unknown[]): Array<Record<string, unknown>>;
  /** Organization UUID → subject id → role; `removed` for somebody taken out. */
  members: Map<string, Map<string, string>>;
  /** What membership-worker was asked to do about people. */
  joins: Json[];
  createdWorkspaces: Json[];
  /** Workspaces with no room. */
  full: Set<string>;
  /** `_keeper.<domain>` → its TXT records, as DNS writes them. */
  dns: Map<string, string[]>;
  dnsDown: boolean;
  /** membership-worker does not answer. */
  membershipDown: boolean;
  /** Emails with an invitation to the workspace. */
  invited: Set<string>;
  idp: FakeIdp;
  /** Every address the worker called out to. */
  called: string[];
  admin(method: string, path: string, options?: { actor?: string | null; type?: string; body?: unknown; org?: string }): Promise<Answer>;
  send(method: string, url: string, options?: { body?: unknown; form?: Record<string, string>; cookie?: string; token?: string }): Promise<Answer>;
  /** A verified domain for the workspace. */
  verified(domain: string, org?: string, actor?: string): Promise<string>;
  /** An active connection for the workspace. */
  connected(protocol: "oidc" | "saml", options?: { org?: string; actor?: string; defaultRole?: string; activate?: boolean }): Promise<string>;
  close(): void;
}

export interface FakeIdp {
  /** What the next id_token says, over what a good one does. */
  claims: Record<string, unknown>;
  /** Changes to the discovery document. */
  discovery: Record<string, unknown>;
  /** Signs the next token with a key nobody knows. */
  forge: boolean;
  /** The last token request. */
  tokenRequest: { headers: Headers; form: URLSearchParams } | null;
  /** Codes the browser may bring, with the nonce and challenge each was asked for with. */
  codes: Map<string, { nonce: string; challenge: string }>;
  jwks: { keys: JWK[] };
}

export interface Certificate {
  key: string;
  pem: string;
}

/** A certificate made for this run: no key is kept in the repository. */
export function makeCertificate(name: string): Certificate {
  const dir = mkdtempSync(join(tmpdir(), "keeper-sso-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "2", "-subj", `/CN=${name}`], { stdio: "ignore" });
    return { key: readFileSync(join(dir, "k"), "utf8"), pem: readFileSync(join(dir, "c"), "utf8") };
  } finally {
    rmSync(dir, { recursive: true });
  }
}
let shared: { idp: Certificate; evil: Certificate } | null = null;
export const certificates = () => (shared ??= { idp: makeCertificate("idp"), evil: makeCertificate("evil") });

export async function createWorld(): Promise<World> {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(statement);
  }
  type Statement = { bind(...v: unknown[]): Statement; all(): Promise<{ results: unknown[]; success: boolean }>; run(): { results: unknown[]; success: boolean } };
  const binding = {
    prepare(query: string): Statement {
      let bound: unknown[] = [];
      const statement: Statement = {
        bind(...values) {
          bound = values;
          return statement;
        },
        run: () => ({ results: db.prepare(query).all(...bound), success: true }),
        all: async () => statement.run(),
      };
      return statement;
    },
    async batch(statements: Statement[]) {
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.run());
        db.exec("COMMIT");
        return results;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;
  const rows = (sql: string, ...values: unknown[]) => db.prepare(sql).all(...values).map((r) => ({ ...r }));

  const members: World["members"] = new Map([
    [ORG, new Map([[OWNER, "owner"], [ADMIN, "admin"], [BUILDER, "builder"]])],
    [OTHER_ORG, new Map([[OTHER_OWNER, "owner"]])],
  ]);
  const joins: Json[] = [];
  const createdWorkspaces: Json[] = [];
  const full = new Set<string>();
  const invited = new Set<string>();
  const workspace = (org: string) => ({ id: orgPublic(org), name: org === ORG ? "Acme" : "Other", slug: org === ORG ? "acme" : "other" });
  const membership = async (url: string, init?: RequestInit) => {
    const { pathname } = new URL(url);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const headers = new Headers(init?.headers);
    const answer = (data: unknown, status = 200) => Response.json({ data }, { status });
    if (pathname.endsWith("/authorization-context")) {
      const role = members.get(body.orgId)?.get(body.subject.id);
      return answer({ memberships: role && role !== "removed" ? [{ kind: "role_assignment", role, scope: { kind: "organization", orgId: body.orgId } }] : [] });
    }
    if (world.membershipDown) return answer(null, 503);
    if (pathname === "/v1/internal/membership/members") {
      if (headers.get("x-internal-caller") !== "identity-worker") return answer(null, 404);
      joins.push(body);
      const people = members.get(body.orgId)!;
      const standing = people.get(body.subjectId);
      const outcome = body.leaveInvitation && invited.has(body.email) ? "invited" : standing === "removed" ? "removed" : standing ? "member" : body.check ? "can_join" : full.has(body.orgId) ? "full" : "joined";
      if (outcome === "joined") people.set(body.subjectId, body.role);
      return answer({ outcome, organization: workspace(body.orgId) });
    }
    if (pathname === "/v1/organizations" && init?.method === "GET") {
      const me = headers.get("x-actor-subject-id")!;
      const mine = [...members].filter(([, people]) => people.has(me) && people.get(me) !== "removed").map(([org]) => workspace(org));
      return answer({ organizations: [...mine, ...createdWorkspaces.filter((w) => w.owner === me)] });
    }
    if (pathname === "/v1/organizations") {
      createdWorkspaces.push({ ...body, owner: headers.get("x-actor-subject-id") });
      return answer({}, 201);
    }
    return answer(null, 404);
  };

  const env = {
    PLATFORM_DB: binding,
    ENVIRONMENT: "test",
    DEBUG_DELIVERY: "true",
    FIRST_WORKSPACE: "true",
    OAUTH_REDIRECT_BASE_URL: API,
    OAUTH_ALLOWED_CONSOLE_ORIGINS: APP,
    SSO_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    MEMBERSHIP_WORKER: { fetch: membership },
    POLICY_WORKER: { fetch: async (_url: string, init?: RequestInit) => Response.json({ data: authorize(JSON.parse(String(init?.body)) as AuthorizationRequest) }) },
  } as unknown as Env;

  // ── DNS and the provider, behind the one global `fetch` ──────────────────
  const dns: World["dns"] = new Map();
  const good = await generateKeyPair("RS256");
  const bad = await generateKeyPair("RS256");
  const idp: FakeIdp = { claims: {}, discovery: {}, forge: false, tokenRequest: null, codes: new Map(), jwks: { keys: [{ ...(await exportJWK(good.publicKey)), kid: "k1", alg: "RS256", use: "sig" }] } };
  const called: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    called.push(url.toString());
    if (url.hostname === "cloudflare-dns.com") {
      if (world.dnsDown) return new Response("", { status: 502 });
      const records = dns.get(url.searchParams.get("name")!);
      return Response.json(records ? { Status: 0, Answer: records.map((data) => ({ type: 16, data })) } : { Status: 3 });
    }
    if (url.origin !== ISSUER && url.origin !== GOOGLE) throw new Error(`Nothing answers at ${url.origin}`);
    if (url.pathname === "/.well-known/openid-configuration") {
      return Response.json({
        issuer: url.origin,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/keys`,
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        ...idp.discovery,
      });
    }
    if (url.pathname === "/keys") return Response.json(idp.jwks);
    if (url.pathname === "/token") {
      const form = new URLSearchParams(String(init?.body));
      idp.tokenRequest = { headers: new Headers(init?.headers), form };
      const asked = idp.codes.get(form.get("code") ?? "");
      idp.codes.delete(form.get("code") ?? "");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(form.get("code_verifier") ?? "")));
      if (!asked || Buffer.from(digest).toString("base64url") !== asked.challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: ISSUER, aud: CLIENT_ID, sub: "00u1", nonce: asked.nonce, iat: now, exp: now + 300, email: "rae@acme.com", email_verified: true, name: "Rae Park", ...idp.claims };
      return Response.json({ access_token: "unused", id_token: await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(idp.forge ? bad.privateKey : good.privateKey) });
    }
    return new Response("not here", { status: 404 });
  }) as typeof fetch;

  const answer = async (request: Request): Promise<Answer> => {
    const response = await route(request, env);
    const text = await response.text();
    let body: Json = text;
    try {
      body = JSON.parse(text);
    } catch {
      /* a page, or nothing */
    }
    return { status: response.status, body, headers: response.headers };
  };

  const world: World = {
    env, rows, members, joins, createdWorkspaces, full, invited, dns, dnsDown: false, membershipDown: false, idp, called,
    admin(method, path, { actor = OWNER, type = "user", body, org = ORG } = {}) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (actor) Object.assign(headers, { "x-actor-subject-id": actor, "x-actor-subject-type": type });
      return answer(new Request(`https://identity.internal/v1/organizations/${orgPublic(org)}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    },
    send(method, url, { body, form, cookie, token } = {}) {
      const headers: Record<string, string> = {};
      if (cookie) headers.cookie = cookie;
      if (token) headers.authorization = `Bearer ${token}`;
      if (body !== undefined) headers["content-type"] = "application/json";
      if (form) headers["content-type"] = "application/x-www-form-urlencoded";
      const sent = form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body);
      return answer(new Request(new URL(url, API), { method, headers, ...(sent === undefined ? {} : { body: sent }) }));
    },
    async verified(domain, org = ORG, actor = OWNER) {
      const added = await world.admin("POST", "/domains", { body: { domain }, org, actor });
      if (added.status !== 201) throw new Error(`add ${domain}: ${JSON.stringify(added.body)}`);
      const { id, record } = added.body.data.domain;
      dns.set(record.name, [`"${record.value}"`]);
      const done = await world.admin("POST", `/domains/${id}/verify`, { org, actor });
      if (done.status !== 200) throw new Error(`verify ${domain}: ${JSON.stringify(done.body)}`);
      return id;
    },
    async connected(protocol, { org = ORG, actor = OWNER, defaultRole = "viewer", activate = true } = {}) {
      const settings =
        protocol === "oidc"
          ? { oidc: { issuer: ISSUER, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET } }
          : { saml: { entityId: ISSUER, ssoUrl: `${ISSUER}/sso`, certificates: [certificates().idp.pem] } };
      const made = await world.admin("POST", "/sso/connections", { body: { protocol, name: "Okta", defaultRole, ...settings }, org, actor });
      if (made.status !== 201) throw new Error(`connect: ${JSON.stringify(made.body)}`);
      const { id } = made.body.data.connection;
      if (activate) {
        const on = await world.admin("PATCH", `/sso/connections/${id}`, { body: { status: "active" }, org, actor });
        if (on.status !== 200) throw new Error(`activate: ${JSON.stringify(on.body)}`);
      }
      return id;
    },
    close() {
      globalThis.fetch = original;
      db.close();
    },
  };
  return world;
}

export interface AtProvider {
  /** Where the browser was sent. */
  url: URL;
  cookie: string;
}

/** The app's half of a sign-in: `start`, then `begin`, up to the provider's page. */
export async function goToProvider(world: World, email = "rae@acme.com", extra: Record<string, unknown> = {}): Promise<AtProvider> {
  const started = await world.send("POST", "/v1/auth/sso/start", { body: { email, returnTo: RETURN_TO, ...extra } });
  if (!started.body.data?.sso) throw new Error(`start: ${JSON.stringify(started.body)}`);
  const begun = await world.send("GET", started.body.data.redirectUrl);
  if (begun.status !== 303) throw new Error(`begin: ${begun.status} ${JSON.stringify(begun.body)}`);
  return { url: new URL(begun.headers.get("location")!), cookie: begun.headers.get("set-cookie")!.split(";")[0]! };
}

/** The provider's half of an OpenID Connect sign-in; the browser comes back with a code. */
export function backWithCode(world: World, at: AtProvider, id: string, over: { cookie?: string | undefined; query?: Record<string, string> } = {}): Promise<Answer> {
  const code = `code-${Math.random()}`;
  world.idp.codes.set(code, { nonce: at.url.searchParams.get("nonce")!, challenge: at.url.searchParams.get("code_challenge")! });
  const query = new URLSearchParams({ code, state: at.url.searchParams.get("state")!, ...over.query });
  const cookie = "cookie" in over ? over.cookie : at.cookie;
  return world.send("GET", `/v1/auth/sso/oidc/${id}/callback?${query}`, cookie ? { cookie } : {});
}

/** The fragment an answer sends the app. */
export function fragment(answer: Answer): URLSearchParams {
  const location = answer.headers.get("location");
  if (answer.status !== 303 || !location?.startsWith(`${RETURN_TO}#`)) throw new Error(`not back at the app: ${answer.status} ${location} ${JSON.stringify(answer.body)}`);
  return new URLSearchParams(location.slice(RETURN_TO.length + 1));
}
