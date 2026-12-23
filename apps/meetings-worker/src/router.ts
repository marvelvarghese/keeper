import { handleAskMeetings } from "./handlers/ask.js";
import { routeChatPrompts } from "./handlers/chat-prompts.js";
import { routeChats } from "./handlers/chat.js";
import { handleDay } from "./handlers/day.js";
import { handleCreateTodo, handleDeleteTodo, handleListTodos, handleUpdateTodo } from "./handlers/todos.js";
import { handleGetPrefs, handlePutEventPrefs, handleUpdatePrefs } from "./handlers/prefs.js";
import { handleDeleteTranscript, handleNameSpeaker } from "./handlers/transcript.js";
import { handleCreateParticipantLink, handlePublicRecording, PUBLIC_RECORDING_RE } from "./handlers/participants.js";
import { handleCreateRule, handleDeleteRule, handleListRules, handleRecordingCheck, handleUpdateRule } from "./handlers/rules.js";
import { handleAddSnapshot, handleDeleteSnapshot, handleListSnapshots } from "./handlers/snapshots.js";
import { handleGetVocabulary, handlePutVocabulary } from "./handlers/vocabulary.js";
import type { Uuid } from "@saas/db/ids";
import { attachAgent } from "./agent.js";
import { notFoundResponse, type ActorContext } from "./authz.js";
import type { Env } from "./env.js";
import { handleMeetingBrief } from "./handlers/brief.js";
import { handleAboutMeDraft } from "./handlers/about-me.js";
import { handleActionItems } from "./handlers/action-items.js";
import { handleMeetingPeople } from "./fill-people.js";
import { handleGetTranscript, handleStopMeeting, handleUploadAudio } from "./handlers/audio.js";
import { handlePutDeviceTranscript } from "./handlers/device-transcript.js";
import { handleEnhanceMeeting, handleListEnhanceRuns } from "./handlers/enhance.js";
import { handleHealth } from "./handlers/health.js";
import { handleImportTranscript } from "./handlers/import.js";
import { handleLiveSession } from "./handlers/live.js";
import {
  handleCreateTemplate,
  handleDeleteTemplate,
  handleListTemplates,
  handleUpdateMeeting,
  handleUpdateTemplate,
} from "./handlers/templates.js";
import {
  handleCreateMeeting,
  handleGetMeeting,
  handleListMeetings,
  type RouteContext,
} from "./handlers/meetings.js";
import { handleMeetingSeries } from "./handlers/series.js";
import { handleShareMeeting } from "./handlers/share.js";
import { routeFollowUps } from "./handlers/follow-ups.js";
import { errorResponse, methodNotAllowed, notFound } from "./http.js";
import { generateRequestId, parseMeetingPublicId, parseOrgPublicId, parseTodoPublicId } from "./ids.js";

// The internal paths ARE the public ones: api-edge authenticates the caller,
// sets the actor headers and forwards `/v1/organizations/{org}/meetings…`
// unchanged, exactly as it does for pages-worker. This worker is not publicly
// routable (workers_dev is false in stage and prod), so it trusts those headers.

const REQUEST_ID_RE = /^[\w-]{1,128}$/;
const ORG_SCOPED_RE = /^\/v1\/organizations\/([^/]+)\/(meetings|meeting-templates|meeting-prefs|meeting-vocabulary|meeting-questions|meeting-imports|recording-rules|todos|day|chats|chat-prompts|meeting-people|meeting-briefs|about-me-draft|follow-ups)(?:\/(.*))?$/;

type CollectionHandler = (ctx: RouteContext) => Promise<Response>;
type MeetingHandler = (ctx: RouteContext, meetingId: Uuid, rest: string[]) => Promise<Response>;
type TemplateHandler = (ctx: RouteContext, templateId: string) => Promise<Response>;

/** A route under one meeting: the path after its id, and the methods it answers. */
interface MeetingRoute {
  matches(rest: string[]): boolean;
  methods: Partial<Record<string, MeetingHandler>>;
}

const MEETINGS: Partial<Record<string, CollectionHandler>> = {
  GET: handleListMeetings,
  POST: handleCreateMeeting,
};

