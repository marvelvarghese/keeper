import {
  VOCABULARY_OWN_MAX,
  VOCABULARY_TERM_MAX_LENGTH,
  VOCABULARY_WORKSPACE_MAX,
  type VocabularyResponse,
} from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createSpeechRepository } from "@saas/db/meetings";
import { isAllowed, notFoundResponse, requireBindings } from "../authz.js";
import { successResponse, validationError } from "../http.js";
import { readJsonObject, unavailable, type RouteContext } from "./meetings.js";

// KV-3: names and terms to spell as given. A member reads both lists and
// changes their own; the workspace's needs `meeting.template.manage` (owner,
// admin), the action that already governs what a workspace sets for everyone's
// meetings. A member who may not gets the same 404 as elsewhere.

const VOCABULARY_MAX_BYTES = 64 * 1024;

/** One line, single spaces, nothing that is not text (controls, invisible and direction marks). */
function cleanTerm(raw: string): string {
  return raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").trim();
}

/** The terms, cleaned, without blanks or repeats; or what is wrong with them. */
export function readTerms(raw: unknown, max: number): { ok: true; terms: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.every((term): term is string => typeof term === "string")) {
    return { ok: false, error: "Must be a list of strings" };
  }
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const term of raw.map(cleanTerm)) {
    if (term.length === 0 || seen.has(term.toLowerCase())) continue;
    if (term.length > VOCABULARY_TERM_MAX_LENGTH) {
      return { ok: false, error: `Each must be at most ${VOCABULARY_TERM_MAX_LENGTH} characters` };
    }
    seen.add(term.toLowerCase());
    terms.push(term);
  }
  if (terms.length > max) return { ok: false, error: `At most ${max}` };
  return { ok: true, terms };
}

export async function handleGetVocabulary(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  return answer(ctx, bindings.db, await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId));
}

export async function handlePutVocabulary(ctx: RouteContext, whose: "own" | "workspace"): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (!(await isAllowed(bindings, actor, orgId, ["meeting.read"], requestId))) return notFoundResponse(requestId);
  const manages = await isAllowed(bindings, actor, orgId, ["meeting.template.manage"], requestId);
  if (whose === "workspace" && !manages) return notFoundResponse(requestId);

  const body = await readJsonObject(ctx.request, requestId, VOCABULARY_MAX_BYTES);
  if (body instanceof Response) return body;
  const read = readTerms(body.terms, whose === "own" ? VOCABULARY_OWN_MAX : VOCABULARY_WORKSPACE_MAX);
  if (!read.ok) return validationError(requestId, { terms: [read.error] });

  const saved = await createSpeechRepository(createSqlExecutor(bindings.db)).putVocabulary(
    orgId,
    whose === "own" ? actor.subjectId : null,
    read.terms,
    new Date(),
  );
  return saved.ok ? answer(ctx, bindings.db, manages) : unavailable(requestId);
}

async function answer(ctx: RouteContext, db: D1Database, canEditWorkspace: boolean): Promise<Response> {
  const lists = await createSpeechRepository(createSqlExecutor(db)).getVocabulary(ctx.orgId, ctx.actor.subjectId);
  if (!lists.ok) return unavailable(ctx.requestId);
  const data: VocabularyResponse = { ...lists.value, canEditWorkspace };
  return successResponse(data, ctx.requestId);
}
