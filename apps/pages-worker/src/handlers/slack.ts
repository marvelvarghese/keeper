// keeper-automation KU-6: a workspace's Slack channels (design §5.1).
//
//   GET    /slack-destinations              a member: names, for the automation builder
//   POST   /slack-destinations              owners and admins
//   PATCH  /slack-destinations/{id}         owners and admins: its name, or another URL
//   DELETE /slack-destinations/{id}         owners and admins
//   POST   /slack-destinations/{id}/test    owners and admins: one line, now
//
// An agent connection has none of them. No route answers with a URL.

import { SLACK_DESTINATION_ID_RE, SLACK_LIMITS, slackName, slackWebhookUrl, type PublicSlackDestination } from "@saas/contracts/slack";
import { createSqlExecutor, type SqlExecutor } from "@saas/db/d1";
import { createSlackRepository, type SlackDestination, type SlackRepository } from "@saas/db/databases";
import { workspaceAccess } from "../access.js";
import { effectiveActorId } from "../agent-scope.js";
import { denied, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { NoSecretKey, sealSecret } from "../secret-box.js";
import { appendSlackEvent } from "../slack/events.js";
import { sendToSlack, slackPlace } from "../slack/send.js";
import { pageNotFound, readSmallJsonObject, unavailable, type RouteContext } from "./shared.js";

/** A test waits this long for its turn behind automations' messages. */
const TEST_WAIT_MS = 2_000;
const BAD_URL = "Must be a Slack incoming-webhook URL: https://hooks.slack.com/services/…";
const BAD_NAME = `Give it a name of at most ${SLACK_LIMITS.name} characters, not its URL`;

export function toPublicSlackDestination(d: SlackDestination): PublicSlackDestination {
  return { id: d.id, name: d.name, enabled: d.disabledAt === null, disabledReason: d.disabledReason, createdAt: d.createdAt, lastUsedAt: d.lastUsedAt };
}

interface SlackContext {
  repo: SlackRepository;
  executor: SqlExecutor;
}

async function withSlack(ctx: RouteContext, who: "member" | "manager", run: (c: SlackContext) => Promise<Response>): Promise<Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (ctx.actor.agent) return denied(ctx.requestId);
  const workspace = await workspaceAccess(bindings, ctx.actor, ctx.orgId, ctx.requestId);
  if (!workspace.member || (who === "manager" && workspace.level !== "full")) return denied(ctx.requestId);
  const executor = createSqlExecutor(bindings.db);
  try {
    return await run({ repo: createSlackRepository(executor), executor });
  } catch (err) {
    if (err instanceof NoSecretKey) console.warn(JSON.stringify({ msg: "KEEPER_SECRET_KEY is not set: no Slack channel can be added" }));
    return unavailable(ctx.requestId);
  }
}

function withDestination(ctx: RouteContext, id: string, run: (c: SlackContext & { destination: SlackDestination }) => Promise<Response>): Promise<Response> {
  return withSlack(ctx, "manager", async (c) => {
    const destination = SLACK_DESTINATION_ID_RE.test(id) ? await c.repo.get(ctx.orgId, id) : null;
    return destination ? run({ ...c, destination }) : pageNotFound(ctx.requestId);
  });
}

const by = (ctx: RouteContext) => ({ actorType: ctx.actor.subjectType, actorId: ctx.actor.subjectId, requestId: ctx.requestId });

async function answer(ctx: RouteContext, repo: SlackRepository, id: string, status = 200): Promise<Response> {
  const d = await repo.get(ctx.orgId, id);
  return d ? successResponse({ destination: toPublicSlackDestination(d) }, ctx.requestId, status) : pageNotFound(ctx.requestId);
}

export function handleListSlackDestinations(ctx: RouteContext): Promise<Response> {
  return withSlack(ctx, "member", async ({ repo }) => successResponse({ destinations: (await repo.list(ctx.orgId)).map(toPublicSlackDestination) }, ctx.requestId));
}