// KG-8: `…/meeting-templates` and `…/meeting-templates/{id}`. The id is
// checked by the handler (a malformed one, or a built-in's on a write, is 404).
const TEMPLATES: Partial<Record<string, CollectionHandler>> = {
  GET: handleListTemplates,
  POST: handleCreateTemplate,
};

const TEMPLATE: Partial<Record<string, TemplateHandler>> = {
  PATCH: handleUpdateTemplate,
  DELETE: handleDeleteTemplate,
};

const MEETING_ROUTES: readonly MeetingRoute[] = [
  {
    matches: (rest) => rest.length === 0,
    methods: {
      GET: (ctx, id) => handleGetMeeting(ctx, id),
      // KG-8: `{ templateId }`, the meeting's default template.
      PATCH: (ctx, id) => handleUpdateMeeting(ctx, id),
    },
  },
  {
    matches: (rest) => rest.length === 1 && rest[0] === "stop",
    methods: { POST: (ctx, id) => handleStopMeeting(ctx, id) },
  },
  {
    matches: (rest) => rest.length === 1 && rest[0] === "transcript",
    methods: {
      GET: (ctx, id) => handleGetTranscript(ctx, id),
      // KV-4.
      DELETE: (ctx, id) => handleDeleteTranscript(ctx, id),
    },
  },
  {
    // KY-1: pictures of what was shown.
    matches: (rest) => rest.length === 1 && rest[0] === "snapshots",
    methods: { GET: (ctx, id) => handleListSnapshots(ctx, id), POST: (ctx, id) => handleAddSnapshot(ctx, id) },
  },
  {
    matches: (rest) => rest.length === 2 && rest[0] === "snapshots",
    methods: { DELETE: (ctx, id, rest) => handleDeleteSnapshot(ctx, id, rest[1]!) },
  },
  {
    // KE-4: the notes' action items, and adding them to a tasks database.
    matches: (rest) => rest.length === 1 && rest[0] === "action-items",
    methods: { GET: (ctx, id) => handleActionItems(ctx, id), POST: (ctx, id) => handleActionItems(ctx, id) },
  },
  {
    // KV-4: `speakers/{key}`, a speaker's name.
    matches: (rest) => rest.length === 2 && rest[0] === "speakers",
    methods: { PUT: (ctx, id, rest) => handleNameSpeaker(ctx, id, rest[1]!) },
  },
  {
    matches: (rest) => rest.length === 1 && rest[0] === "enhance",
    methods: { POST: (ctx, id) => handleEnhanceMeeting(ctx, id) },
  },
  {
    matches: (rest) => rest.length === 1 && rest[0] === "enhance-runs",
    methods: { GET: (ctx, id) => handleListEnhanceRuns(ctx, id) },
  },
  {
    // KG-6: the live transcript's WebSocket (src/handlers/live.ts).
    matches: (rest) => rest.length === 1 && rest[0] === "live",
    methods: { GET: (ctx, id) => handleLiveSession(ctx, id) },
  },
  {
    // KG-12: `transcript/device/{chunkSeq}`, a chunk transcribed on the
    // device instead of uploaded (src/handlers/device-transcript.ts).
    matches: (rest) => rest.length === 3 && rest[0] === "transcript" && rest[1] === "device",
    methods: { PUT: (ctx, id, rest) => handlePutDeviceTranscript(ctx, id, rest[2]!) },
  },
  {
    // KW-2: a link for the people in the meeting.
    matches: (rest) => rest.length === 1 && rest[0] === "participant-link",
    methods: { POST: (ctx, id) => handleCreateParticipantLink(ctx, id) },
  },
  {
    // KX-5: where a recurring meeting is filed.
    matches: (rest) => rest.length === 1 && rest[0] === "series",
    methods: { GET: (ctx, id) => handleMeetingSeries(ctx, id), PUT: (ctx, id) => handleMeetingSeries(ctx, id), DELETE: (ctx, id) => handleMeetingSeries(ctx, id) },
  },
  {
    // KX-4: notes shared with the people who were there.
    matches: (rest) => rest.length === 1 && rest[0] === "share",
    methods: { POST: (ctx, id) => handleShareMeeting(ctx, id) },
  },
  {
    // KW-3: which of the workspace's rules applies, and its confirmation.
    matches: (rest) => rest.length === 1 && rest[0] === "recording-check",
    methods: { GET: (ctx, id) => handleRecordingCheck(ctx, id), POST: (ctx, id) => handleRecordingCheck(ctx, id) },
  },
  {
    // KG-3: `audio/{seq}`; the seq is validated by the handler (422).
    matches: (rest) => rest.length === 2 && rest[0] === "audio",
    methods: { PUT: (ctx, id, rest) => handleUploadAudio(ctx, id, rest[1]!) },
  },
];

