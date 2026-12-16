// KU-9: a GitHub App install binds to the member who started it, and only to
// an installation the GitHub user who authorized during the install can access.
//
// The real router, handlers and repository run against node:sqlite with every
// migration applied (as calendar.test.ts does); GitHub is a fake `fetch`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { D1Binding } from "@saas/db/d1";
import { D1ApiAdapter } from "@saas/db/runner";
import type { Env } from "@integrations-worker/env";
import { route } from "@integrations-worker/router";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(__dirname, "../../..", "packages/db/src/migrations");

const ORG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_PUBLIC = "org_aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";
const OTHER_ORG = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_ORG_PUBLIC = "org_bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
const ADA = "usr_00000000000000000000000000000001"; // workspace A; GitHub admin of acme
const BEN = "usr_00000000000000000000000000000002"; // workspace A too
const GUS = "usr_00000000000000000000000000000003"; // workspace B; GitHub admin of globex
const MEMBERS: Record<string, string[]> = { [ADA]: [ORG], [BEN]: [ORG], [GUS]: [OTHER_ORG] };
const APP = "https://app.example.test";

const ACME_INSTALL = 555;
const GLOBEX_INSTALL = 777;

// ── node:sqlite as D1 ───────────────────────────────────────

interface SqliteStatement {
  all(...values: never[]): unknown[];
  get(...values: never[]): unknown;
}
interface DatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}
const SQLITE = "node:sqlite";
const { DatabaseSync } = (await import(SQLITE)) as { DatabaseSync: new (path: string) => DatabaseSync };

function database(): { db: DatabaseSync; binding: D1Binding } {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS).filter((d) => existsSync(join(MIGRATIONS, d, "up.sql"))).sort()) {
    for (const s of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS, dir, "up.sql"), "utf8"))) db.exec(s);
  }
  const binding = {
    prepare(query: string) {
      let bound: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          bound = values;
          return statement;
        },
        all() {
          try {
            return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])), success: true });
          } catch (err) {
            return Promise.reject(err);
          }
        },
      };
      return statement;
    },
  } as unknown as D1Binding;
  return { db, binding };
}

function fetcher(handle: (req: Request) => Promise<Response>): Fetcher {
  return {
    fetch: (input: unknown, init?: RequestInit) => handle(input instanceof Request ? input : new Request(String(input), init)),
    connect() {
      throw new Error("not implemented");
    },
  } as unknown as Fetcher;
}

const membership = fetcher(async (req) => {
  const { subject, orgId } = (await req.json()) as { subject: { id: string }; orgId: string };
  const memberships = (MEMBERS[subject.id] ?? []).includes(orgId)
    ? [{ kind: "role_assignment", role: "admin", scope: { kind: "organization", orgId } }]
    : [];
  return Response.json({ data: { memberships } });
});
// Admins of the workspace may connect; anyone else is denied.
const policy = fetcher(async (req) => {
  const text = await req.text();
  return Response.json({ data: { allow: text.includes("role_assignment") } });
});
const billing = fetcher(async () =>
  Response.json({ data: { allowed: true, orgId: ORG_PUBLIC, entitlementKey: "feature.integrations.github" } }),
);

// A real PKCS#8 key so the App JWT can be minted.
let PRIVATE_KEY_PEM = "";
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  let bin = "";
  for (let i = 0; i < der.length; i++) bin += String.fromCharCode(der[i]!);
  PRIVATE_KEY_PEM = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}, 30_000);

function env(binding: D1Binding, overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "test",
    PLATFORM_DB: binding as unknown as D1Database,
    MEMBERSHIP_WORKER: membership,
    POLICY_WORKER: policy,
    BILLING_WORKER: billing,
    INTEGRATIONS_STATE_SECRET: "state-secret-for-tests",
    GITHUB_APP_ID: "4242",
    GITHUB_APP_SLUG: "keeper-test",
    GITHUB_APP_PRIVATE_KEY: PRIVATE_KEY_PEM,
    GITHUB_APP_WEBHOOK_SECRET: "whsec",
    GITHUB_APP_CLIENT_ID: "Iv1.client",
    GITHUB_APP_CLIENT_SECRET: "client-secret",
    CALENDAR_APP_ORIGINS: `${APP},https://other.example.test`,
    ...overrides,
  };
}

