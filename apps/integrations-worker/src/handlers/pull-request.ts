// keeper-automation KU-7 (design §5.2): what a pull request is like now, for
// pages-worker. The GitHub App's credentials stay in this worker.
//
// An installation's token reads any public repository, so whether the
// workspace's installation covers this one is asked first: GitHub says which
// installation a repository belongs to, and it must be one this workspace
// has connected. Anything else answers null, never another workspace's.

import type { GithubChecks, GithubPullRequestAnswer, GithubPullRequestFacts } from "@saas/contracts/github";
import { isGithubRepo } from "@saas/contracts/github";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { asUuid, isUuid } from "@saas/db/ids";
import { createIntegrationsRepository } from "@saas/db/integrations";
import type { Env } from "../env.js";
import { mintAppJwt, type FetchLike } from "../github-app.js";
import { errorResponse, notFound, successResponse, validationError } from "../http.js";
import { getPlatformInstallationToken } from "../installation-token.js";

const API = "https://api.github.com";
const TIMEOUT_MS = 8_000;
const CHECKS_PER_PAGE = 100;
const CHECKS_MAX_PAGES = 3;
const PASSED: ReadonlySet<unknown> = new Set(["success", "neutral", "skipped"]);

export interface PullRequestDeps {
  executor?: SqlExecutor;
  fetchImpl?: FetchLike;
}

