// Meeting templates (KG-8, design §6).
//
//   GET    …/meeting-templates            the built-ins, then the workspace's (meeting.read)
//   POST   …/meeting-templates            add one        (meeting.template.manage)
//   PATCH  …/meeting-templates/{tpl_id}   edit one       (meeting.template.manage)
//   DELETE …/meeting-templates/{tpl_id}   delete one     (meeting.template.manage)
//
// Built-ins live in code (`templates/builtin.ts`) and cannot be edited or
// deleted. A workspace's templates are rows in `kg_templates`, soft-deleted.
// A refused action, an unknown id and a built-in's id on a write all answer
// 404 `not_found`, as every meetings route does.

import {
  MEETING_ERROR_CODES,
  MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH,
  MEETING_TEMPLATE_NAME_MAX_LENGTH,
  MEETING_TEMPLATES_MAX_PER_WORKSPACE,
  type DeleteMeetingTemplateResponse,
  type ListMeetingTemplatesResponse,
  type MeetingTemplateResponse,
  type PublicMeetingTemplate,
  type UpdateMeetingResponse,
  isMeetingLanguage,
} from "@saas/contracts/meetings";
import type { Uuid } from "@saas/db/ids";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingSeriesRepository, createSpeechRepository, type MeetingsRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { parseTemplatePublicId, templatePublicId } from "../ids.js";
import type { EnhanceTemplate } from "../llm/prompt.js";
import { toPublicMeeting } from "../present.js";
import { BUILTIN_TEMPLATES, findBuiltinTemplate, isBuiltinTemplateId } from "../templates/builtin.js";
import { accessibleMeeting } from "./audio.js";
import { seriesOf } from "./series.js";
import { readJsonObject, unavailable, withRepository, type RouteContext } from "./meetings.js";

/** A name and 8000 characters of instructions, escaped as JSON, fit well inside this. */
const TEMPLATE_BODY_MAX_BYTES = 64 * 1024;

/** The longest template id a request may name (`builtin:<slug>` or `tpl_<32 hex>`). */
export const TEMPLATE_ID_MAX_LENGTH = 64;

function builtinToPublic(template: (typeof BUILTIN_TEMPLATES)[number]): PublicMeetingTemplate {
  return {
    id: template.id,
    name: template.name,
    instructions: template.instructions,
    builtIn: true,
    createdBy: null,
    createdAt: null,
    updatedAt: null,
  };
}

