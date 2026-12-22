// keeper-automation KU-7: what a pull request is like, for pages-worker, and
// telling pages-worker which ones changed.

import { drainInboundDeliveries } from "@integrations-worker/drain";
import { normalizeScmEvent } from "@integrations-worker/normalize";
import { forgetInstallations, handleReadPullRequest } from "@integrations-worker/handlers/pull-request";
import { route } from "@integrations-worker/router";
import type { Env } from "@integrations-worker/env";
import type { SqlExecutor, SqlExecutorResult, SqlRow } from "@saas/db/d1";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONNECTION = "33333333-3333-4333-8333-333333333333";
const INSTALLATION = 9912345;
const NOW = "2026-06-11T10:00:00.000Z";
const SHA = "c".repeat(40);

beforeEach(() => forgetInstallations());

let pem = "";
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as CryptoKeyPair;
  const bytes = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...bytes)).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}, 30_000);

const env = (more: Record<string, unknown> = {}): Env => ({ ENVIRONMENT: "test", GITHUB_APP_ID: "4242", GITHUB_APP_PRIVATE_KEY: pem, SECRET_ENCRYPTION_KEY: "ab".repeat(32), ...more }) as unknown as Env;
const connection = (over: Record<string, unknown> = {}) => ({ id: CONNECTION, org_id: ORG, provider: "github", status: "active", display_name: "acme", created_by: null, connected_at: NOW, created_at: NOW, updated_at: NOW, ...over });
const installation = (over: Record<string, unknown> = {}) => ({ id: "inst", connection_id: CONNECTION, installation_id: String(INSTALLATION), account_login: "acme", account_id: "42", account_type: "Organization", repository_selection: "selected", permissions: {}, events: [], suspended_at: null, created_at: NOW, updated_at: NOW, ...over });

/** `connections` are the workspace's own: every read of them is scoped by it. */
function executor(connections: Array<Record<string, unknown>>, installs: Array<Record<string, unknown>> = [installation()]): SqlExecutor {
  return {
    async execute<T extends SqlRow = SqlRow>(text: string, params: unknown[] = []): Promise<SqlExecutorResult<T>> {
      let rows: Array<Record<string, unknown>> = [];
      if (text.includes("FROM integrations_connections")) {
        expect(params[0]).toBe(ORG);
        rows = connections.filter((c) => !/AND id = \$2/.test(text) || c.id === params[1]);
      } else if (text.includes("FROM integrations_github_installations")) rows = installs;
      return { rows: rows as unknown as T[], rowCount: rows.length };
    },
  };
}

