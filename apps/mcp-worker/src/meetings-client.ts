// Internal service-binding client for meetings-worker (KG-9).
//
// Every call carries the connection's member as x-actor-*, the connection as
// x-agent-connection-id and `x-internal-caller: mcp-worker`, to the internal
// host. meetings-worker checks the connection as pages-worker does (live, same
// member, same workspace, read-only → GET only) and forwards it on every page
// call it makes, so root-page confinement and agent attribution hold for
// meetings exactly as they do for pages.

import type {
  EnhanceMeetingResponse,
  GetMeetingResponse,
  GetTranscriptResponse,
  ListMeetingTemplatesResponse,
  ListMeetingsResponse,
  PublicEnhanceRun,
} from "@saas/contracts/meetings";
import type { PublicAgentConnection } from "@saas/contracts/pages";
import type { Env } from "./env.js";

const MEETINGS_INTERNAL_ORIGIN = "https://meetings.internal";
const INTERNAL_CALLER = "mcp-worker";

const MEETING_ID_RE = /^mtg_[0-9a-f]{32}$/;
const CURSOR_RE = /^[A-Za-z0-9+/=_-]{1,512}$/;
// KG-8: `builtin:<slug>` or `tpl_<32 hex>`.
const TEMPLATE_ID_RE = /^(?:builtin:[a-z0-9-]{1,48}|tpl_[0-9a-f]{32})$/;

export class MeetingsClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = "MeetingsClientError";
  }
}

export function assertMeetingId(value: string): string {
  if (!MEETING_ID_RE.test(value)) {
    throw new MeetingsClientError("Invalid meetingId (expected mtg_ followed by 32 hex characters).", 400, "invalid_id");
  }
  return value;
}

export function assertTemplateId(value: string): string {
  if (!TEMPLATE_ID_RE.test(value)) {
    throw new MeetingsClientError(
      "Invalid templateId (expected builtin:<name> or tpl_ followed by 32 hex characters; call list_meeting_templates).",
      400,
      "invalid_id",
    );
  }
  return value;
}

function assertCursor(value: string): string {
  if (!CURSOR_RE.test(value)) {
    throw new MeetingsClientError("Invalid cursor.", 400, "invalid_cursor");
  }
  return value;
}

interface ApiErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: Record<string, unknown>;
  };
}

function runReason(details: Record<string, unknown> | undefined): string | null {
  const run = details?.run as Partial<PublicEnhanceRun> | undefined;
  return typeof run?.error === "string" ? run.error : null;
}

/** meetings-worker's answer, as a message an agent can act on. */
export function mapMeetingsError(status: number, body: ApiErrorEnvelope | null, retryAfter: string | null): MeetingsClientError {
  const code = body?.error?.code;
  const details = body?.error?.details;

  if (status === 404) {
    return new MeetingsClientError(
      "Meeting not found (or this connection does not have access to it).",
      404,
      code ?? "not_found",
    );
  }
  if (status === 409) {
    if (code === "enhanced_notes_edited") {
      return new MeetingsClientError(
        "The Enhanced notes on this meeting's page were edited since Enhance last wrote them. Call enhance_meeting again with confirm: true (and a new idempotencyKey) to replace them.",
        409,
        code,
      );
    }
    if (code === "transcript_deleted") {
      return new MeetingsClientError(
        "This meeting's transcript was deleted, so its Enhanced notes are kept as they are; Enhance cannot rewrite them.",
        409,
        code,
      );
    }
    if (code === "enhance_in_progress") {
      return new MeetingsClientError(
        "Enhance is already running for this meeting; try again in a minute.",
        409,
        code,
      );
    }
    const state = typeof details?.state === "string" ? ` (state: ${details.state})` : "";
    return new MeetingsClientError(
      `The meeting is not ready to enhance${state}; wait until it has stopped recording and finished transcribing.`,
      409,
      code ?? "conflict",
    );
  }
  // KW-4: the workspace turned it off; the connection is not what is wrong.
  if (status === 403 && code === "turned_off_by_workspace") {
    return new MeetingsClientError(body?.error?.message ?? "The workspace has this turned off.", status, code);
  }
  if (status === 422) {
    if (code === "nothing_to_enhance") {
      return new MeetingsClientError(
        "Nothing to enhance: the meeting has no transcript and its page has no notes.",
        422,
        code,
      );
    }
    if (code === "unknown_template") {
      return new MeetingsClientError(
        "No such meeting template in this workspace (it may have been deleted). Call list_meeting_templates and pass one of its ids as templateId.",
        422,
        code,
      );
    }
    return new MeetingsClientError(body?.error?.message ?? "Invalid request parameters.", 422, code);
  }
  if (status === 503 && code === "llm_not_configured") {
    return new MeetingsClientError(
      "Enhance is not set up in this Keeper environment (no LLM key is configured). Ask the workspace owner; reading meetings and transcripts still works.",
      503,
      code,
    );
  }
  if (status === 502 && code === "enhance_failed") {
    const reason = runReason(details);
    return new MeetingsClientError(
      `Enhance could not write the notes${reason ? ` (reason: ${reason})` : ""}. The meeting's page is unchanged; you may try again.`,
      502,
      code,
    );
  }
  if (status === 429) {
    const wait = retryAfter ? ` Retry after ${retryAfter}s.` : "";
    return new MeetingsClientError(`Rate limited.${wait}`, 429, code ?? "rate_limited");
  }
  if (status === 400) {
    return new MeetingsClientError(body?.error?.message ?? "Invalid request parameters.", 400, code);
  }
  if (status === 401 || status === 403) {
    return new MeetingsClientError("This connection is not authorized for that action.", status, code);
  }
  return new MeetingsClientError("Keeper meetings service error; please try again.", status, code);
}

