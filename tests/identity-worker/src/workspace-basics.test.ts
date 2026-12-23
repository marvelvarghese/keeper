/// <reference types="@cloudflare/workers-types" />
/**
 * KP-6 — identity's part of the workspace basics: the internal lookup that
 * names a page of members, and the sign-in that is there to accept an
 * invitation and so must not also make a workspace.
 */
import { createFakeRepository } from "./helpers/fake-repository";
import crypto from "node:crypto";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: crypto.webcrypto });
}
if (typeof globalThis.crypto.randomUUID !== "function") {
  (globalThis.crypto as unknown as { randomUUID: () => string }).randomUUID = () => crypto.randomUUID();
}

import type { Env } from "../../../apps/identity-worker/src/env";
import { route } from "../../../apps/identity-worker/src/router";
import { handleUsersLookup, isInternalRequest } from "../../../apps/identity-worker/src/handlers/users-lookup";
import { handleLoginComplete } from "../../../apps/identity-worker/src/handlers/login-complete";
import { handleOAuthStart } from "../../../apps/identity-worker/src/handlers/oauth-start";
import { handleOAuthCallback } from "../../../apps/identity-worker/src/handlers/oauth-callback";
import { ensureFirstWorkspace, parseSignInIntent } from "../../../apps/identity-worker/src/first-workspace";
import { signState, verifyState } from "../../../apps/identity-worker/src/oauth/state";
import type { OAuthProvider } from "../../../apps/identity-worker/src/oauth/providers";

const ADA = "11111111-1111-4111-8111-111111111111";
const BO = "22222222-2222-4222-8222-222222222222";
const pub = (uuid: string) => `usr_${uuid.replace(/-/g, "")}`;
const LOOKUP = "https://identity.internal/v1/internal/identity/users/lookup";

function seeded() {
  const repo = createFakeRepository();
  const at = new Date("2026-01-01T00:00:00.000Z");
  repo._users.set(ADA, { id: ADA, email: "Ada@Example.com", emailLower: "ada@example.com", displayName: "Ada", lastOrgSlug: null, status: "active", createdAt: at, updatedAt: at });
  repo._users.set(BO, { id: BO, email: "bo@example.com", emailLower: "bo@example.com", displayName: null, lastOrgSlug: null, status: "active", createdAt: at, updatedAt: at });
  return repo;
}

