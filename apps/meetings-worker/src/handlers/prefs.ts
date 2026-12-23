import { CHAT_DEPTHS, type ChatDepth } from "@saas/contracts/chat";
import { meetNamesOn } from "../spoken-names.js";
import { isMeetingLanguage, RECORDING_NOTICE_MAX_LENGTH, TRANSCRIPT_DAYS_CHOICES, TRANSCRIPT_SHARING, type TranscriptSharing } from "@saas/contracts/meetings";
import type {
  GetMeetingPrefsResponse,
  PublicEventPrefs,
  PublicMeetingPrefs,
  PutEventPrefsResponse,
} from "@saas/contracts/meetings";
import type { EventPrefs, Meeting, MeetingsRepository, MemberPrefs, WorkspaceMeetingPrefs } from "@saas/db/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingSeriesRepository, createRecordingRulesRepository } from "@saas/db/meetings";
import type { Uuid } from "@saas/db/ids";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { auditChoices, changed } from "../workspace-choices.js";
import { unavailable, withRepository, type RouteContext } from "./meetings.js";
import { seriesOf } from "./series.js";
import { readTemplateId, resolveTemplate, unknownTemplate } from "./templates.js";

// KG-25: a member's own meeting settings and their choices per calendar
// event. Each member reads and writes only their own; reading needs only
// `meeting.read`, like the templates the settings name.

const EVENT_KEY_RE = /^(google|microsoft):.{1,1024}$/;
const EVENTS_MAX = 100;

function toPublicPrefs(prefs: MemberPrefs): PublicMeetingPrefs {
  return { autoRecord: prefs.autoRecord, defaultTemplateId: prefs.defaultTemplateId, dayBrief: prefs.dayBrief, language: prefs.language, autoEnhance: prefs.autoEnhance, transcriptDays: prefs.transcriptDays, noticeOffer: prefs.noticeOffer, noticeText: prefs.noticeText, hideNumbers: prefs.hideNumbers };
}

function toPublicEvent(prefs: EventPrefs): PublicEventPrefs {
  return { eventKey: prefs.eventKey, autoRecord: prefs.autoRecord, templateId: prefs.templateId };
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const NOTICE_TEXT_RULE = `Must be a text of at most ${RECORDING_NOTICE_MAX_LENGTH} characters, or null`;

/** KW-1: a notice's own text; a blank one is none. Undefined when it is not named. */
function readNoticeText(value: unknown): { text: string | null } | "invalid" | undefined {
  if (value === undefined) return undefined;
  if (value === null) return { text: null };
  if (typeof value !== "string" || value.length > RECORDING_NOTICE_MAX_LENGTH) return "invalid";
  return { text: value.trim() || null };
}

/** A template id the workspace knows, or null; an error response otherwise. */
async function checkTemplate(
  repo: MeetingsRepository,
  orgId: Uuid,
  value: unknown,
  requestId: string,
): Promise<{ ok: true; id: string | null } | { ok: false; response: Response }> {
  if (value === null) return { ok: true, id: null };
  const read = readTemplateId(value);
  if (typeof read !== "string") return { ok: false, response: validationError(requestId, { templateId: [read.error] }) };
  const found = await resolveTemplate(repo, orgId, read);
  if (found === "unavailable") return { ok: false, response: unavailable(requestId) };
  if (found === "unknown") return { ok: false, response: unknownTemplate(requestId, read) };
  return { ok: true, id: read };
}

export async function handleGetPrefs(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const raw = new URL(ctx.request.url).searchParams.get("events");
  const keys = raw === null ? [] : raw.split(",").filter((k) => k.length > 0);
  if (keys.length > EVENTS_MAX || keys.some((k) => !EVENT_KEY_RE.test(k))) {
    return validationError(requestId, { events: [`At most ${EVENTS_MAX} provider:eventId keys, comma separated`] });
  }
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const [prefs, events, chosen, rules, canEdit] = await Promise.all([
      repo.getMemberPrefs(orgId, actor.subjectId),
      repo.listEventPrefs(orgId, actor.subjectId, keys),
      repo.getWorkspacePrefs(orgId),
      createRecordingRulesRepository(createSqlExecutor(bindings.db)).listRules(orgId),
      isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId),
    ]);
    if (!prefs.ok || !events.ok || !chosen.ok || !rules.ok) return unavailable(requestId);
    const workspace = { ...chosen.value, hasRecordingRules: rules.value.length > 0, canEdit };
    const data: GetMeetingPrefsResponse = { prefs: toPublicPrefs(prefs.value), workspace, events: events.value.map(toPublicEvent), meetNames: meetNamesOn(ctx.env) };
    return successResponse(data, requestId);
  });
}