type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };
function githubApi(answers: Record<string, Answer | ((url: URL) => Answer)>) {
  const calls: Array<{ path: string; authorization: string }> = [];
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    expect(url.origin).toBe("https://api.github.com");
    calls.push({ path: url.pathname, authorization: new Headers(init?.headers).get("authorization") ?? "" });
    if (url.pathname.endsWith("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {} }, { status: 201 });
    const found = answers[url.pathname];
    const a = typeof found === "function" ? found(url) : (found ?? { status: 404, body: {} });
    return Response.json(a.body ?? {}, { status: a.status ?? 200, headers: a.headers ?? {} });
  };
  return { calls, fetchImpl };
}
const REPO = "/repos/acme/store";
const base = (pr: Record<string, unknown> = {}, checks: unknown[] = []): Record<string, Answer> => ({
  [`${REPO}/installation`]: { body: { id: INSTALLATION } },
  [`${REPO}/pulls/7`]: { body: { title: "Add a cart", state: "open", draft: false, merged: false, head: { sha: SHA }, ...pr } },
  [`${REPO}/commits/${SHA}/check-runs`]: { body: { check_runs: checks } },
});
const request = (body: unknown = { orgId: ORG, repo: "acme/store", number: 7 }, caller = "pages-worker", host = "integrations.internal") =>
  new Request(`https://${host}/v1/internal/integrations/github/pull-request`, { method: "POST", headers: { "content-type": "application/json", "x-internal-caller": caller }, body: JSON.stringify(body) });
async function read(answers: Record<string, Answer | ((url: URL) => Answer)>, opts: { db?: SqlExecutor; env?: Env } = {}) {
  const api = githubApi(answers);
  const res = await handleReadPullRequest(request(), opts.env ?? env(), "req", { executor: opts.db ?? executor([connection()]), fetchImpl: api.fetchImpl });
  return { status: res.status, retryAfter: res.headers.get("retry-after"), pullRequest: ((await res.json()) as { data?: { pullRequest: unknown } }).data?.pullRequest, calls: api.calls };
}

describe("reading one", () => {
  it("answers its title, state, checks and commit", async () => {
    const { pullRequest, calls } = await read(base());
    expect(pullRequest).toEqual({ repo: "acme/store", number: 7, title: "Add a cart", state: "open", checks: null, headSha: SHA });
    // The App asks who covers the repository; the installation reads it.
    expect(calls[0]).toMatchObject({ path: `${REPO}/installation`, authorization: expect.stringMatching(/^Bearer /) });
    expect(calls.at(-1)!.authorization).toBe("token ghs_x");
  });

  it("knows the four states", async () => {
    for (const [pr, state] of [[{ draft: true }, "draft"], [{ state: "closed" }, "closed"], [{ state: "closed", merged: true }, "merged"], [{ state: "closed", draft: true }, "closed"]] as const) {
      expect((await read(base(pr))).pullRequest).toMatchObject({ state });
    }
  });

  it("puts the checks together: a failure wins, then one still running", async () => {
    const done = (conclusion: string) => ({ status: "completed", conclusion });
    for (const [checks, word] of [
      [[done("success"), done("skipped"), done("neutral")], "success"],
      [[done("success"), { status: "in_progress", conclusion: null }], "pending"],
      [[{ status: "queued" }, done("failure")], "failure"],
      [[done("cancelled")], "failure"],
    ] as const) expect((await read(base({}, [...checks]))).pullRequest).toMatchObject({ checks: word });
    // A failure on the second page.
    const paged = { ...base(), [`${REPO}/commits/${SHA}/check-runs`]: (url: URL) => ({ body: { check_runs: url.searchParams.get("page") === "1" ? Array(100).fill(done("success")) : [done("failure")] } }) };
    expect((await read(paged)).pullRequest).toMatchObject({ checks: "failure" });
    // No permission to read checks: the rest still shows.
    expect((await read({ ...base(), [`${REPO}/commits/${SHA}/check-runs`]: { status: 403 } })).pullRequest).toMatchObject({ checks: null, state: "open" });
  });

  it("says nothing of a repository this workspace's installation does not cover", async () => {
    // Public, but the App is not on it: an installation token could read it all the same.
    const none = await read({ [`${REPO}/pulls/7`]: base()[`${REPO}/pulls/7`]! });
    expect([none.status, none.pullRequest]).toEqual([200, null]);
    expect(none.calls.map((c) => c.path)).toEqual([`${REPO}/installation`]);
    // Another workspace's installation, a suspended or revoked connection, one never completed.
    const others = connection({ id: "44444444-4444-4444-8444-444444444444" });
    for (const db of [executor([others]), executor([connection({ status: "suspended" }), others]), executor([connection()], []), executor([connection()], [installation({ connection_id: null })])]) {
      const r = await read(base(), { db });
      expect([r.status, r.pullRequest]).toEqual([200, null]);
      expect(r.calls.some((c) => c.path.includes("/pulls/"))).toBe(false);
    }
    // Not there.
    expect((await read({ [`${REPO}/installation`]: { body: { id: INSTALLATION } } })).pullRequest).toBeNull();
  });

  it("asks GitHub nothing for a workspace with no connection, App or not", async () => {
    const r = await read(base(), { db: executor([]), env: env({ GITHUB_APP_ID: undefined }) });
    expect([r.status, r.pullRequest, r.calls]).toEqual([200, null, []]);
  });

  it("no answer is not a no", async () => {
    for (const status of [401, 403, 429, 500]) {
      forgetInstallations();
      expect((await read({ ...base(), [`${REPO}/installation`]: { status } })).status).toBe(503);
      expect((await read({ ...base(), [`${REPO}/pulls/7`]: { status } })).status).toBe(503);
    }
    expect((await read(base(), { env: env({ GITHUB_APP_PRIVATE_KEY: undefined }) })).status).toBe(503);
  });

  it("GitHub's limit is no answer either, and says how long to wait", async () => {
    const checks = `${REPO}/commits/${SHA}/check-runs`;
    for (const path of [`${REPO}/installation`, `${REPO}/pulls/7`, checks]) {
      forgetInstallations();
      const at = async (status: number, headers: Record<string, string>) => read({ ...base(), [path]: { status, headers } });
      expect(await at(403, { "retry-after": "90" })).toMatchObject({ status: 503, retryAfter: "90" });
      const reset = await at(403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 1200) });
      expect(reset.status).toBe(503);
      expect(Math.abs(Number(reset.retryAfter) - 1200)).toBeLessThan(5);
      expect(await at(429, {})).toMatchObject({ status: 503, retryAfter: "60" });
    }
  });

  it("asks once in a while which installation covers a repository, but never keeps a no", async () => {
    await read(base());
    expect((await read(base())).calls.map((c) => c.path)).not.toContain(`${REPO}/installation`);
    forgetInstallations();
    expect((await read({})).pullRequest).toBeNull();
    expect((await read(base())).pullRequest).toMatchObject({ number: 7 });
    // Kept or not, another workspace still gets nothing.
    expect((await read(base(), { db: executor([connection({ id: "44444444-4444-4444-8444-444444444444" })]) })).pullRequest).toBeNull();
  });

  it("says what a renamed repository is called now", async () => {
    expect((await read(base({ base: { repo: { full_name: "Acme/Shop" } } }))).pullRequest).toMatchObject({ repo: "acme/shop", number: 7 });
  });

  it("is for pages-worker over its binding, and takes only a repository's name", async () => {
    const deps = { executor: executor([connection()]), fetchImpl: githubApi(base()).fetchImpl };
    for (const r of [request(undefined, "api-edge"), request(undefined, "pages-worker", "api.example.com")]) expect((await handleReadPullRequest(r, env(), "req", deps)).status).toBe(404);
    for (const repo of ["acme/../user", "acme", "acme/a/b", "acme/a?x=1", "acme/..", "../user"]) expect((await handleReadPullRequest(request({ orgId: ORG, repo, number: 7 }), env(), "req", deps)).status).toBe(422);
    expect((await handleReadPullRequest(request({ orgId: ORG, repo: "acme/store", number: "7" }), env(), "req", deps)).status).toBe(422);
    // Routed before anyone is asked who they are, and only as a POST.
    expect((await route(request(undefined, "api-edge"), env())).status).toBe(404);
    expect((await route(new Request("https://integrations.internal/v1/internal/integrations/github/pull-request"), env())).status).toBe(405);
  });
});

