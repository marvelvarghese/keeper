// The recording rules' routes (keeper-consent KW-3, design §3). What a rule
// means is src/rules.ts.
//
//   GET, POST     …/recording-rules
//   PATCH, DELETE …/recording-rules/{id}
//   GET, POST     …/meetings/{id}/recording-check
//
// The rules are for whoever manages the workspace's security (KT-5): 404 to
// everyone else, as if there were none. Every change is in the audit log, in
// the same batch. The check is for whoever may record the meeting.

import {
  RECORDING_RULE_ACTIONS,
  RECORDING_RULE_MESSAGE_MAX_LENGTH,
  RECORDING_RULE_TERMS_MAX,
  RECORDING_RULE_WORD_MAX_LENGTH,
  RECORDING_RULES_MAX,
  type DeleteRecordingRuleResponse,
  type ListRecordingRulesResponse,
  type PublicRecordingRule,
  type RecordingCheckResponse,
  type RecordingRuleAction,
  type RecordingRuleResponse,
  type RecordingRuleWhen,
} from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { EVENT_PARAMS, eventWithAuditStatements } from "@saas/db/events";
import type { Uuid } from "@saas/db/ids";
import { createRecordingRulesRepository, type RecordingRule } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings, type MeetingRouteEnv } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { orgPublicId, parseRulePublicId, rulePublicId } from "../ids.js";
import { foldText, mayRecord, toVerdict } from "../rules.js";
import { accessibleMeeting, refusesRecording } from "./audio.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

const BODY_MAX_BYTES = 32 * 1024;

function toPublicRule(rule: RecordingRule): PublicRecordingRule {
  return {
    id: rulePublicId(rule.id),
    action: rule.action,
    when: rule.when,
    message: rule.message,
    updatedBy: rule.updatedBy,
    createdAt: rule.createdAt.toISOString(),
    updatedAt: rule.updatedAt.toISOString(),
  };
}

// ── What a rule may be ───────────────────────────────────────

const DOMAIN_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** `@Acme.com` and `someone@acme.com` are `acme.com`; other scripts in their DNS form. Null when it is no domain. */
export function readDomain(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 320) return null;
  const typed = value.trim().toLowerCase().split("@").at(-1)!.replace(/\.$/, "");
  let host: string;
  try {
    host = new URL(`https://${typed}`).hostname;
  } catch {
    return null;
  }
  // Only what was typed as a name: no port, path or address in it.
  return !/[/:?#\s]/.test(typed) && DOMAIN_RE.test(host) && !/^[\d.]+$/.test(host) ? host : null;
}

function terms<T>(raw: unknown, read: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > RECORDING_RULE_TERMS_MAX) return null;
  const list = raw.map(read);
  return list.includes(null) ? null : [...new Set(list as T[])];
}

function readWord(value: unknown): string | null {
  if (typeof value !== "string" || value.length > RECORDING_RULE_WORD_MAX_LENGTH) return null;
  const word = value.replace(/\s+/g, " ").trim();
  return foldText(word).length > 0 ? word : null;
}

function readWhen(raw: unknown): RecordingRuleWhen | string {
  const when = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  switch (when.kind) {
    case "outside":
    case "no_event":
      return { kind: when.kind };
    case "domain": {
      const domains = terms(when.domains, readDomain);
      return domains ? { kind: "domain", domains } : `Must have 1 to ${RECORDING_RULE_TERMS_MAX} domains, such as acme.com`;
    }
    case "title": {
      const words = terms(when.words, readWord);
      return words ? { kind: "title", words } : `Must have 1 to ${RECORDING_RULE_TERMS_MAX} words or phrases of at most ${RECORDING_RULE_WORD_MAX_LENGTH} characters`;
    }
    default:
      return "Must be of kind outside, domain, title or no_event";
  }
}

type RuleFields = { action: RecordingRuleAction; when: RecordingRuleWhen; message: string | null };