function lookup(body: unknown, opts: { url?: string; caller?: string | null; method?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.caller !== null) headers["x-internal-caller"] = opts.caller ?? "api-edge";
  const method = opts.method ?? "POST";
  return new Request(opts.url ?? LOOKUP, {
    method,
    headers,
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

const ENV = { ENVIRONMENT: "test", DEBUG_DELIVERY: "false" } as Env;
type Users = { data: { users: Array<{ id: string; email: string; displayName: string | null }> } };

describe("POST /v1/internal/identity/users/lookup", () => {
  it("returns the id, email and display name of the users that exist", async () => {
    const res = await handleUsersLookup(lookup({ userIds: [pub(BO), pub(ADA)] }), ENV, "req_1", { repo: seeded() });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Users;
    expect(json.data.users.sort((a, b) => a.email.localeCompare(b.email))).toEqual([
      { id: pub(ADA), email: "Ada@Example.com", displayName: "Ada" },
      { id: pub(BO), email: "bo@example.com", displayName: null },
    ]);
  });

  it("returns nothing for ids nobody has, and for ids that are not user ids", async () => {
    const asked: string[][] = [];
    const repo = seeded();
    const res = await handleUsersLookup(
      lookup({ userIds: [pub("33333333-3333-4333-8333-333333333333"), "sp_" + "a".repeat(32), "nonsense", pub(ADA), pub(ADA)] }),
      ENV,
      "req_1",
      { repo: { getUsersByIds: async (ids) => (asked.push(ids), repo.getUsersByIds(ids)) } },
    );
    const json = (await res.json()) as Users;
    expect(json.data.users.map((u) => u.id)).toEqual([pub(ADA)]);
    // Deduplicated, and only what parsed as a user id reached the database.
    expect(asked).toEqual([["33333333-3333-4333-8333-333333333333", ADA]]);
  });

  it("answers an empty list without touching the database", async () => {
    const res = await handleUsersLookup(lookup({ userIds: [] }), ENV, "req_1");
    expect(res.status).toBe(200);
    expect(((await res.json()) as Users).data.users).toEqual([]);
  });

  it("refuses a body that is not a list of strings, or is too long", async () => {
    const deps = { repo: seeded() };
    expect((await handleUsersLookup(lookup("{nope"), ENV, "r", deps)).status).toBe(400);
    expect((await handleUsersLookup(lookup({}), ENV, "r", deps)).status).toBe(422);
    expect((await handleUsersLookup(lookup({ userIds: "usr_x" }), ENV, "r", deps)).status).toBe(422);
    expect((await handleUsersLookup(lookup({ userIds: [1] }), ENV, "r", deps)).status).toBe(422);
    expect((await handleUsersLookup(lookup({ userIds: Array(101).fill(pub(ADA)) }), ENV, "r", deps)).status).toBe(422);
    expect((await handleUsersLookup(lookup({ userIds: Array(100).fill(pub(ADA)) }), ENV, "r", deps)).status).toBe(200);
  });

  it("returns no more than id, email and display name", async () => {
    const res = await handleUsersLookup(lookup({ userIds: [pub(ADA)] }), ENV, "req_1", { repo: seeded() });
    const json = (await res.json()) as Users;
    expect(Object.keys(json.data.users[0]!).sort()).toEqual(["displayName", "email", "id"]);
  });

  describe("is reachable only over the service binding", () => {
    const body = { userIds: [pub(ADA)] };
    const NOT_FOUND = "Route not found: /v1/internal/identity/users/lookup";

    it("accepts the binding's host with an allow-listed caller", () => {
      const req = lookup(body);
      expect(isInternalRequest(req, new URL(req.url))).toBe(true);
    });

    it.each([
      ["the worker's public workers.dev host", { url: "https://keeper-identity-worker-prod.cookpool.workers.dev/v1/internal/identity/users/lookup" }],
      ["a host that only starts like the binding's", { url: "https://identity.internal.evil.example/v1/internal/identity/users/lookup" }],
      ["localhost", { url: "http://localhost:8787/v1/internal/identity/users/lookup" }],
      ["no caller header", { caller: null }],
      ["a caller that is not allow-listed", { caller: "membership-worker" }],
      ["a caller in another case", { caller: "API-EDGE" }],
    ])("answers 404 on %s", async (_what, opts) => {
      const res = await route(lookup(body, opts), ENV);
      expect(res.status).toBe(404);
      const json = (await res.json()) as { error: { code: string; message: string } };
      expect(json.error.code).toBe("not_found");
      expect(json.error.message).toBe(NOT_FOUND);
    });

    it("answers a public caller 404 whatever the method, so the path does not show", async () => {
      const res = await route(
        lookup(body, { url: "https://keeper-identity-worker-prod.cookpool.workers.dev/v1/internal/identity/users/lookup", method: "GET" }),
        ENV,
      );
      expect(res.status).toBe(404);
    });

    it("routes an internal request to the handler", async () => {
      // No database bound: the handler is reached and says so.
      expect((await route(lookup(body), ENV)).status).toBe(503);
      expect((await route(lookup(body, { method: "GET" }), ENV)).status).toBe(405);
    });
  });
});

// ── Signing in to accept an invitation ──────────────────────────────────────

interface FetcherLike {
  fetch(input: string | Request | URL, init?: RequestInit): Promise<Response>;
}

function membership(): { fetcher: FetcherLike; calls: Array<{ method: string; url: string }> } {
  const calls: Array<{ method: string; url: string }> = [];
  return {
    calls,
    fetcher: {
      async fetch(input, init) {
        const method = init?.method ?? "GET";
        calls.push({ method, url: String(input) });
        return method === "GET"
          ? Response.json({ data: { organizations: [] }, meta: { requestId: "r", cursor: null } })
          : Response.json({ data: { organization: { id: "org_1" } } }, { status: 201 });
      },
    },
  };
}

const USER = { id: pub(ADA), email: "ada@example.com", displayName: "Ada" };

describe("parseSignInIntent", () => {
  it("reads absent as no intent and `invite` as invite", () => {
    expect(parseSignInIntent(undefined)).toEqual({ ok: true, intent: null });
    expect(parseSignInIntent(null)).toEqual({ ok: true, intent: null });
    expect(parseSignInIntent("invite")).toEqual({ ok: true, intent: "invite" });
  });

  it.each(["", "Invite", "invite ", "skip", "admin", true, 1, {}, ["invite"]])("refuses %p", (raw) => {
    expect(parseSignInIntent(raw)).toEqual({ ok: false });
  });
});

describe("ensureFirstWorkspace with an intent", () => {
  it("makes no workspace, and asks membership nothing, for an invite sign-in", async () => {
    const m = membership();
    await ensureFirstWorkspace({ FIRST_WORKSPACE: "true", SOLO_MODE: "false", MEMBERSHIP_WORKER: m.fetcher } as unknown as Env, "r", USER, "invite");
    expect(m.calls).toEqual([]);
  });

  it("still makes one for an ordinary sign-in", async () => {
    const m = membership();
    await ensureFirstWorkspace({ FIRST_WORKSPACE: "true", SOLO_MODE: "false", MEMBERSHIP_WORKER: m.fetcher } as unknown as Env, "r", USER);
    expect(m.calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  it("does not skip the Solo profile's personal organization", async () => {
    const m = membership();
    await ensureFirstWorkspace({ SOLO_MODE: "true", MEMBERSHIP_WORKER: m.fetcher } as unknown as Env, "r", USER, "invite");
    expect(m.calls.some((c) => c.method === "POST")).toBe(true);
  });
});

describe("POST /v1/auth/login/complete with an intent", () => {
  function complete(body: unknown): Request {
    return new Request("https://identity.internal/v1/auth/login/complete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it.each(["skip", "", 1, true, ["invite"]])("refuses intent %p with 422, before the code is looked at", async (intent) => {
    // No database bound: a request that got past validation would answer 503.
    const res = await handleLoginComplete(complete({ challengeId: "chl_x", code: "123456", intent }), ENV, "req_1");
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: { details: { fields: Record<string, string[]> } } };
    expect(json.error.details.fields).toEqual({ intent: ["Unknown intent"] });
  });

  it("accepts `invite` and an absent intent, and validates the rest as before", async () => {
    expect((await handleLoginComplete(complete({ challengeId: "chl_x", code: "123456", intent: "invite" }), ENV, "r")).status).toBe(503);
    expect((await handleLoginComplete(complete({ challengeId: "chl_x", code: "123456" }), ENV, "r")).status).toBe(503);
    // The intent excuses nothing: a bad code is still a bad code.
    const res = await handleLoginComplete(complete({ challengeId: "", code: "12", intent: "invite" }), ENV, "r");
    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: { details: { fields: Record<string, string[]> } } };
    expect(Object.keys(json.error.details.fields).sort()).toEqual(["challengeId", "code"]);
  });
});

describe("OAuth sign-in with an intent", () => {
  const SECRET = "state-secret-0123456789abcdef";
  const RETURN_TO = "http://localhost:3000/auth/callback";

  function oauthEnv(fetcher: FetcherLike): Env {
    return {
      ENVIRONMENT: "local",
      DEBUG_DELIVERY: "true",
      GITHUB_OAUTH_CLIENT_ID: "client-abc",
      GITHUB_OAUTH_CLIENT_SECRET: "secret-xyz",
      OAUTH_STATE_SECRET: SECRET,
      OAUTH_REDIRECT_BASE_URL: "http://localhost:8787",
      OAUTH_ALLOWED_CONSOLE_ORIGINS: "http://localhost:3000",
      SOLO_MODE: "false",
      FIRST_WORKSPACE: "true",
      MEMBERSHIP_WORKER: fetcher,
    } as unknown as Env;
  }

  function start(intent?: string): Request {
    const url = new URL("http://localhost:8787/v1/auth/oauth/github/start");
    url.searchParams.set("return_to", RETURN_TO);
    if (intent !== undefined) url.searchParams.set("intent", intent);
    return new Request(url.toString());
  }

  const provider: OAuthProvider = {
    id: "github",
    displayName: "GitHub",
    buildAuthorizeUrl: ({ state }) => `https://github.com/login/oauth/authorize?state=${encodeURIComponent(state)}`,
    exchangeCode: async () => "access-token",
    fetchIdentity: async () => ({ subject: "555", email: "ada@example.com", emailVerified: true, displayName: "Ada" }),
  };

  async function roundTrip(intent?: string) {
    const m = membership();
    const env = oauthEnv(m.fetcher);
    const started = await handleOAuthStart(start(intent), env, "req_start");
    expect(started.status).toBe(302);
    const nonce = /sp_oauth_state=([0-9a-f]+)/.exec(started.headers.get("set-cookie")!)![1]!;
    const state = new URL(started.headers.get("location")!).searchParams.get("state")!;
    const cb = new URL("http://localhost:8787/v1/auth/oauth/github/callback");
    cb.searchParams.set("code", "abc");
    cb.searchParams.set("state", state);
    const repo = createFakeRepository();
    const res = await handleOAuthCallback(
      new Request(cb.toString(), { headers: { cookie: `sp_oauth_state=${nonce}` } }),
      env,
      "req_cb",
      { repo, provider },
    );
    return { res, repo, calls: m.calls, state };
  }

  it("signs the person in and makes no workspace when the sign-in began from an invitation", async () => {
    const { res, repo, calls, state } = await roundTrip("invite");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("token=");
    expect(repo._users.size).toBe(1);
    expect(repo._sessions.size).toBe(1);
    expect(calls).toEqual([]);
    expect((await verifyState(state, SECRET, Date.now()))?.i).toBe("invite");
  });

  it("makes the workspace on an ordinary sign-in", async () => {
    const { calls, state } = await roundTrip();
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(await verifyState(state, SECRET, Date.now())).not.toHaveProperty("i");
  });

  it("refuses to start with an intent it does not know", async () => {
    const res = await handleOAuthStart(start("skip"), oauthEnv(membership().fetcher), "req_1");
    expect(res.status).toBe(422);
    expect(res.headers.get("location")).toBeNull();
  });

  it("rejects a signed state whose intent is not a known one", async () => {
    const forged = await signState(
      { n: "abc", p: "github", r: RETURN_TO, exp: Date.now() + 60_000, i: "skip" as never },
      SECRET,
    );
    expect(await verifyState(forged, SECRET, Date.now())).toBeNull();
  });

  it("does not accept an intent added to a state after it was signed", async () => {
    const signed = await signState({ n: "abc", p: "github", r: RETURN_TO, exp: Date.now() + 60_000 }, SECRET);
    const [, sig] = signed.split(".");
    const tampered = Buffer.from(JSON.stringify({ n: "abc", p: "github", r: RETURN_TO, exp: Date.now() + 60_000, i: "invite" }))
      .toString("base64url");
    expect(await verifyState(`${tampered}.${sig}`, SECRET, Date.now())).toBeNull();
  });
});