describe("telling pages-worker what changed", () => {
  const delivery = (over: Record<string, unknown>) => ({ id: "55555555-5555-4555-8555-555555555555", org_id: null, connection_id: null, provider: "github", delivery_key: "k", signature_ok: true, status: "received", attempts: 0, next_attempt_at: null, failure_reason: null, emitted_event_id: null, received_at: NOW, updated_at: NOW, ...over });
  const repo = { repository: { id: 777001, full_name: "Acme/Store" }, installation: { id: INSTALLATION } };
  const prEvent = { event_type: "pull_request", action: "closed", payload: { ...repo, pull_request: { number: 7, title: "t", merged: true, head: { ref: "f", sha: SHA }, base: { ref: "main" } } } };
  const checkEvent = (prs: unknown[]) => ({ event_type: "check_run", action: "completed", payload: { ...repo, check_run: { name: "ci", conclusion: "success", head_sha: SHA, pull_requests: prs } } });

  async function drain(row: Record<string, unknown> | Array<Record<string, unknown>>, pages: (body: unknown) => Response | Promise<Response>, appendFails = false) {
    const told: Array<{ url: string; caller: string | null; body: unknown }> = [];
    const db: SqlExecutor = {
      async execute<T extends SqlRow = SqlRow>(text: string): Promise<SqlExecutorResult<T>> {
        let rows: Array<Record<string, unknown>> = [];
        if (text.includes("FROM integrations_inbound_deliveries") || text.includes("UPDATE integrations_inbound_deliveries")) rows = [row].flat().map((r, i) => delivery({ ...r, id: `55555555-5555-4555-8555-55555555555${i}` }));
        else if (text.includes("integrations_github_installations")) rows = [installation()];
        else if (text.includes("FROM integrations_connections")) rows = [connection()];
        else if (text.includes("events_")) {
          if (appendFails) throw new Error("down");
          rows = [{ _event: {}, _audit: {} }];
        }
        return { rows: rows as unknown as T[], rowCount: rows.length };
      },
    };
    const PAGES_WORKER = {
      fetch: async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as unknown;
        told.push({ url, caller: new Headers(init.headers).get("x-internal-caller"), body });
        return pages(body);
      },
    };
    return { summary: await drainInboundDeliveries(db, env({ PAGES_WORKER }), { now: () => new Date(NOW) }), told };
  }
  const ok = () => Response.json({ data: { ok: true } });

  it("after a pull request's or a check's event is stored", async () => {
    const pr = await drain(prEvent, ok);
    expect(pr.summary.emitted).toBe(1);
    expect(pr.told).toEqual([{ url: "https://pages.internal/v1/internal/pages/github/pull-requests", caller: "integrations-worker", body: { orgId: ORG, changes: [{ repo: "acme/store", numbers: [7] }] } }]);
    expect((await drain(checkEvent([{ number: 7 }, { number: 9 }]), ok)).told[0]!.body).toEqual({ orgId: ORG, changes: [{ repo: "acme/store", numbers: [7, 9], headSha: SHA }] });
    expect((await drain(checkEvent([]), ok)).told[0]!.body).toEqual({ orgId: ORG, changes: [{ repo: "acme/store", numbers: [], headSha: SHA }] });
  });

  it("and after what the App can see changed", async () => {
    const everything = { orgId: ORG, changes: [{ repo: null, numbers: null }] };
    for (const action of ["deleted", "suspend", "unsuspend"]) {
      const { told } = await drain({ event_type: "installation", action, payload: { installation: { id: INSTALLATION } } }, ok);
      expect([action, told.map((t) => t.body)]).toEqual([action, [everything]]);
    }
    const repos = (added: unknown[], removed: unknown[]) => drain({ event_type: "installation_repositories", action: "added", payload: { installation: { id: INSTALLATION }, repositories_added: added, repositories_removed: removed } }, ok);
    expect((await repos([{ full_name: "Acme/New" }], [{ full_name: "Acme/Store" }])).told[0]!.body).toEqual({ orgId: ORG, changes: [{ repo: "acme/new", numbers: null }, { repo: "acme/store", numbers: null }] });
    expect((await repos(Array.from({ length: 101 }, (_, i) => ({ full_name: `acme/r${i}` })), [])).told[0]!.body).toEqual(everything);
  });

  it("in one call for a workspace, however many events", async () => {
    const { told, summary } = await drain([prEvent, checkEvent([{ number: 9 }])], ok);
    expect(summary.emitted).toBe(2);
    expect(told).toHaveLength(1);
    expect((told[0]!.body as { changes: unknown[] }).changes).toHaveLength(2);
  });

  it("not for other events, nor for one that was not stored", async () => {
    expect((await drain({ event_type: "push", action: null, payload: { ...repo, ref: "refs/heads/main", commits: [] } }, ok)).told).toHaveLength(0);
    expect((await drain(prEvent, ok, true)).told).toHaveLength(0);
  });

  it("and pages-worker failing does not fail the event", async () => {
    expect((await drain(prEvent, () => new Response("", { status: 503 }))).summary).toMatchObject({ emitted: 1, failed: 0, retried: 0 });
    expect((await drain(prEvent, () => Promise.reject(new Error("down")))).summary).toMatchObject({ emitted: 1, failed: 0, retried: 0 });
  });

  it("a pull request turned back into a draft is a change", () => {
    expect(normalizeScmEvent("pull_request", "converted_to_draft", { ...repo, pull_request: { number: 7, head: {}, base: {} } }, "org_x")?.type).toBe("scm.pull_request.updated");
  });
});