/** The rule asked for, from the body over what there was. */
function readRule(body: Record<string, unknown>, before: RuleFields | null): RuleFields | Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  let { action, when, message } = before ?? { action: undefined, when: undefined, message: null };
  if (body.action !== undefined || !before) {
    action = RECORDING_RULE_ACTIONS.find((a) => a === body.action);
    if (!action) fields.action = [`Must be one of: ${RECORDING_RULE_ACTIONS.join(", ")}`];
  }
  if (body.when !== undefined || !before) {
    const read = readWhen(body.when);
    if (typeof read === "string") fields.when = [read];
    else when = read;
  }
  if (body.message !== undefined) {
    if (body.message === null) message = null;
    else if (typeof body.message === "string" && body.message.length <= RECORDING_RULE_MESSAGE_MAX_LENGTH) message = body.message.trim() || null;
    else fields.message = [`Must be a text of at most ${RECORDING_RULE_MESSAGE_MAX_LENGTH} characters, or null`];
  }
  return Object.keys(fields).length > 0 || !action || !when ? fields : { action, when, message };
}

function isRule(read: RuleFields | Record<string, string[]>): read is RuleFields {
  return typeof (read as RuleFields).action === "string";
}

// ── The audit log ────────────────────────────────────────────

const ACTIONS: Record<RecordingRuleAction, string> = { warn: "warn before recording", confirm: "ask for a confirmation before recording", block: "do not record" };

/** `do not record meetings with someone at acme.com` */
export function describeRule({ action, when }: Pick<RuleFields, "action" | "when">): string {
  const list = (items: string[]) => (items.length > 3 ? `${items.slice(0, 3).join(", ")} and ${items.length - 3} more` : items.join(", "));
  const which =
    when.kind === "outside" ? "with someone from outside" : when.kind === "domain" ? `with someone at ${list(when.domains)}` : when.kind === "title" ? `with "${list(when.words)}" in the title` : "without a calendar event";
  return `${ACTIONS[action]} meetings ${which}`;
}

function audit(ctx: RouteContext, type: "added" | "updated" | "deleted", id: Uuid, description: string, payload: Record<string, unknown>) {
  const input = {
    event: {
      id: crypto.randomUUID(),
      type: `workspace.recording_rule.${type}`,
      version: 1,
      source: "meetings-worker",
      occurredAt: new Date(),
      actorType: ctx.actor.subjectType,
      actorId: ctx.actor.subjectId,
      orgId: ctx.orgId,
      subjectKind: "recording_rule",
      subjectId: rulePublicId(id),
      subjectName: null,
      requestId: ctx.requestId,
      payload: { orgId: orgPublicId(ctx.orgId), ruleId: rulePublicId(id), ...payload },
    },
    audit: { id: crypto.randomUUID(), category: "security", description },
  };
  // Only while the rule is there: two who delete it at once leave one entry.
  return eventWithAuditStatements(input, { where: `EXISTS (SELECT 1 FROM kw_rules WHERE org_id = $${EVENT_PARAMS + 1} AND id = $${EVENT_PARAMS + 2})`, params: [ctx.orgId, id] });
}

// ── The rules ────────────────────────────────────────────────

async function manager(ctx: RouteContext): Promise<MeetingRouteEnv | Response> {
  const bindings = requireBindings(ctx.env, ctx.requestId);
  if (bindings instanceof Response) return bindings;
  if (ctx.actor.subjectType !== "user" || !(await isAllowed(bindings, ctx.actor, ctx.orgId, ["organization.security.manage"], ctx.requestId))) {
    return notFoundResponse(ctx.requestId);
  }
  return bindings;
}

export async function handleListRules(ctx: RouteContext): Promise<Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const rules = await createRecordingRulesRepository(createSqlExecutor(bindings.db)).listRules(ctx.orgId);
  if (!rules.ok) return unavailable(ctx.requestId);
  return successResponse({ rules: rules.value.map(toPublicRule) } satisfies ListRecordingRulesResponse, ctx.requestId);
}

export async function handleCreateRule(ctx: RouteContext): Promise<Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const body = await readJsonObject(ctx.request, ctx.requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const asked = readRule(body, null);
  if (!isRule(asked)) return validationError(ctx.requestId, asked);
  const id = crypto.randomUUID() as Uuid;
  const made = await createRecordingRulesRepository(createSqlExecutor(bindings.db)).createRule(
    { id, orgId: ctx.orgId, ...asked, actor: ctx.actor.subjectId, at: new Date(), max: RECORDING_RULES_MAX },
    audit(ctx, "added", id, `Added a recording rule: ${describeRule(asked)}`, { after: asked }),
  );
  if (!made.ok) return unavailable(ctx.requestId);
  if (!made.value) return errorResponse("conflict", `A workspace has at most ${RECORDING_RULES_MAX} recording rules`, 409, ctx.requestId);
  return successResponse({ rule: toPublicRule(made.value) } satisfies RecordingRuleResponse, ctx.requestId, 201);
}