function rowToPublic(row: {
  id: string;
  name: string;
  instructions: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}): PublicMeetingTemplate {
  return {
    id: templatePublicId(row.id),
    name: row.name,
    instructions: row.instructions,
    builtIn: false,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A template Enhance can follow, with the public id it is recorded under. */
export interface ResolvedTemplate extends EnhanceTemplate {
  id: string;
}

/**
 * The template a public id names in this workspace: a built-in, or a live
 * template of the organization. `unknown` for anything else — malformed,
 * another workspace's, deleted.
 */
export async function resolveTemplate(
  repo: MeetingsRepository,
  orgId: Uuid,
  id: string,
): Promise<ResolvedTemplate | "unknown" | "unavailable"> {
  if (isBuiltinTemplateId(id)) {
    const builtin = findBuiltinTemplate(id);
    return builtin ? { id: builtin.id, name: builtin.name, instructions: builtin.instructions } : "unknown";
  }
  const uuid = parseTemplatePublicId(id);
  if (!uuid) return "unknown";
  const found = await repo.getTemplate(orgId, uuid);
  if (!found.ok) return found.error.kind === "not_found" ? "unknown" : "unavailable";
  return { id, name: found.value.name, instructions: found.value.instructions };
}

export function unknownTemplate(requestId: string, templateId: string): Response {
  return errorResponse(
    MEETING_ERROR_CODES.UNKNOWN_TEMPLATE,
    "No such template in this workspace: it may have been deleted",
    422,
    requestId,
    { templateId },
  );
}

/** A request's template id: a string of at most 64 characters, or the field's error. */
export function readTemplateId(value: unknown): string | { error: string } {
  if (typeof value !== "string" || value.length === 0 || value.length > TEMPLATE_ID_MAX_LENGTH) {
    return { error: "Must be a template id" };
  }
  return value;
}

interface TemplateFields {
  name?: string;
  instructions?: string;
}

/** Validate the name and instructions; `required` for a create. Both are stored trimmed. */
function readFields(
  body: Record<string, unknown>,
  required: boolean,
): { ok: true; value: TemplateFields } | { ok: false; fields: Record<string, string[]> } {
  const fields: Record<string, string[]> = {};
  const value: TemplateFields = {};

  const field = (key: "name" | "instructions", max: number) => {
    const raw = body[key];
    if (raw === undefined) {
      if (required) fields[key] = ["Required"];
      return;
    }
    if (typeof raw !== "string") {
      fields[key] = ["Must be a string"];
      return;
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) fields[key] = ["Must not be blank"];
    else if (trimmed.length > max) fields[key] = [`Must be at most ${max} characters`];
    else value[key] = trimmed;
  };
  field("name", MEETING_TEMPLATE_NAME_MAX_LENGTH);
  field("instructions", MEETING_TEMPLATE_INSTRUCTIONS_MAX_LENGTH);

  if (!required && body.name === undefined && body.instructions === undefined) {
    fields.body = ["Send name, instructions or both"];
  }
  return Object.keys(fields).length > 0 ? { ok: false, fields } : { ok: true, value };
}

// ── GET /meeting-templates ───────────────────────────────────

export async function handleListTemplates(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) {
    return notFoundResponse(requestId);
  }
  return withRepository(bindings.db, requestId, async (repo) => {
    const rows = await repo.listTemplates(orgId);
    if (!rows.ok) return unavailable(requestId);
    const data: ListMeetingTemplatesResponse = {
      templates: [...BUILTIN_TEMPLATES.map(builtinToPublic), ...rows.value.map(rowToPublic)],
    };
    return successResponse(data, requestId);
  });
}

// ── POST /meeting-templates ──────────────────────────────────

export async function handleCreateTemplate(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, TEMPLATE_BODY_MAX_BYTES);
  if (body instanceof Response) return body;
  const parsed = readFields(body, true);
  if (!parsed.ok) return validationError(requestId, parsed.fields);

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const created = await repo.createTemplate({
      id: crypto.randomUUID() as Uuid,
      orgId,
      name: parsed.value.name!,
      instructions: parsed.value.instructions!,
      actor: actor.subjectId,
      now: new Date(),
      maxPerOrg: MEETING_TEMPLATES_MAX_PER_WORKSPACE,
    });
    if (!created.ok) return unavailable(requestId);
    if (created.value.kind === "limit") {
      return errorResponse(
        MEETING_ERROR_CODES.TEMPLATE_LIMIT_REACHED,
        `A workspace may have at most ${MEETING_TEMPLATES_MAX_PER_WORKSPACE} templates; delete one first`,
        422,
        requestId,
        { max: MEETING_TEMPLATES_MAX_PER_WORKSPACE },
      );
    }
    const data: MeetingTemplateResponse = { template: rowToPublic(created.value.template) };
    return successResponse(data, requestId, 201);
  });
}

// ── PATCH /meeting-templates/{id} ────────────────────────────

export async function handleUpdateTemplate(ctx: RouteContext, rawId: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, TEMPLATE_BODY_MAX_BYTES);
  if (body instanceof Response) return body;

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId))) {
    return notFoundResponse(requestId);
  }
  // A built-in's id names nothing a workspace can change.
  const templateId = parseTemplatePublicId(rawId);
  if (!templateId) return notFoundResponse(requestId);

  const parsed = readFields(body, false);
  if (!parsed.ok) return validationError(requestId, parsed.fields);

  return withRepository(bindings.db, requestId, async (repo) => {
    const updated = await repo.updateTemplate({ orgId, templateId, ...parsed.value, now: new Date() });
    if (!updated.ok) {
      return updated.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    }
    const data: MeetingTemplateResponse = { template: rowToPublic(updated.value) };
    return successResponse(data, requestId);
  });
}

