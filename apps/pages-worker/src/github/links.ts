// keeper-automation KU-7 (design §5.2): pull requests in database rows.
//
// Writing a pull-request URL leaves a link that is due (packages/db,
// githubStatements), and the workspace's scheduler asks integrations-worker,
// which holds the GitHub App, what the pull request is like. When GitHub
// tells of a change, integrations-worker says only WHICH pull requests
// changed; the links become due again and are asked about the same way. So
// what is stored is always GitHub's answer, never an event's, which can come
// late or out of order.

import {
  GITHUB_CHANGES_MAX,
  GITHUB_PR_STATES,
  GITHUB_PULL_REQUEST_PATH,
  GITHUB_PULL_REQUESTS_CHANGED_PATH,
  githubPullRequest,
  isGithubRepo,
  type GithubChange,
  type GithubPullRequestAnswer,
  type GithubPullRequestFacts,
} from "@saas/contracts/github";
import { createSqlExecutor, executeBatch, type SqlExecutor } from "@saas/db/d1";
import { createGithubLinksRepository, githubAnswerStatement, type GithubLink, type GithubMode, type ValueWrite } from "@saas/db/databases";
import { asUuid, isUuid, type Uuid } from "@saas/db/ids";
import { workspaceAccess } from "../access.js";
import { matchGithub } from "../automations/match.js";
import { metered, type Meter } from "../automations/meter.js";
import type { ActorContext, PageRouteEnv } from "../authz.js";
import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { INTERNAL_CALLER_HEADER, INTERNAL_HOST } from "../handlers/agent-connections.js";
import { readSmallJsonObject, unavailable, type RouteContext } from "../handlers/shared.js";
import { wakeScheduler } from "../scheduler.js";

export { GITHUB_PULL_REQUESTS_CHANGED_PATH };

const LINKS_PER_ALARM = 20;
/** Stop asking after this long, so that a slow GitHub does not hold up the workspace's other work. */
const ASK_FOR_MS = 10_000;
const ASK_TIMEOUT_MS = 15_000;
/** The longest GitHub is taken at its word to wait. */
const WAIT_MAX_S = 60 * 60;
const RETRY_MINUTES = [1, 5, 30] as const;
/** A push sets off many checks: they are asked about together. */
const SETTLE_MS = 5_000;

/**
 * Whether the pull requests among `writes` are looked up: for a member of the
 * workspace, whose GitHub App it is. A guest who can edit a page could
 * otherwise read the titles of a private repository one number at a time, as
 * could an agent kept to one page and what is under it.
 */
export async function githubMode(
  env: Env,
  bindings: PageRouteEnv,
  actor: ActorContext,
  orgId: Uuid,
  requestId: string,
  writes: readonly ValueWrite[],
  mode: GithubMode,
): Promise<GithubMode | undefined> {
  if (!env.INTEGRATIONS_WORKER || actor.agent?.rootPageId || !writes.some((w) => w.property.type === "url" && githubPullRequest(w.value))) return undefined;
  return (await workspaceAccess(bindings, actor, orgId, requestId)).member ? mode : undefined;
}

/** The same for a request; an automation's own writes set off no other. */
export function githubModeFor(ctx: RouteContext, bindings: PageRouteEnv, writes: readonly ValueWrite[]): Promise<GithubMode | undefined> {
  return githubMode(ctx.env, bindings, ctx.actor, ctx.orgId, ctx.requestId, writes, ctx.origin === "automation" ? "quiet" : "on");
}

/** After the write: the scheduler asks about what is due. */
export function githubQueued(ctx: Pick<RouteContext, "env" | "orgId" | "execution">, mode: GithubMode | undefined): void {
  if (!mode) return;
  const wake = wakeScheduler(ctx.env, ctx.orgId);
  if (ctx.execution) ctx.execution.waitUntil(wake);
}

/** GitHub answered that it takes no more questions for a while. */
class Busy extends Error {
  constructor(readonly seconds: number) {
    super("busy");
  }
}