export async function handleUpdatePrefs(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  const body = await readBody(ctx.request);
  if (!body) return validationError(requestId, { body: ["Must be a JSON object"] });
  const fields: Record<string, string[]> = {};
  if (body.autoRecord !== undefined && body.autoRecord !== "off" && body.autoRecord !== "accepted") {
    fields.autoRecord = ["Must be off or accepted"];
  }
  if (body.dayBrief !== undefined && typeof body.dayBrief !== "boolean") fields.dayBrief = ["Must be true or false"];
  for (const key of ["transcriptDays", "workspaceTranscriptDays"] as const) {
    const days = body[key];
    if (days !== undefined && days !== null && !(TRANSCRIPT_DAYS_CHOICES as readonly unknown[]).includes(days)) {
      fields[key] = [`Must be one of ${TRANSCRIPT_DAYS_CHOICES.join(", ")}, or null`];
    }
  }
  for (const key of ["noticeOffer", "workspaceNoticeRequired", "workspaceAiNotes", "workspaceAiChat", "workspaceSnapshots", "hideNumbers", "workspaceHideNumbers"] as const) {
    if (body[key] !== undefined && typeof body[key] !== "boolean") fields[key] = ["Must be true or false"];
  }
  if (body.workspaceTranscriptSharing !== undefined && !(TRANSCRIPT_SHARING as readonly unknown[]).includes(body.workspaceTranscriptSharing)) {
    fields.workspaceTranscriptSharing = [`Must be one of ${TRANSCRIPT_SHARING.join(", ")}`];
  }
  if (body.workspaceChatDepth !== undefined && body.workspaceChatDepth !== null && !(CHAT_DEPTHS as readonly unknown[]).includes(body.workspaceChatDepth)) {
    fields.workspaceChatDepth = [`Must be ${CHAT_DEPTHS.join(" or ")}, or null`];
  }
  const noticeText = readNoticeText(body.noticeText);
  const workspaceNoticeText = readNoticeText(body.workspaceNoticeText);
  if (noticeText === "invalid") fields.noticeText = [NOTICE_TEXT_RULE];
  if (workspaceNoticeText === "invalid") fields.workspaceNoticeText = [NOTICE_TEXT_RULE];
  if (body.autoEnhance !== undefined && typeof body.autoEnhance !== "boolean") fields.autoEnhance = ["Must be true or false"];
  if (body.language !== undefined && body.language !== null && !isMeetingLanguage(body.language)) {
    fields.language = ["Not a language meetings can be set to"];
  }
  if (Object.keys(fields).length > 0) return validationError(requestId, fields);
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  // KV-6: what a workspace sets for everyone's meetings needs what its templates need.
  const forEveryone: Partial<WorkspaceMeetingPrefs> = {
    ...(body.workspaceTranscriptDays !== undefined ? { transcriptDays: body.workspaceTranscriptDays as number | null } : {}),
    ...(body.workspaceNoticeRequired !== undefined ? { noticeRequired: body.workspaceNoticeRequired as boolean } : {}),
    ...(body.workspaceAiNotes !== undefined ? { aiNotes: body.workspaceAiNotes as boolean } : {}),
    ...(body.workspaceAiChat !== undefined ? { aiChat: body.workspaceAiChat as boolean } : {}),
    ...(body.workspaceSnapshots !== undefined ? { snapshots: body.workspaceSnapshots as boolean } : {}),
    ...(body.workspaceTranscriptSharing !== undefined ? { transcriptSharing: body.workspaceTranscriptSharing as TranscriptSharing } : {}),
    ...(body.workspaceHideNumbers !== undefined ? { hideNumbers: body.workspaceHideNumbers as boolean } : {}),
    ...(body.workspaceChatDepth !== undefined ? { chatDepth: body.workspaceChatDepth as ChatDepth | null } : {}),
    ...(typeof workspaceNoticeText === "object" ? { noticeText: workspaceNoticeText.text } : {}),
  };
  if (Object.keys(forEveryone).length > 0 && !(await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId))) {
    return notFoundResponse(requestId);
  }
  return withRepository(bindings.db, requestId, async (repo) => {
    let defaultTemplateId: string | null | undefined;
    if (body.defaultTemplateId !== undefined) {
      const checked = await checkTemplate(repo, orgId, body.defaultTemplateId, requestId);
      if (!checked.ok) return checked.response;
      defaultTemplateId = checked.id;
    }
    if (Object.keys(forEveryone).length > 0) {
      const before = await repo.getWorkspacePrefs(orgId);
      if (!before.ok) return unavailable(requestId);
      const changes = changed(before.value, forEveryone);
      const set = await repo.putWorkspacePrefs(orgId, changes, new Date(), Object.keys(changes).length > 0 ? auditChoices(ctx, before.value, changes) : []);
      if (!set.ok) return unavailable(requestId);
    }
    const saved = await repo.putMemberPrefs(
      orgId,
      actor.subjectId,
      {
        ...(body.autoRecord !== undefined ? { autoRecord: body.autoRecord as "off" | "accepted" } : {}),
        ...(defaultTemplateId !== undefined ? { defaultTemplateId } : {}),
        ...(body.dayBrief !== undefined ? { dayBrief: body.dayBrief as boolean } : {}),
        ...(body.transcriptDays !== undefined ? { transcriptDays: body.transcriptDays as number | null } : {}),
        ...(body.noticeOffer !== undefined ? { noticeOffer: body.noticeOffer as boolean } : {}),
        ...(typeof noticeText === "object" ? { noticeText: noticeText.text } : {}),
        ...(body.hideNumbers !== undefined ? { hideNumbers: body.hideNumbers as boolean } : {}),
        ...(body.autoEnhance !== undefined ? { autoEnhance: body.autoEnhance as boolean } : {}),
        ...(body.language !== undefined ? { language: body.language as string | null } : {}),
      },
      new Date(),
    );
    if (!saved.ok) return unavailable(requestId);
    const data: GetMeetingPrefsResponse = { prefs: toPublicPrefs(saved.value), events: [] };
    return successResponse(data, requestId);
  });
}