export async function handleCreateSlackDestination(ctx: RouteContext): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  return withSlack(ctx, "manager", async ({ repo, executor }) => {
    const name = slackName(body.name);
    if (!name) return validationError(ctx.requestId, { name: [BAD_NAME] });
    const url = slackWebhookUrl(body.url);
    if (!url) return validationError(ctx.requestId, { url: [BAD_URL] });
    const d = { id: `slk_${crypto.randomUUID().replace(/-/g, "")}`, orgId: ctx.orgId, name, createdBy: effectiveActorId(ctx.actor), createdAt: new Date().toISOString() };
    if (!(await repo.create({ ...d, urlEnc: await sealSecret(ctx.env, slackPlace(d), url) }, SLACK_LIMITS.perWorkspace))) {
      return errorResponse("conflict", `A workspace has at most ${SLACK_LIMITS.perWorkspace} Slack channels`, 409, ctx.requestId);
    }
    await appendSlackEvent(executor, "slack.channel_added", d, by(ctx), `Added the Slack channel ${name}`);
    return answer(ctx, repo, d.id, 201);
  });
}

export async function handleUpdateSlackDestination(ctx: RouteContext, id: string): Promise<Response> {
  const body = await readSmallJsonObject(ctx.request, ctx.requestId);
  if (body instanceof Response) return body;
  return withDestination(ctx, id, async ({ repo, executor, destination }) => {
    const name = body.name === undefined ? undefined : slackName(body.name);
    if (name === null) return validationError(ctx.requestId, { name: [BAD_NAME] });
    const url = body.url === undefined ? undefined : slackWebhookUrl(body.url);
    if (url === null) return validationError(ctx.requestId, { url: [BAD_URL] });
    if (name === undefined && url === undefined) return validationError(ctx.requestId, { body: ["Send a name or a url"] });
    const urlEnc = url === undefined ? undefined : await sealSecret(ctx.env, slackPlace(destination), url);
    if (!(await repo.update(ctx.orgId, id, { ...(name !== undefined ? { name } : {}), ...(urlEnc !== undefined ? { urlEnc } : {}) }))) return pageNotFound(ctx.requestId);
    const after = { ...destination, name: name ?? destination.name };
    await appendSlackEvent(executor, "slack.channel_changed", after, by(ctx), `Changed the Slack channel ${after.name}`, { newUrl: url !== undefined });
    return answer(ctx, repo, id);
  });
}

export function handleDeleteSlackDestination(ctx: RouteContext, id: string): Promise<Response> {
  return withDestination(ctx, id, async ({ repo, executor, destination }) => {
    if (!(await repo.delete(ctx.orgId, id))) return pageNotFound(ctx.requestId);
    await appendSlackEvent(executor, "slack.channel_removed", destination, by(ctx), `Removed the Slack channel ${destination.name}`);
    return successResponse({ id, deleted: true }, ctx.requestId);
  });
}

/** One line, to see that it works. It turns a channel on again that Slack had said was gone. */
export function handleTestSlackDestination(ctx: RouteContext, id: string): Promise<Response> {
  return withDestination(ctx, id, async ({ repo, executor, destination }) => {
    const result = await sendToSlack(ctx.env, repo, destination, { text: "Keeper can post here. This is a test." }, TEST_WAIT_MS);
    if (!result.ok && "busy" in result) return errorResponse("rate_limited", "Slack takes one message a second. Try again in a moment", 429, ctx.requestId);
    const after = await repo.get(ctx.orgId, id);
    if (!after) return pageNotFound(ctx.requestId);
    if (!result.ok && result.turnedOff) {
      await appendSlackEvent(executor, "slack.channel_turned_off", destination, { ...by(ctx), actorType: "system", actorId: "pages-worker" }, `Turned off the Slack channel ${destination.name}`, { reason: after.disabledReason });
    }
    return successResponse({ destination: toPublicSlackDestination(after), sent: result.ok, problem: result.ok ? null : result.problem }, ctx.requestId);
  });
}
