import type { Env } from "./env.js";
import { errorResponse, withEdgeTimings } from "./http.js";
import { replayOrExecute } from "./idempotency.js";
import { handleMeetingLive } from "./meetings-live.js";
import type { RouteFamily } from "./rate-limit.js";
import { resolveActor } from "./resolve-actor.js";
import { createTimings } from "@saas/contracts/timing";

// Meetings (keeper-meetings, KG-2, KG-3, KG-8, KG-12), served by meetings-worker. Its
// internal paths ARE the public ones, so a matched request is forwarded with
// its path and query string unchanged, with the actor headers the edge sets.
//
// Every pattern is anchored at both ends: a path under `/meetings` that is not
// listed here does not match, and `index.ts` answers it 404. Enhance (KG-4)
// counts in its own family (`meetings_enhance`); the live socket (KG-6) in
// `meetings_live`, handled in meetings-live.ts (no idempotency, a relayed 101).
//
// Only the headers in FORWARDED_HEADERS cross: an `x-internal-caller` (or any
// `x-actor-*`) a client sends is never forwarded, so a request from outside
// can never be attributed as an internal worker's write.

const ORG = "\\/v1\\/organizations\\/[^/]+";
const ORG_MEETINGS_RE = new RegExp(`^${ORG}\\/meetings$`);
const ORG_MEETING_ID_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+$`);
// KG-3. The seq is any single segment here; meetings-worker validates it.
const ORG_MEETING_AUDIO_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/audio\\/[^/]+$`);
const ORG_MEETING_STOP_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/stop$`);
const ORG_MEETING_TRANSCRIPT_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/transcript$`);
// KV-4: a speaker's name.
const ORG_MEETING_SPEAKER_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/speakers\\/[^/]+$`);
// KY-1: pictures of what a shared tab or window showed.
const ORG_MEETING_SNAPSHOTS_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/snapshots$`);
const ORG_MEETING_SNAPSHOT_ID_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/snapshots\\/[^/]+$`);
// KE-4: the notes' action items, as tasks.
const ORG_MEETING_ACTION_ITEMS_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/action-items$`);
// KG-4.
const ORG_MEETING_ENHANCE_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/enhance$`);
const ORG_MEETING_ENHANCE_RUNS_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/enhance-runs$`);
// KG-8: the workspace's templates, counted in the `meetings` family.
const ORG_MEETING_TEMPLATES_RE = new RegExp(`^${ORG}\\/meeting-templates$`);
const ORG_MEETING_TEMPLATE_ID_RE = new RegExp(`^${ORG}\\/meeting-templates\\/[^/]+$`);
// KG-25: the member's own meeting settings, and one calendar event's.
const ORG_MEETING_PREFS_RE = new RegExp(`^${ORG}\\/meeting-prefs$`);
const ORG_MEETING_EVENT_PREFS_RE = new RegExp(`^${ORG}\\/meeting-prefs\\/events\\/[^/]+$`);
// KV-3: names and terms to spell as given: the member's own and the workspace's.
const ORG_MEETING_VOCABULARY_RE = new RegExp(`^${ORG}\\/meeting-vocabulary$`);
const ORG_MEETING_VOCABULARY_LIST_RE = new RegExp(`^${ORG}\\/meeting-vocabulary\\/(?:own|workspace)$`);
// KG-28: the member's day on Home.
const ORG_DAY_RE = new RegExp(`^${ORG}\\/day$`);
// KG-17: a question across the meetings the member can open.
const ORG_MEETING_QUESTIONS_RE = new RegExp(`^${ORG}\\/meeting-questions$`);
// KV-7: a transcript made elsewhere, as text in JSON.
const ORG_MEETING_IMPORTS_RE = new RegExp(`^${ORG}\\/meeting-imports$`);
// KE-2: past meetings whose people could be added, and adding them.
const ORG_MEETING_PEOPLE_RE = new RegExp(`^${ORG}\\/meeting-people$`);
// KE-6: what the member's notes say before a meeting.
const ORG_MEETING_BRIEFS_RE = new RegExp(`^${ORG}\\/meeting-briefs$`);
// KE-8: a first version of the member's About me page.
const ORG_ABOUT_ME_DRAFT_RE = new RegExp(`^${ORG}\\/about-me-draft$`);
// KX-2: the member's drafts of follow-ups.
const ORG_FOLLOW_UPS_RE = new RegExp(`^${ORG}\\/follow-ups$`);
const ORG_FOLLOW_UP_ID_RE = new RegExp(`^${ORG}\\/follow-ups\\/[^/]+$`);
// KX-3: from the member's own mail; and what became of one that is not known.
const ORG_FOLLOW_UP_SEND_RE = new RegExp(`^${ORG}\\/follow-ups\\/[^/]+\\/(?:send|settle)$`);
// KG-27: the member's own to-dos.
const ORG_TODOS_RE = new RegExp(`^${ORG}\\/todos$`);
const ORG_TODO_ID_RE = new RegExp(`^${ORG}\\/todos\\/[^/]+$`);
// KG-12: a chunk transcribed on the device, sent instead of its audio (small
// JSON). Counted in the `meetings` family, not `meetings_audio`: no audio
// crosses, and a reconnect replays a recording's worth of them at once.
const ORG_MEETING_DEVICE_TRANSCRIPT_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/transcript\\/device\\/[^/]+$`);
// KW-2: a link for the people in the meeting.
const ORG_MEETING_PARTICIPANT_LINK_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/participant-link$`);
// KX-5: where a recurring meeting is filed.
const ORG_MEETING_SERIES_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/series$`);
// KX-4: notes shared with the people who were there.
const ORG_MEETING_SHARE_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/share$`);
// KW-3: which meetings may be recorded, and what applies to one.
const ORG_RECORDING_RULES_RE = new RegExp(`^${ORG}\\/recording-rules$`);
const ORG_RECORDING_RULE_ID_RE = new RegExp(`^${ORG}\\/recording-rules\\/[^/]+$`);
const ORG_MEETING_RECORDING_CHECK_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/recording-check$`);
// KG-6.
const ORG_MEETING_LIVE_RE = new RegExp(`^${ORG}\\/meetings\\/[^/]+\\/live$`);

// KH-1: the chat. A member's conversations, a question to one, Stop, and the
// socket its answer comes on (meetings-live.ts, as the live transcript's).
const ORG_CHATS_RE = new RegExp(`^${ORG}\\/chats$`);
const ORG_CHAT_ID_RE = new RegExp(`^${ORG}\\/chats\\/[^/]+$`);
const ORG_CHAT_MESSAGES_RE = new RegExp(`^${ORG}\\/chats\\/[^/]+\\/messages$`);
// KH-5: the prompts members save.
const ORG_CHAT_PROMPTS_RE = new RegExp(`^${ORG}\\/chat-prompts$`);
const ORG_CHAT_PROMPT_ID_RE = new RegExp(`^${ORG}\\/chat-prompts\\/[^/]+$`);
// KH-4: the member applies what an answer proposed, or undoes it.
const ORG_CHAT_PROPOSAL_RE = new RegExp(`^${ORG}\\/chats\\/[^/]+\\/messages\\/[^/]+\\/proposals\\/[^/]+\\/(?:apply|undo)$`);
const ORG_CHAT_STOP_RE = new RegExp(`^${ORG}\\/chats\\/[^/]+\\/stop$`);
const ORG_CHAT_LIVE_RE = new RegExp(`^${ORG}\\/chats\\/[^/]+\\/live$`);

/** Each route with the methods meetings-worker answers on it. */
const ROUTES: ReadonlyArray<{ pattern: RegExp; methods: ReadonlySet<string> }> = [
  { pattern: ORG_MEETINGS_RE, methods: new Set(["GET", "POST"]) },
  // KG-8: PATCH sets the meeting's default template.
  { pattern: ORG_MEETING_ID_RE, methods: new Set(["GET", "PATCH"]) },
  { pattern: ORG_MEETING_AUDIO_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_MEETING_STOP_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MEETING_TRANSCRIPT_RE, methods: new Set(["GET", "DELETE"]) },
  { pattern: ORG_MEETING_SPEAKER_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_MEETING_SNAPSHOTS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_SNAPSHOT_ID_RE, methods: new Set(["DELETE"]) },
  { pattern: ORG_MEETING_DEVICE_TRANSCRIPT_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_MEETING_ACTION_ITEMS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_ENHANCE_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MEETING_ENHANCE_RUNS_RE, methods: new Set(["GET"]) },
  { pattern: ORG_MEETING_TEMPLATES_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_TEMPLATE_ID_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_MEETING_PARTICIPANT_LINK_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MEETING_SERIES_RE, methods: new Set(["GET", "PUT", "DELETE"]) },
  { pattern: ORG_MEETING_SHARE_RE, methods: new Set(["POST"]) },
  { pattern: ORG_RECORDING_RULES_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_RECORDING_RULE_ID_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_MEETING_RECORDING_CHECK_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_LIVE_RE, methods: new Set(["GET"]) },
  { pattern: ORG_MEETING_PREFS_RE, methods: new Set(["GET", "PATCH"]) },
  { pattern: ORG_MEETING_VOCABULARY_RE, methods: new Set(["GET"]) },
  { pattern: ORG_MEETING_VOCABULARY_LIST_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_TODOS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_PEOPLE_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_MEETING_BRIEFS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_ABOUT_ME_DRAFT_RE, methods: new Set(["POST"]) },
  { pattern: ORG_FOLLOW_UPS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_FOLLOW_UP_ID_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_FOLLOW_UP_SEND_RE, methods: new Set(["POST"]) },
  { pattern: ORG_DAY_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MEETING_QUESTIONS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_MEETING_IMPORTS_RE, methods: new Set(["POST"]) },
  { pattern: ORG_TODO_ID_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_MEETING_EVENT_PREFS_RE, methods: new Set(["PUT"]) },
  { pattern: ORG_CHATS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_CHAT_ID_RE, methods: new Set(["GET", "PATCH", "DELETE"]) },
  { pattern: ORG_CHAT_MESSAGES_RE, methods: new Set(["POST"]) },
  { pattern: ORG_CHAT_PROMPTS_RE, methods: new Set(["GET", "POST"]) },
  { pattern: ORG_CHAT_PROMPT_ID_RE, methods: new Set(["PATCH", "DELETE"]) },
  { pattern: ORG_CHAT_PROPOSAL_RE, methods: new Set(["POST"]) },
  { pattern: ORG_CHAT_STOP_RE, methods: new Set(["POST"]) },
  { pattern: ORG_CHAT_LIVE_RE, methods: new Set(["GET"]) },
];

const FORWARDED_HEADERS = ["content-type", "content-length", "traceparent", "idempotency-key", "x-audio-duration-ms", "x-meeting-names"];

const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);

export function isMeetingsRoute(pathname: string): boolean {
  return ROUTES.some((route) => route.pattern.test(pathname));
}

/** A chunk upload: `PUT …/meetings/{id}/audio/{seq}`. */
export function isMeetingAudioUpload(pathname: string, method: string): boolean {
  return method === "PUT" && ORG_MEETING_AUDIO_RE.test(pathname);
}

/** An Enhance run: `POST …/meetings/{id}/enhance` (one LLM call each). */
export function isMeetingEnhance(pathname: string, method: string): boolean {
  return method === "POST" && ORG_MEETING_ENHANCE_RE.test(pathname);
}

/** A question across meetings (KG-17): one LLM call each, counted with Enhance's. */
export function isMeetingQuestion(pathname: string, method: string): boolean {
  return method === "POST" && ORG_MEETING_QUESTIONS_RE.test(pathname);
}

/** A follow-up being written (KX-2): one LLM call, counted with Enhance's; or sent (KX-3), as rarely. Neither is replayed: a draft goes out once by itself. */
export function isFollowUpWrite(pathname: string, method: string): boolean {
  return method === "POST" && (ORG_FOLLOW_UPS_RE.test(pathname) || ORG_FOLLOW_UP_SEND_RE.test(pathname));
}

/** The live socket's upgrade: `GET …/meetings/{id}/live` (KG-6). */
export function isMeetingLive(pathname: string, method: string): boolean {
  return method === "GET" && ORG_MEETING_LIVE_RE.test(pathname);
}

/** A question to the chat (KH-1): several LLM calls each. */
export function isChatQuestion(pathname: string, method: string): boolean {
  return method === "POST" && ORG_CHAT_MESSAGES_RE.test(pathname);
}

/** The chat's socket (KH-1). */
export function isChatLive(pathname: string, method: string): boolean {
  return method === "GET" && ORG_CHAT_LIVE_RE.test(pathname);
}

/** The rate-limit family a meetings request is counted under. */
export function meetingsRouteFamily(pathname: string, method: string): RouteFamily {
  if (isMeetingLive(pathname, method)) return "meetings_live";
  if (isChatLive(pathname, method)) return "chat_live";
  if (isChatQuestion(pathname, method)) return "chat_ask";
  if (isMeetingAudioUpload(pathname, method)) return "meetings_audio";
  if (isMeetingEnhance(pathname, method) || isMeetingQuestion(pathname, method) || isFollowUpWrite(pathname, method) || ORG_ABOUT_ME_DRAFT_RE.test(pathname)) return "meetings_enhance";
  return "meetings";
}

export async function handleMeetingsRoute(
  request: Request,
  env: Env,
  requestId: string,
  pathname: string,
): Promise<Response> {
  const route = ROUTES.find((candidate) => candidate.pattern.test(pathname));
  if (!route || !route.methods.has(request.method)) {
    return errorResponse("unsupported", "Method not allowed", 405, requestId);
  }
  if (isMeetingLive(pathname, request.method)) return handleMeetingLive(request, env, requestId, pathname);
  if (isChatLive(pathname, request.method)) return handleMeetingLive(request, env, requestId, pathname, undefined, "chat_live");
  const audioUpload = isMeetingAudioUpload(pathname, request.method);

  // Creating a meeting is an unsafe POST that makes a page: it keeps the
  // baseline's Idempotency-Key replay, so a retried create makes one meeting.
  // A chunk upload keeps it too: the store holds the (small, JSON) response,
  // never the request body, which streams through unread either way. The
  // upload is also idempotent on its own — the same (meeting, seq) again
  // replaces the chunk, or is a no-op once it is transcribed — so a retry
  // without the header is safe as well. Stop is idempotent by state.
  return replayOrExecute(request, requestId, env, meetingsRouteFamily(pathname, request.method), async () => {
    if (!env.IDENTITY_WORKER) {
      return errorResponse("internal_error", "Authentication service unavailable", 503, requestId);
    }
    if (!env.MEETINGS_WORKER) {
      return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
    }

    const timings = createTimings();
    const endTotal = timings.start("edge_total");
    const sessionResult = await timings.measure("edge_auth", () => resolveActor(request, env, requestId));
    if ("error" in sessionResult) {
      return sessionResult.error;
    }

    const headers = new Headers();
    headers.set("x-request-id", requestId);
    headers.set("x-actor-subject-id", sessionResult.subjectId);
    headers.set("x-actor-subject-type", sessionResult.subjectType);
    headers.set("x-actor-email", sessionResult.email);
    for (const name of FORWARDED_HEADERS) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }

    const url = new URL(request.url);
    const target = new URL(pathname + url.search, "https://meetings.internal");
    const init: RequestInit = { method: request.method, headers };
    // Handed on as the stream it arrived as — never read or buffered here, so
    // a 4 MiB chunk costs the edge no memory; meetings-worker counts and caps it.
    if (BODY_METHODS.has(request.method)) init.body = request.body;

    try {
      const downstream = await timings.measure("edge_downstream", () =>
        env.MEETINGS_WORKER!.fetch(target.toString(), init),
      );
      const res = new Response(downstream.body, {
        status: downstream.status,
        headers: downstream.headers,
      });
      endTotal();
      const label = audioUpload
        ? "edge.meetings_audio"
        : isMeetingEnhance(pathname, request.method)
          ? "edge.meetings_enhance"
          : "edge.meetings";
      return withEdgeTimings(res, requestId, label, timings);
    } catch {
      return errorResponse("internal_error", "Meetings service unavailable", 503, requestId);
    }
    // An answer is written from what this member may open now: it is never
    // stored, nor replayed to whoever sends the same key. A question to the
    // chat is the member's own words: kept in their conversation only. And a
    // participants' link (KW-2) is told once, and kept nowhere. A draft (KX-2)
    // is its member's, and a share's answer (KX-4) has the maker's invite:
    // neither is kept.
  }, isMeetingQuestion(pathname, request.method) || ORG_MEETING_BRIEFS_RE.test(pathname) || isChatQuestion(pathname, request.method) || ORG_MEETING_PARTICIPANT_LINK_RE.test(pathname) || ORG_MEETING_SHARE_RE.test(pathname) || ORG_FOLLOW_UPS_RE.test(pathname) || ORG_FOLLOW_UP_ID_RE.test(pathname) || ORG_FOLLOW_UP_SEND_RE.test(pathname) ? { idempotency: "off" } : {});
}