export class MeetingsClient {
  constructor(
    private readonly env: Env,
    public readonly connection: PublicAgentConnection,
    private readonly requestId: string,
  ) {}

  /** `path` is under `…/meetings`, or under the workspace (`/meeting-templates`) with `scope: "org"`. */
  private async request<T>(method: string, path: string, body?: unknown, scope: "meetings" | "org" = "meetings"): Promise<T> {
    if (!this.env.MEETINGS_WORKER) {
      throw new MeetingsClientError("Meetings service is not configured.", 503, "unavailable");
    }
    const headers: Record<string, string> = {
      "x-actor-subject-id": this.connection.userId,
      "x-actor-subject-type": "user",
      "x-agent-connection-id": this.connection.id,
      "x-internal-caller": INTERNAL_CALLER,
      "x-request-id": this.requestId,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }

    const res = await this.env.MEETINGS_WORKER.fetch(
      `${MEETINGS_INTERNAL_ORIGIN}/v1/organizations/${encodeURIComponent(this.connection.orgId)}${scope === "meetings" ? "/meetings" : ""}${path}`,
      init,
    );
    if (!res.ok) {
      let errBody: ApiErrorEnvelope | null = null;
      try {
        errBody = (await res.json()) as ApiErrorEnvelope;
      } catch {
        errBody = null;
      }
      throw mapMeetingsError(res.status, errBody, res.headers.get("retry-after"));
    }
    const json = (await res.json()) as { data?: T };
    if (!json.data) {
      throw new MeetingsClientError("Unexpected empty response from meetings service.", 502);
    }
    return json.data;
  }

  async listMeetings(opts: { cursor?: string; limit: number }): Promise<ListMeetingsResponse> {
    const params = new URLSearchParams();
    params.set("limit", String(opts.limit));
    if (opts.cursor !== undefined) params.set("cursor", assertCursor(opts.cursor));
    return this.request<ListMeetingsResponse>("GET", `?${params.toString()}`);
  }

  async getMeeting(meetingId: string): Promise<GetMeetingResponse> {
    assertMeetingId(meetingId);
    return this.request<GetMeetingResponse>("GET", `/${meetingId}`);
  }

  async getTranscript(meetingId: string, opts: { cursor?: string; limit: number }): Promise<GetTranscriptResponse> {
    assertMeetingId(meetingId);
    const params = new URLSearchParams();
    params.set("limit", String(opts.limit));
    if (opts.cursor !== undefined) params.set("cursor", assertCursor(opts.cursor));
    return this.request<GetTranscriptResponse>("GET", `/${meetingId}/transcript?${params.toString()}`);
  }

  async enhance(meetingId: string, confirm: boolean, templateId?: string): Promise<EnhanceMeetingResponse> {
    assertMeetingId(meetingId);
    if (templateId !== undefined) assertTemplateId(templateId);
    const body: { confirm?: true; templateId?: string } = {};
    if (confirm) body.confirm = true;
    if (templateId !== undefined) body.templateId = templateId;
    return this.request<EnhanceMeetingResponse>("POST", `/${meetingId}/enhance`, body);
  }

  /** KG-8: the built-in templates and the workspace's. */
  async listTemplates(): Promise<ListMeetingTemplatesResponse> {
    return this.request<ListMeetingTemplatesResponse>("GET", "/meeting-templates", undefined, "org");
  }
}