function resolveRequestId(request: Request): string {
  const header = request.headers.get("x-request-id");
  if (header && REQUEST_ID_RE.test(header)) return header;
  return generateRequestId();
}

function resolveActor(request: Request): ActorContext | null {
  const subjectId = request.headers.get("x-actor-subject-id");
  const subjectType = request.headers.get("x-actor-subject-type");
  if (!subjectId || !subjectType) return null;
  return { subjectId, subjectType, email: request.headers.get("x-actor-email") };
}

/** The slice of the Worker's `ctx` a handler uses; optional so tests may call `route` bare. */
export interface WaitUntil {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * KG-25: `…/meeting-prefs` (GET, PATCH) and `…/meeting-prefs/events/{key}`
 * (PUT): a member's own settings. Never an agent's: a request through an
 * agent connection is a 404.
 */
async function routePrefs(
  request: Request,
  env: Env,
  orgPublicId: string,
  segments: string[],
  requestId: string,
  ctx: WaitUntil | undefined,
): Promise<Response> {
  const own = segments.length === 0;
  const event = segments.length === 2 && segments[0] === "events";
  if (!own && !event) return notFound(requestId, new URL(request.url).pathname);
  const allowed = own ? ["GET", "PATCH"] : ["PUT"];
  if (!allowed.includes(request.method)) return methodNotAllowed(requestId);
  const actor = resolveActor(request);
  if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  const orgId = parseOrgPublicId(orgPublicId);
  if (!orgId || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
  const waitUntil = (promise: Promise<unknown>): void => {
    if (ctx) ctx.waitUntil(promise);
    else void promise;
  };
  const routeCtx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId, waitUntil };
  if (event) return handlePutEventPrefs(routeCtx, segments[1]!);
  return request.method === "GET" ? handleGetPrefs(routeCtx) : handleUpdatePrefs(routeCtx);
}

/**
 * KV-3: `…/meeting-vocabulary` (GET), `/own` and `/workspace` (PUT). Never an
 * agent's: through an agent connection it is a 404.
 */
async function routeVocabulary(
  request: Request,
  env: Env,
  orgPublicId: string,
  segments: string[],
  requestId: string,
): Promise<Response> {
  const whose = segments[0];
  if (segments.length > 1 || (whose !== undefined && whose !== "own" && whose !== "workspace")) {
    return notFound(requestId, new URL(request.url).pathname);
  }
  if (request.method !== (whose === undefined ? "GET" : "PUT")) return methodNotAllowed(requestId);
  const actor = resolveActor(request);
  if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  const orgId = parseOrgPublicId(orgPublicId);
  if (!orgId || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
  const routeCtx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId, waitUntil: () => undefined };
  return whose === undefined ? handleGetVocabulary(routeCtx) : handlePutVocabulary(routeCtx, whose);
}

/** KW-3: `…/recording-rules` (GET, POST) and `…/{id}` (PATCH, DELETE). Never an agent's. */
async function routeRules(request: Request, env: Env, orgPublicId: string, segments: string[], requestId: string): Promise<Response> {
  if (segments.length > 1) return notFound(requestId, new URL(request.url).pathname);
  const allowed = segments.length === 0 ? ["GET", "POST"] : ["PATCH", "DELETE"];
  if (!allowed.includes(request.method)) return methodNotAllowed(requestId);
  const actor = resolveActor(request);
  if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  const orgId = parseOrgPublicId(orgPublicId);
  if (!orgId || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
  const routeCtx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId, waitUntil: () => undefined };
  if (segments.length === 0) return request.method === "GET" ? handleListRules(routeCtx) : handleCreateRule(routeCtx);
  return request.method === "PATCH" ? handleUpdateRule(routeCtx, segments[0]!) : handleDeleteRule(routeCtx, segments[0]!);
}

/**
 * KG-27: `…/todos` (GET, POST) and `…/todos/{id}` (PATCH, DELETE): a member's
 * own to-dos. Never an agent's: through an agent connection it is a 404.
 */
async function routeTodos(
  request: Request,
  env: Env,
  orgPublicId: string,
  segments: string[],
  requestId: string,
  ctx: WaitUntil | undefined,
): Promise<Response> {
  if (segments.length > 1) return notFound(requestId, new URL(request.url).pathname);
  const allowed = segments.length === 0 ? ["GET", "POST"] : ["PATCH", "DELETE"];
  if (!allowed.includes(request.method)) return methodNotAllowed(requestId);
  const actor = resolveActor(request);
  if (!actor) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
  const orgId = parseOrgPublicId(orgPublicId);
  if (!orgId || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
  const waitUntil = (promise: Promise<unknown>): void => {
    if (ctx) ctx.waitUntil(promise);
    else void promise;
  };
  const routeCtx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId, waitUntil };
  if (segments.length === 0) return request.method === "GET" ? handleListTodos(routeCtx) : handleCreateTodo(routeCtx);
  const id = parseTodoPublicId(segments[0]!);
  if (!id) return notFoundResponse(requestId);
  return request.method === "PATCH" ? handleUpdateTodo(routeCtx, id) : handleDeleteTodo(routeCtx, id);
}

export async function route(request: Request, env: Env, ctx?: WaitUntil): Promise<Response> {
  const url = new URL(request.url);
  const requestId = resolveRequestId(request);

  try {
    if (url.pathname === "/health" && request.method === "GET") {
      return handleHealth(env, requestId);
    }

    // KW-2: signed out, from api-edge's public route alone. No actor is read.
    const recording = url.pathname.match(PUBLIC_RECORDING_RE);
    if (recording) {
      if (request.headers.get("x-internal-caller") !== "api-edge") return notFoundResponse(requestId);
      const stop = recording[2] !== undefined;
      if (request.method !== (stop ? "POST" : "GET")) return methodNotAllowed(requestId);
      const waitUntil = (promise: Promise<unknown>): void => {
        if (ctx) ctx.waitUntil(promise);
        else void promise;
      };
      return await handlePublicRecording({ env, requestId, waitUntil }, recording[1]!, stop);
    }

    const scoped = url.pathname.match(ORG_SCOPED_RE);
    if (!scoped) return notFound(requestId, url.pathname);
    const rest = scoped[3];
    const segments = rest === undefined ? [] : rest.split("/");
    if (segments.some((segment) => segment.length === 0)) {
      return notFound(requestId, url.pathname);
    }
    if (scoped[2] === "meeting-prefs") return await routePrefs(request, env, scoped[1]!, segments, requestId, ctx);
    if (scoped[2] === "chats" || scoped[2] === "chat-prompts" || scoped[2] === "follow-ups") {
      // KH-1: a member's conversations. KX-2: their drafts. Never an agent's: a 404.
      const own = resolveActor(request);
      if (!own) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const ownOrg = parseOrgPublicId(scoped[1]!);
      if (!ownOrg || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
      const waitUntil = (promise: Promise<unknown>): void => (ctx ? ctx.waitUntil(promise) : void promise);
      const route = scoped[2] === "chats" ? routeChats : scoped[2] === "chat-prompts" ? routeChatPrompts : routeFollowUps;
      return await route({ request, env, requestId, actor: own, orgId: ownOrg, orgPublicId: scoped[1]!, waitUntil }, segments);
    }
    if (scoped[2] === "meeting-vocabulary") return await routeVocabulary(request, env, scoped[1]!, segments, requestId);
    if (scoped[2] === "recording-rules") return await routeRules(request, env, scoped[1]!, segments, requestId);
    if (scoped[2] === "todos") return await routeTodos(request, env, scoped[1]!, segments, requestId, ctx);
    if (scoped[2] === "day" || scoped[2] === "meeting-questions" || scoped[2] === "meeting-imports" || scoped[2] === "meeting-people" || scoped[2] === "meeting-briefs" || scoped[2] === "about-me-draft") {
      // KG-28: the member's own day. KG-17: their question across meetings.
      // KV-7: a transcript they bring. Never an agent's: through an agent
      // connection each is a 404. KE-2: past meetings to take people from. KE-6: what they know before a meeting.
      if (segments.length > 0) return notFound(requestId, url.pathname);
      if (request.method !== "POST" && scoped[2] !== "meeting-people") return methodNotAllowed(requestId);
      const own = resolveActor(request);
      if (!own) return errorResponse("unauthenticated", "Authentication required", 401, requestId);
      const ownOrg = parseOrgPublicId(scoped[1]!);
      if (!ownOrg || request.headers.get("x-agent-connection-id")) return notFoundResponse(requestId);
      const waitOwn = (promise: Promise<unknown>): void => {
        if (ctx) ctx.waitUntil(promise);
        else void promise;
      };
      const ownCtx: RouteContext = { request, env, requestId, actor: own, orgId: ownOrg, orgPublicId: scoped[1]!, waitUntil: waitOwn };
      if (scoped[2] === "meeting-people") return await handleMeetingPeople(ownCtx);
      if (scoped[2] === "about-me-draft") return await handleAboutMeDraft(ownCtx);
      if (scoped[2] === "meeting-briefs") return await handleMeetingBrief(ownCtx);
      if (scoped[2] === "meeting-imports") return await handleImportTranscript(ownCtx);
      return scoped[2] === "day" ? await handleDay(ownCtx) : await handleAskMeetings(ownCtx);
    }
    const collection = scoped[2] === "meeting-templates" ? "meeting-templates" : "meetings";

    let handler: CollectionHandler | MeetingHandler | TemplateHandler | undefined;
    if (collection === "meeting-templates") {
      if (segments.length > 1) return notFound(requestId, url.pathname);
      handler = segments.length === 0 ? TEMPLATES[request.method] : TEMPLATE[request.method];
    } else if (segments.length === 0) {
      handler = MEETINGS[request.method];
    } else {
      const meetingRoute = MEETING_ROUTES.find((candidate) => candidate.matches(segments.slice(1)));
      if (!meetingRoute) return notFound(requestId, url.pathname);
      handler = meetingRoute.methods[request.method];
    }
    if (!handler) return methodNotAllowed(requestId);

    const member = resolveActor(request);
    if (!member) return errorResponse("unauthenticated", "Authentication required", 401, requestId);

    // An unknown organization is a 404, never a 400: the baseline does not
    // say which part of a path it did not like.
    const orgPublicId = scoped[1]!;
    const orgId = parseOrgPublicId(orgPublicId);
    if (!orgId) return notFoundResponse(requestId);

    // KG-9: an MCP agent connection (from mcp-worker only) is checked here as
    // pages-worker checks it; anything wrong with it is a 404.
    const actor = await attachAgent(request, env, orgId, member, collection, segments, requestId);
    if (actor instanceof Response) return actor;

    const waitUntil = (promise: Promise<unknown>): void => {
      if (ctx) ctx.waitUntil(promise);
      else void promise;
    };
    const routeCtx: RouteContext = { request, env, requestId, actor, orgId, orgPublicId, waitUntil };
    if (segments.length === 0) return await (handler as CollectionHandler)(routeCtx);
    if (collection === "meeting-templates") return await (handler as TemplateHandler)(routeCtx, segments[0]!);

    const meetingId = parseMeetingPublicId(segments[0]!);
    if (!meetingId) return notFoundResponse(requestId);
    return await (handler as MeetingHandler)(routeCtx, meetingId, segments.slice(1));
  } catch {
    return errorResponse("internal_error", "An unexpected error occurred", 500, requestId);
  }
}