function call(e: Env, method: string, path: string, actor: string | null = ADA, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {};
  if (actor) {
    headers["x-actor-subject-id"] = actor;
    headers["x-actor-subject-type"] = "user";
  }
  const init: RequestInit = { method, headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  return route(new Request(`https://integrations.internal${path}`, init), e);
}

const connectPath = (org = ORG_PUBLIC) => `/v1/organizations/${org}/integrations/github/connect`;
const completePath = (org = ORG_PUBLIC) => `/v1/organizations/${org}/integrations/github/complete`;
const previewPath = (org = ORG_PUBLIC) => `/v1/organizations/${org}/integrations/github/preview`;

// ── A fake GitHub ───────────────────────────────────────────

interface GithubFake {
  calls: { method: string; url: string }[];
  /** code → GitHub user; token "tok-<user>". */
  codes: Record<string, string>;
  /** GitHub user → installations of the App they can access. */
  access: Record<string, number[]>;
  /** Installations of the App that exist: account login and type. */
  installations: Record<number, string>;
  types: Record<number, string>;
  /** GitHub user → orgs they administer. */
  admins: Record<string, string[]>;
}

function fakeGithub(): GithubFake {
  const fake: GithubFake = {
    calls: [],
    codes: { "ada-code": "ada-gh", "gus-code": "gus-gh", "dev-code": "dev-gh" },
    // dev-gh can read a globex repository but does not administer globex.
    access: { "ada-gh": [ACME_INSTALL], "gus-gh": [GLOBEX_INSTALL], "dev-gh": [GLOBEX_INSTALL] },
    installations: { [ACME_INSTALL]: "acme", [GLOBEX_INSTALL]: "globex" },
    types: {},
    admins: { "ada-gh": ["acme"], "gus-gh": ["globex"] },
  };
  const userOf = (init?: RequestInit) => (new Headers(init?.headers).get("authorization") ?? "").replace(/^Bearer tok-/, "");
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    fake.calls.push({ method, url });
    if (url === "https://github.com/login/oauth/access_token") {
      const form = new URLSearchParams(String(init?.body ?? ""));
      const user = fake.codes[form.get("code") ?? ""];
      if (form.get("client_secret") !== "client-secret" || !user) {
        return Response.json({ error: "bad_verification_code" });
      }
      return Response.json({ access_token: `tok-${user}`, token_type: "bearer" });
    }
    if (url.startsWith("https://api.github.com/user/installations")) {
      const ids = fake.access[userOf(init)];
      if (!ids) return new Response("{}", { status: 401 });
      const page = Number(new URL(url).searchParams.get("page") ?? "1");
      // Pad the first page with 100 other installations when asked, to page.
      const padded = fake.access["__pad"] ? [...Array.from({ length: 100 }, (_, i) => 10_000 + i), ...ids] : ids;
      const slice = padded.slice((page - 1) * 100, page * 100);
      return Response.json({ total_count: padded.length, installations: slice.map((id) => ({ id })) });
    }
    if (url === "https://api.github.com/user") return Response.json({ login: userOf(init) });
    const org = url.match(/^https:\/\/api\.github\.com\/user\/memberships\/orgs\/([^/]+)$/);
    if (org) {
      const admin = (fake.admins[userOf(init)] ?? []).includes(decodeURIComponent(org[1]!));
      return Response.json({ state: "active", role: admin ? "admin" : "member" });
    }
    if (url.startsWith("https://api.github.com/applications/")) return new Response(null, { status: 204 });
    const m = url.match(/^https:\/\/api\.github\.com\/app\/installations\/(\d+)$/);
    if (m) {
      const login = fake.installations[Number(m[1])];
      if (!login) return new Response("{}", { status: 404 });
      return Response.json({
        id: Number(m[1]),
        account: { login, id: Number(m[1]) * 10, type: fake.types[Number(m[1])] ?? "Organization" },
        repository_selection: "all",
        permissions: { contents: "read" },
        events: ["push"],
        suspended_at: null,
      });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
  return fake;
}

/** Start a connect as `actor`; answers the state in the install URL. */
async function start(e: Env, actor = ADA, org = ORG_PUBLIC, appOrigin = APP): Promise<string> {
  const res = await call(e, "POST", connectPath(org), actor, { appOrigin });
  expect(res.status).toBe(201);
  const { data } = (await res.json()) as { data: { installUrl: string } };
  return new URL(data.installUrl).searchParams.get("state")!;
}

/** GitHub's redirect after an install, as any browser would make it. */
function setup(params: Record<string, string | number>): Promise<Response> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]));
  return call(eRef, "GET", `/ingress/github/setup?${q.toString()}`, null);
}
let eRef: Env;