/** The rule named in the path, for whoever manages them. */
async function existing(ctx: RouteContext, rawId: string): Promise<{ bindings: MeetingRouteEnv; rule: RecordingRule } | Response> {
  const bindings = await manager(ctx);
  if (bindings instanceof Response) return bindings;
  const id = parseRulePublicId(rawId);
  if (!id) return notFoundResponse(ctx.requestId);
  const rules = await createRecordingRulesRepository(createSqlExecutor(bindings.db)).listRules(ctx.orgId);
  if (!rules.ok) return unavailable(ctx.requestId);
  const rule = rules.value.find((r) => r.id === id);
  return rule ? { bindings, rule } : notFoundResponse(ctx.requestId);
}

export async function handleUpdateRule(ctx: RouteContext, rawId: string): Promise<Response> {
  const found = await existing(ctx, rawId);
  if (found instanceof Response) return found;
  const body = await readJsonObject(ctx.request, ctx.requestId, BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const { rule } = found;
  const before = { action: rule.action, when: rule.when, message: rule.message };
  const asked = readRule(body, before);
  if (!isRule(asked)) return validationError(ctx.requestId, asked);
  // Nothing changed: what was confirmed for it still counts.
  if (JSON.stringify(asked) === JSON.stringify(before)) return successResponse({ rule: toPublicRule(rule) } satisfies RecordingRuleResponse, ctx.requestId);
  const changed = await createRecordingRulesRepository(createSqlExecutor(found.bindings.db)).updateRule(
    ctx.orgId, rule.id, asked, ctx.actor.subjectId, new Date(),
    audit(ctx, "updated", rule.id, `Changed a recording rule: ${describeRule(asked)}`, { before, after: asked }),
  );
  if (!changed.ok) return unavailable(ctx.requestId);
  if (!changed.value) return notFoundResponse(ctx.requestId);
  return successResponse({ rule: toPublicRule(changed.value) } satisfies RecordingRuleResponse, ctx.requestId);
}

export async function handleDeleteRule(ctx: RouteContext, rawId: string): Promise<Response> {
  const found = await existing(ctx, rawId);
  if (found instanceof Response) return found;
  const { rule } = found;
  const gone = await createRecordingRulesRepository(createSqlExecutor(found.bindings.db)).deleteRule(
    ctx.orgId, rule.id,
    audit(ctx, "deleted", rule.id, `Deleted a recording rule: ${describeRule(rule)}`, { before: { action: rule.action, when: rule.when, message: rule.message } }),
  );
  if (!gone.ok) return unavailable(ctx.requestId);
  return successResponse({ id: rulePublicId(rule.id), deleted: true } satisfies DeleteRecordingRuleResponse, ctx.requestId);
}

// ── What applies to one meeting ──────────────────────────────

/** GET: before the app opens the microphone. POST `{ ruleId, version }`: the member confirms, and what applies then. */
export async function handleRecordingCheck(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write"], requestId, meetingId))) return notFoundResponse(requestId);
  let confirms: { rule: Uuid; version: Date } | null = null;
  if (ctx.request.method === "POST") {
    const body = await readJsonObject(ctx.request, requestId, BODY_MAX_BYTES);
    if (body instanceof Response) return body;
    const rule = typeof body.ruleId === "string" ? parseRulePublicId(body.ruleId) : null;
    const version = new Date(typeof body.version === "string" ? body.version : NaN);
    if (!rule) return validationError(requestId, { ruleId: ["Must be a rule id"] });
    if (Number.isNaN(version.getTime())) return validationError(requestId, { version: ["Must be the version of the rule that was read"] });
    confirms = { rule, version };
  }
  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    const over = refusesRecording(requestId, meeting);
    if (over) return over;
    if (confirms) {
      const noted = await createRecordingRulesRepository(createSqlExecutor(bindings.db)).confirmRule(orgId, meetingId, confirms.rule, confirms.version, actor.subjectId, new Date());
      if (!noted.ok) return unavailable(requestId);
    }
    const rule = await mayRecord(bindings.db, meeting, true);
    if (rule === "unavailable") return unavailable(requestId);
    return successResponse({ rule: rule ? toVerdict(rule) : null } satisfies RecordingCheckResponse, requestId);
  });
}