/** GitHub could not be asked, or would not say now: not the same as "no". */
class Unavailable extends Error {
  constructor(
    message: string,
    /** GitHub's limit is reached: seconds until it takes more. */
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

/** Which installation a repository belongs to rarely changes, and asking uses the App's own allowance, which every workspace draws on. */
const COVERING_MS = 10 * 60_000;
const covering = new Map<string, { id: number; until: number }>();

/** For tests. */
export function forgetInstallations(): void {
  covering.clear();
}

async function installationOf(repoPath: string, appId: string, privateKey: string, fetchImpl: FetchLike): Promise<number | null> {
  const known = covering.get(repoPath);
  if (known && known.until > Date.now()) return known.id;
  const jwt = await mintAppJwt(appId, privateKey, Date.now());
  if (!jwt) throw new Unavailable("no app token");
  const id = (await read(`${repoPath}/installation`, `Bearer ${jwt}`, fetchImpl))?.id;
  if (typeof id !== "number") return null;
  if (covering.size >= 500) covering.clear();
  covering.set(repoPath, { id, until: Date.now() + COVERING_MS });
  return id;
}

/** Seconds to wait when the answer is GitHub's limit, not a refusal. */
function limited(res: Response): number | undefined {
  if (res.status !== 403 && res.status !== 429) return undefined;
  const after = Number(res.headers.get("retry-after"));
  if (after > 0) return Math.ceil(after);
  if (res.headers.get("x-ratelimit-remaining") === "0") return Math.max(60, Math.ceil(Number(res.headers.get("x-ratelimit-reset")) - Date.now() / 1000) || 60);
  return res.status === 429 ? 60 : undefined;
}

type Json = Record<string, unknown>;

/** GET, as JSON; null for a 404. */
async function read(path: string, authorization: string, fetchImpl: FetchLike): Promise<Json | null> {
  let res: Response;
  try {
    res = await fetchImpl(`${API}${path}`, {
      method: "GET",
      headers: { authorization, accept: "application/vnd.github+json", "user-agent": "keeper-integrations-worker" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Unavailable("no answer");
  }
  if (res.status === 404) return null;
  const wait = limited(res);
  if (wait !== undefined) throw new Unavailable("limit reached", wait);
  if (!res.ok) throw new Unavailable(`answered ${res.status}`);
  try {
    return (await res.json()) as Json;
  } catch {
    throw new Unavailable("not JSON");
  }
}

/** The commit's checks together: one failed is a failure, then one still running is pending. */
async function checksOf(repoPath: string, sha: string, authorization: string, fetchImpl: FetchLike): Promise<GithubChecks | null> {
  let seen = 0;
  let pending = false;
  for (let page = 1; page <= CHECKS_MAX_PAGES; page++) {
    let data: Json | null;
    try {
      data = await read(`${repoPath}/commits/${sha}/check-runs?filter=latest&per_page=${CHECKS_PER_PAGE}&page=${page}`, authorization, fetchImpl);
    } catch (err) {
      // The App may lack the permission to read checks; the rest is still worth showing.
      if (err instanceof Unavailable && err.message === "answered 403") return null;
      throw err;
    }
    const runs = Array.isArray(data?.check_runs) ? (data.check_runs as Json[]) : [];
    for (const run of runs) {
      seen += 1;
      if (run.status !== "completed") pending = true;
      else if (!PASSED.has(run.conclusion)) return "failure";
    }
    if (runs.length < CHECKS_PER_PAGE) break;
  }
  return seen === 0 ? null : pending ? "pending" : "success";
}

async function pullRequest(env: Env, executor: SqlExecutor, orgId: string, repo: string, number: number, fetchImpl: FetchLike): Promise<GithubPullRequestFacts | null> {
  const store = createIntegrationsRepository(executor);
  const connections = await store.listConnections(asUuid(orgId), { limit: 1, cursor: null }, { provider: "github", status: "active" });
  if (!connections.ok) throw new Unavailable("connections");
  // Nothing connected: GitHub is not asked.
  if (connections.value.items.length === 0) return null;
  if (!env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY) throw new Unavailable("not configured");
  const repoPath = `/repos/${repo}`;
  const installationId = await installationOf(repoPath, env.GITHUB_APP_ID, env.GITHUB_APP_PRIVATE_KEY, fetchImpl);
  if (installationId === null) return null;
  const installation = await store.getGithubInstallationByInstallationId(installationId);
  if (!installation.ok) {
    if (installation.error.kind === "not_found") return null;
    throw new Unavailable("installation");
  }
  if (!installation.value.connectionId) return null;
  const connection = await store.getConnection(asUuid(orgId), asUuid(installation.value.connectionId));
  if (!connection.ok) {
    if (connection.error.kind === "not_found") return null;
    throw new Unavailable("connection");
  }
  if (connection.value.status !== "active") return null;

  const token = await getPlatformInstallationToken(env, store, connection.value.id, installationId, Date.now(), fetchImpl);
  if (!token) throw new Unavailable("no installation token");
  const pr = await read(`${repoPath}/pulls/${number}`, `token ${token}`, fetchImpl);
  if (!pr) return null;
  const headSha = (pr.head as Json | undefined)?.sha;
  if (typeof headSha !== "string" || !/^[0-9a-f]{40,64}$/.test(headSha)) throw new Unavailable("no head commit");
  const now = String(((pr.base as Json | undefined)?.repo as Json | undefined)?.full_name ?? "").toLowerCase();
  return {
    repo: isGithubRepo(now) ? now : repo,
    number,
    title: String(pr.title ?? "").slice(0, 300),
    state: pr.merged === true ? "merged" : pr.state === "closed" ? "closed" : pr.draft === true ? "draft" : "open",
    checks: await checksOf(repoPath, headSha, `token ${token}`, fetchImpl),
    headSha,
  };
}

/** `POST /v1/internal/integrations/github/pull-request`: only pages-worker, over its binding (api-edge forwards neither the path nor the caller header). */
export async function handleReadPullRequest(request: Request, env: Env, requestId: string, deps?: PullRequestDeps): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== "integrations.internal" || request.headers.get("x-internal-caller") !== "pages-worker") return notFound(requestId, url.pathname);
  if (!env.PLATFORM_DB && !deps?.executor) return errorResponse("internal_error", "Database not configured", 503, requestId);
  let body: Json;
  try {
    body = (await request.json()) as Json;
  } catch {
    return errorResponse("bad_request", "Invalid JSON body", 400, requestId);
  }
  const { orgId, repo, number } = body ?? {};
  if (typeof orgId !== "string" || !isUuid(orgId) || !isGithubRepo(repo) || !Number.isInteger(number) || (number as number) < 1) {
    return validationError(requestId, { body: ["orgId, repo and number are required"] });
  }
  try {
    const found = await pullRequest(env, deps?.executor ?? createSqlExecutor(env.PLATFORM_DB!), orgId, repo, number as number, deps?.fetchImpl ?? ((input, init) => fetch(input, init)));
    return successResponse<GithubPullRequestAnswer>({ pullRequest: found }, requestId);
  } catch (err) {
    if (!(err instanceof Unavailable)) throw err;
    console.warn(JSON.stringify({ msg: "a pull request could not be read", reason: err.message }));
    const response = errorResponse("internal_error", "GitHub could not be asked", 503, requestId);
    if (err.retryAfter !== undefined) response.headers.set("retry-after", String(err.retryAfter));
    return response;
  }
}