export async function handlePutEventPrefs(ctx: RouteContext, rawKey: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  let eventKey: string;
  try {
    eventKey = decodeURIComponent(rawKey);
  } catch {
    return validationError(requestId, { eventKey: ["Must be provider:eventId"] });
  }
  if (!EVENT_KEY_RE.test(eventKey)) return validationError(requestId, { eventKey: ["Must be provider:eventId"] });
  const body = await readBody(ctx.request);
  if (!body) return validationError(requestId, { body: ["Must be a JSON object"] });
  if (body.autoRecord !== null && typeof body.autoRecord !== "boolean") {
    return validationError(requestId, { autoRecord: ["Must be true, false or null"] });
  }
  if (body.templateId === undefined) return validationError(requestId, { templateId: ["Give a template id or null"] });
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return withRepository(bindings.db, requestId, async (repo) => {
    const checked = await checkTemplate(repo, orgId, body.templateId, requestId);
    if (!checked.ok) return checked.response;
    const saved = await repo.putEventPrefs(
      orgId,
      actor.subjectId,
      { eventKey, autoRecord: body.autoRecord as boolean | null, templateId: checked.id },
      new Date(),
    );
    if (!saved.ok) return unavailable(requestId);
    const data: PutEventPrefsResponse = { event: saved.value ? toPublicEvent(saved.value) : null };
    return successResponse(data, requestId);
  });
}

/**
 * The template a meeting's Enhance falls back to when neither the request
 * nor the meeting names one (KG-25): the maker's choice for the meeting's
 * calendar event, else for its series (KX-5), else the enhancing member's default. A template since
 * deleted is passed over.
 */
export async function preferredTemplate(
  db: D1Database,
  repo: MeetingsRepository,
  orgId: Uuid,
  meeting: Pick<Meeting, "orgId" | "createdBy" | "calendarEventKey" | "calendarEvent">,
  actorSubjectId: string,
): Promise<string | null> {
  const candidates: string[] = [];
  if (meeting.calendarEventKey) {
    const events = await repo.listEventPrefs(orgId, meeting.createdBy, [meeting.calendarEventKey]);
    const chosen = events.ok ? events.value[0]?.templateId : null;
    if (chosen) candidates.push(chosen);
  }
  // KX-5: else its series'.
  const series = seriesOf(meeting);
  const remembered = series && (await createMeetingSeriesRepository(createSqlExecutor(db)).get(series).catch(() => null));
  if (remembered?.templateId) candidates.push(remembered.templateId);
  const prefs = await repo.getMemberPrefs(orgId, actorSubjectId);
  if (prefs.ok && prefs.value.defaultTemplateId) candidates.push(prefs.value.defaultTemplateId);
  for (const id of candidates) {
    const found = await resolveTemplate(repo, orgId, id);
    if (found !== "unknown" && found !== "unavailable") return id;
  }
  return null;
}