/** Undefined when integrations-worker or GitHub could not say. */
async function ask(env: Env, link: GithubLink): Promise<GithubPullRequestFacts | null | undefined> {
  try {
    const res = await env.INTEGRATIONS_WORKER!.fetch(`https://integrations.internal${GITHUB_PULL_REQUEST_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", [INTERNAL_CALLER_HEADER]: "pages-worker" },
      body: JSON.stringify({ orgId: link.orgId, repo: link.repo, number: link.number }),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    const busy = res.status === 503 ? Number(res.headers.get("retry-after")) || 0 : 0;
    if (busy > 0) throw new Busy(Math.min(busy, WAIT_MAX_S));
    if (!res.ok) return undefined;
    const facts = ((await res.json()) as { data?: GithubPullRequestAnswer }).data?.pullRequest;
    if (facts === null) return null;
    return facts && GITHUB_PR_STATES.includes(facts.state) ? facts : undefined;
  } catch (err) {
    if (err instanceof Busy) throw err;
    return undefined;
  }
}

async function store(executor: SqlExecutor, link: GithubLink, facts: GithubPullRequestFacts | null): Promise<void> {
  const at = new Date().toISOString();
  const changed = facts !== null && facts.state !== link.state && !link.quiet;
  // The runs are last: they check that the row still points at it.
  await executeBatch(executor, [githubAnswerStatement(link, facts, at), ...(changed ? await matchGithub(executor, link, facts.state) : [])]);
}

/** The scheduler's part: the links that are due, asked about and stored. */
export async function checkDueLinks(given: Env, orgId: Uuid, now: Date = new Date(), meter: Meter = metered(given)): Promise<void> {
  const env = meter.env;
  if (!env.PLATFORM_DB || !env.INTEGRATIONS_WORKER) return;
  const executor = createSqlExecutor(env.PLATFORM_DB);
  try {
    const repo = createGithubLinksRepository(executor);
    const answers = new Map<string, GithubPullRequestFacts | null | undefined>();
    const started = Date.now();
    for (const link of await repo.due(orgId, now.toISOString(), LINKS_PER_ALARM)) {
      if (meter.spent() || Date.now() - started > ASK_FOR_MS) return;
      const key = `${link.repo}#${link.number}`;
      try {
        if (!answers.has(key)) answers.set(key, await ask(env, link));
        const facts = answers.get(key);
        if (facts !== undefined) {
          await store(executor, link, facts);
          continue;
        }
      } catch (err) {
        if (err instanceof Busy) return await repo.postpone(orgId, now.toISOString(), new Date(now.getTime() + err.seconds * 1000).toISOString());
        // One link that cannot be stored must not keep the others from their turn.
        console.warn(JSON.stringify({ msg: "a pull request could not be stored", error: err instanceof Error ? err.message : String(err) }));
      }
      const wait = RETRY_MINUTES[link.attempts];
      await repo.retry(link, wait === undefined ? null : new Date(now.getTime() + wait * 60_000).toISOString());
    }
  } finally {
    await executor.dispose();
  }
}

function isChange(raw: unknown): raw is GithubChange {
  const c = raw as Partial<GithubChange> | null;
  return (
    typeof c === "object" && c !== null &&
    (c.repo === null || isGithubRepo(c.repo)) &&
    (c.numbers === null || (Array.isArray(c.numbers) && c.numbers.length <= 100 && c.numbers.every((n) => Number.isInteger(n) && n > 0))) &&
    (c.headSha === undefined || (typeof c.headSha === "string" && /^[0-9a-f]{40,64}$/.test(c.headSha)))
  );
}

/** `POST /v1/internal/pages/github/pull-requests`: only integrations-worker, over its binding (api-edge never forwards the caller header). */
export async function handlePullRequestsChanged(request: Request, env: Env, requestId: string, execution?: ExecutionContext): Promise<Response> {
  if (new URL(request.url).hostname !== INTERNAL_HOST || request.headers.get(INTERNAL_CALLER_HEADER) !== "integrations-worker") {
    return errorResponse("not_found", "Not found", 404, requestId);
  }
  if (!env.PLATFORM_DB) return unavailable(requestId);
  const body = await readSmallJsonObject(request, requestId);
  if (body instanceof Response) return body;
  const { orgId, changes } = body;
  const ok =
    typeof orgId === "string" && isUuid(orgId) &&
    Array.isArray(changes) && changes.length > 0 && changes.length <= GITHUB_CHANGES_MAX && changes.every(isChange);
  if (!ok) return validationError(requestId, { body: ["orgId and changes are required"] });
  try {
    const links = createGithubLinksRepository(createSqlExecutor(env.PLATFORM_DB));
    const any = await links.changed(orgId, changes as GithubChange[], new Date(Date.now() + SETTLE_MS).toISOString());
    if (any) githubQueued({ env, orgId: asUuid(orgId), ...(execution ? { execution } : {}) }, "on");
    return successResponse({ ok: true }, requestId);
  } catch {
    return unavailable(requestId);
  }
}