// ── PATCH /meetings/{id} ─────────────────────────────────────

/** The body is `{ templateId: string | null }`. */
const MEETING_PATCH_MAX_BYTES = 1024;

/**
 * Set the meeting's default template (`{ templateId }`; null is General).
 * Needs `meeting.write` and `page.update`, and the page readable by the actor.
 */
export async function handleUpdateMeeting(ctx: RouteContext, meetingId: Uuid): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  const body = await readJsonObject(ctx.request, requestId, MEETING_PATCH_MAX_BYTES);
  if (body instanceof Response) return body;
  const setsTemplate = "templateId" in body;
  const setsLanguage = "language" in body;
  if (!setsTemplate && !setsLanguage) {
    return validationError(requestId, { templateId: ["Give templateId (null for General) or language (null for the default)"] });
  }
  const language = body.language ?? null;
  if (language !== null && !isMeetingLanguage(language)) return validationError(requestId, { language: ["Not a language meetings can be set to"] });
  let templateId: string | null = null;
  if (setsTemplate && body.templateId !== null) {
    const read = readTemplateId(body.templateId);
    if (typeof read !== "string") return validationError(requestId, { templateId: [read.error] });
    templateId = read;
  }

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.write", "page.update"], requestId, meetingId))) {
    return notFoundResponse(requestId);
  }

  return withRepository(bindings.db, requestId, async (repo) => {
    const meeting = await accessibleMeeting(ctx, bindings, repo, meetingId, "write");
    if (meeting === "not_found") return notFoundResponse(requestId);
    if (meeting === "unavailable") return unavailable(requestId);
    if (templateId !== null) {
      const template = await resolveTemplate(repo, orgId, templateId);
      if (template === "unavailable") return unavailable(requestId);
      if (template === "unknown") return unknownTemplate(requestId, templateId);
    }
    if (setsLanguage) {
      const set = await createSpeechRepository(createSqlExecutor(bindings.db)).setMeetingLanguage(orgId, meetingId, language, new Date());
      if (!set.ok) return unavailable(requestId);
    }
    const updated = setsTemplate
      ? await repo.setMeetingTemplate(orgId, meetingId, templateId, new Date())
      : await repo.getMeetingById(orgId, meetingId);
    if (!updated.ok) return updated.error.kind === "not_found" ? notFoundResponse(requestId) : unavailable(requestId);
    // KX-5: a series that is remembered goes by its last meeting's choice.
    const series = setsTemplate && actor.subjectId === meeting.createdBy ? seriesOf(meeting) : null;
    // The meeting has its template: what the series goes by is not worth failing that for.
    if (series) await createMeetingSeriesRepository(createSqlExecutor(bindings.db)).setTemplate(series, templateId, new Date()).catch(() => undefined);
    const data: UpdateMeetingResponse = { meeting: toPublicMeeting(updated.value, ctx.actor.subjectId) };
    return successResponse(data, requestId);
  });
}

// ── DELETE /meeting-templates/{id} ───────────────────────────

export async function handleDeleteTemplate(ctx: RouteContext, rawId: string): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;

  if (!(await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId))) {
    return notFoundResponse(requestId);
  }
  const templateId = parseTemplatePublicId(rawId);
  if (!templateId) return notFoundResponse(requestId);

  return withRepository(bindings.db, requestId, async (repo) => {
    // Meetings that default to it keep the id; their next Enhance answers
    // 422 `unknown_template` until another template is picked.
    const deleted = await repo.deleteTemplate(orgId, templateId, new Date());
    if (!deleted.ok) return unavailable(requestId);
    if (!deleted.value) return notFoundResponse(requestId);
    const data: DeleteMeetingTemplateResponse = { id: rawId, deleted: true };
    return successResponse(data, requestId);
  });
}