// ── Tests ───────────────────────────────────────────────────

describe("KU-9 GitHub connect binds to the member who started it", () => {
  let db: DatabaseSync;
  let e: Env;
  let github: GithubFake;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    const made = database();
    db = made.db;
    e = env(made.binding);
    eRef = e;
    github = fakeGithub();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    db.close();
  });

  const connection = () =>
    db.prepare("SELECT status, created_by, state_nonce_hash, external_account_login FROM integrations_connections").get() as
      | Record<string, string | null>
      | undefined;
  const installations = () =>
    db.prepare("SELECT installation_id, connection_id FROM integrations_github_installations ORDER BY installation_id").all() as {
      installation_id: number;
      connection_id: string | null;
    }[];

  it("connects end to end: the callback stores nothing, the member completes, the installation is bound", async () => {
    const state = await start(e);

    const back = await setup({ installation_id: ACME_INSTALL, setup_action: "install", code: "ada-code", state });
    expect(back.status).toBe(302);
    expect(back.headers.get("referrer-policy")).toBe("no-referrer");
    const location = new URL(back.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(`${APP}/integrations/github/connected`);
    expect(location.search).toBe("");
    const fragment = new URLSearchParams(location.hash.slice(1));
    expect(fragment.get("org")).toBe(ORG_PUBLIC);
    expect(fragment.get("installation_id")).toBe(String(ACME_INSTALL));
    expect(fragment.get("code")).toBe("ada-code");
    expect(fragment.get("state")).toBe(state);
    // Nothing exchanged, nothing bound, the state still unused.
    expect(github.calls).toHaveLength(0);
    expect(installations()).toEqual([]);
    expect(connection()!.status).toBe("pending");
    expect(connection()!.state_nonce_hash).not.toBeNull();

    const done = await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" });
    expect(done.status).toBe(200);
    const body = (await done.json()) as { data: { connection: { status: string } } };
    expect(body.data.connection.status).toBe("active");
    expect(connection()).toMatchObject({ status: "active", state_nonce_hash: null, external_account_login: "acme" });
    const [row] = installations();
    expect(row!.installation_id).toBe(ACME_INSTALL);
    expect(row!.connection_id).not.toBeNull();
    // The user token was used for the check and then revoked.
    expect(github.calls.some((c) => c.method === "DELETE" && c.url.includes("/applications/Iv1.client/token"))).toBe(true);
  });

  it("an install link forwarded to another GitHub org's admin binds nothing to the forwarder's workspace", async () => {
    // Ada starts a connect and sends Gus the install link; Gus installs on globex.
    const state = await start(e, ADA);
    const back = await setup({ installation_id: GLOBEX_INSTALL, setup_action: "install", code: "gus-code", state });
    expect(back.status).toBe(302);
    expect(installations()).toEqual([]); // the redirect alone binds nothing (it used to)

    // Gus's browser lands on the app signed in as Gus: not a member of Ada's
    // workspace, and the state is not for Gus's own.
    expect((await call(e, "POST", completePath(), GUS, { state, installationId: GLOBEX_INSTALL, code: "gus-code" })).status).toBe(404);
    expect(
      (await call(e, "POST", completePath(OTHER_ORG_PUBLIC), GUS, { state, installationId: GLOBEX_INSTALL, code: "gus-code" })).status,
    ).toBe(404);
    expect(installations()).toEqual([]);
    expect(connection()!.status).toBe("pending");
  });

  it("an installation id written into the redirect by hand binds nothing", async () => {
    // globex installed the App on its own; the install is known but unbound.
    db.exec(`INSERT INTO integrations_github_installations (id, connection_id, installation_id) VALUES ('orphan', NULL, ${GLOBEX_INSTALL})`);
    // Ada starts a connect, skips GitHub, and sends globex's id with her own code.
    const state = await start(e, ADA);
    expect((await setup({ installation_id: GLOBEX_INSTALL, code: "ada-code", state })).status).toBe(302);
    const res = await call(e, "POST", completePath(), ADA, { state, installationId: GLOBEX_INSTALL, code: "ada-code" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("github_installation_not_yours");
    expect(installations()).toEqual([{ installation_id: GLOBEX_INSTALL, connection_id: null }]);
    expect(connection()!.status).toBe("pending");
    // The App lookup never ran: the user check fails first.
    expect(github.calls.some((c) => c.url.includes("/app/installations/"))).toBe(false);
  });

  it("only the member who started it can complete, and that member still can afterwards", async () => {
    const state = await start(e, ADA);
    const asBen = await call(e, "POST", completePath(), BEN, { state, installationId: ACME_INSTALL, code: "ada-code" });
    expect(asBen.status).toBe(404);
    expect(github.calls).toHaveLength(0); // refused before GitHub is asked
    expect(connection()!.state_nonce_hash).not.toBeNull(); // Ben's try did not use it up
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
  });

  it("refuses a state from another workspace's path, and uses a state once", async () => {
    MEMBERS[ADA] = [ORG, OTHER_ORG];
    try {
      const state = await start(e, ADA);
      const other = await call(e, "POST", completePath(OTHER_ORG_PUBLIC), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" });
      expect(other.status).toBe(404);
      expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
      expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(404);
    } finally {
      MEMBERS[ADA] = [ORG];
    }
  });

  it("refuses a code GitHub does not accept", async () => {
    const state = await start(e);
    const res = await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "forged" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("github_not_authorized");
    expect(installations()).toEqual([]);
  });

  it("does not flip an installation already bound to another connection", async () => {
    db.exec(
      `INSERT INTO integrations_github_installations (id, connection_id, installation_id) VALUES ('taken', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', ${ACME_INSTALL})`,
    );
    const state = await start(e);
    const res = await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" });
    expect(res.status).toBe(409);
    expect(installations()).toEqual([{ installation_id: ACME_INSTALL, connection_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }]);
    expect(connection()!.status).toBe("pending");
  });

  it("without user authorization during the install the redirect says so and complete needs a code", async () => {
    const state = await start(e);
    const back = await setup({ installation_id: ACME_INSTALL, setup_action: "install", state });
    const fragment = new URLSearchParams(new URL(back.headers.get("location")!).hash.slice(1));
    expect(fragment.get("error")).toBe("no_code");
    expect(fragment.get("code")).toBeNull();
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL })).status).toBe(422);
  });

  it("records an install with no usable state as orphaned and sends nobody anywhere", async () => {
    const tampered = (await start(e)).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    for (const params of [{ installation_id: ACME_INSTALL }, { installation_id: ACME_INSTALL, state: tampered, code: "ada-code" }]) {
      const res = await setup(params);
      expect(res.status).toBe(400);
      expect(res.headers.get("location")).toBeNull();
    }
    expect(installations()).toEqual([{ installation_id: ACME_INSTALL, connection_id: null }]);
    expect(connection()!.status).toBe("pending");
  });

  it("asks connect for an app origin it knows, and for the App's OAuth client", async () => {
    expect((await call(e, "POST", connectPath(), ADA, { appOrigin: "https://evil.example" })).status).toBe(422);
    expect((await call(e, "POST", connectPath(), ADA, {})).status).toBe(422);
    const noClient: Env = { ...e };
    delete noClient.GITHUB_APP_CLIENT_SECRET;
    expect((await call(noClient, "POST", connectPath(), ADA, { appOrigin: APP })).status).toBe(412);
    expect((await call(noClient, "POST", completePath(), ADA, { state: "s.s", installationId: 1, code: "c" })).status).toBe(412);
  });

  it("sends the browser back to the app origin that started the flow", async () => {
    const state = await start(e, ADA, ORG_PUBLIC, "https://other.example.test");
    const back = await setup({ installation_id: ACME_INSTALL, code: "ada-code", state });
    expect(new URL(back.headers.get("location")!).origin).toBe("https://other.example.test");
    // An origin dropped from the list since the connect began is not followed.
    const narrowed = env(e.PLATFORM_DB as unknown as D1Binding, { CALENDAR_APP_ORIGINS: APP });
    eRef = narrowed;
    const refused = await setup({ installation_id: ACME_INSTALL, code: "ada-code", state });
    expect(refused.status).toBe(400);
    expect(refused.headers.get("location")).toBeNull();
  });

  it("a link someone else built for the member's own connect shows whose account it is before anything is used", async () => {
    // Ada forwards her install link; Gus installs on globex and sends Ada a
    // connected-page link with his own code. The page previews first.
    const state = await start(e, ADA);
    const preview = await call(e, "POST", previewPath(), ADA, { state, installationId: GLOBEX_INSTALL });
    expect(preview.status).toBe(200);
    expect(((await preview.json()) as { data: { accountLogin: string } }).data.accountLogin).toBe("globex");
    // Previewing used nothing up and bound nothing; only Ada can preview.
    expect(connection()!.state_nonce_hash).not.toBeNull();
    expect(installations()).toEqual([]);
    expect((await call(e, "POST", previewPath(), BEN, { state, installationId: GLOBEX_INSTALL })).status).toBe(404);
    expect(github.calls.some((c) => c.url.includes("/login/oauth/"))).toBe(false);
  });

  it("access to one repository is not enough: only an admin of the organization can connect it", async () => {
    const state = await start(e);
    const res = await call(e, "POST", completePath(), ADA, { state, installationId: GLOBEX_INSTALL, code: "dev-code" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("github_installation_not_yours");
    expect(installations()).toEqual([]);
    expect(connection()!.status).toBe("pending");
  });

  it("a user installation connects only for that user", async () => {
    github.installations[GLOBEX_INSTALL] = "gus-gh";
    github.types[GLOBEX_INSTALL] = "User";
    github.access["ada-gh"] = [ACME_INSTALL, GLOBEX_INSTALL];
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: GLOBEX_INSTALL, code: "ada-code" })).status).toBe(403);
    const again = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state: again, installationId: GLOBEX_INSTALL, code: "gus-code" })).status).toBe(200);
  });

  it("finds the installation past the first page of the user's installations", async () => {
    github.access["__pad"] = [];
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
    expect(github.calls.some((c) => c.url.includes("/user/installations?per_page=100&page=2"))).toBe(true);
  });

  it("an installation can be connected again after its connection was revoked", async () => {
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
    const id = (db.prepare("SELECT id FROM integrations_connections").get() as { id: string }).id;
    const publicId = `int_${id.replace(/-/g, "")}`;
    expect((await call(e, "DELETE", `/v1/organizations/${ORG_PUBLIC}/integrations/${publicId}`)).status).toBe(200);
    expect(installations()).toEqual([{ installation_id: ACME_INSTALL, connection_id: null }]);
    const again = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state: again, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
  });

  it("the unauthenticated orphan path leaves a known installation exactly as it is", async () => {
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
    const before = db.prepare("SELECT * FROM integrations_github_installations").get();
    github.installations = {}; // GitHub would now answer nothing
    expect((await setup({ installation_id: ACME_INSTALL })).status).toBe(400);
    expect(db.prepare("SELECT * FROM integrations_github_installations").get()).toEqual(before);
  });

  it("takes over a binding left by a revoked connection, never a live one", async () => {
    db.exec(`INSERT INTO integrations_connections (id, org_id, provider, status) VALUES ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '${OTHER_ORG}', 'github', 'revoked')`);
    db.exec(`INSERT INTO integrations_github_installations (id, connection_id, installation_id) VALUES ('old', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', ${ACME_INSTALL})`);
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(200);
    expect(installations()[0]!.connection_id).not.toBe("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  });

  it("releases the installation when the connection cannot be activated", async () => {
    // Another active connection in this workspace already holds acme's account.
    db.exec(`INSERT INTO integrations_connections (id, org_id, provider, status, external_account_id) VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '${ORG}', 'github', 'active', '${ACME_INSTALL * 10}')`);
    const state = await start(e);
    expect((await call(e, "POST", completePath(), ADA, { state, installationId: ACME_INSTALL, code: "ada-code" })).status).toBe(409);
    expect(installations()).toEqual([{ installation_id: ACME_INSTALL, connection_id: null }]);
  });

  it("refuses at the ingress a state whose connection does not match the pending row", async () => {
    const state = await start(e);
    db.exec("UPDATE integrations_connections SET org_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'");
    const res = await setup({ installation_id: ACME_INSTALL, code: "ada-code", state });
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });
});
