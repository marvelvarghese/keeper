import type { ActionItemsResponse, AddActionItemsRequest, AboutMeDraftResponse, MeetingBriefRequest, MeetingBriefResponse, MeetingPeopleResponse } from "@saas/contracts/knowledge";
import {
  MEETING_AUDIO_DURATION_HEADER,
  MEETING_AUDIO_SOURCES_PARAM,
  type AskMeetingsRequest,
  type AskMeetingsResponse,
  type CreateMeetingRequest,
  type CreateMeetingResponse,
  type CreateMeetingTemplateRequest,
  type DeleteMeetingTemplateResponse,
  type ListMeetingTemplatesResponse,
  type MeetingTemplateResponse,
  type UpdateMeetingRequest,
  type UpdateMeetingResponse,
  type UpdateMeetingTemplateRequest,
  type EnhanceMeetingRequest,
  type EnhanceMeetingResponse,
  type GetMeetingResponse,
  type ImportTranscriptRequest,
  type ListEnhanceRunsResponse,
  type GetTranscriptResponse,
  type ListMeetingsResponse,
  type RememberSeriesRequest,
  type SeriesResponse,
  type ShareMeetingRequest,
  type ShareMeetingResponse,
  type PublicMeeting,
  type PutDeviceTranscriptRequest,
  type PutDeviceTranscriptResponse,
  type StopMeetingResponse,
  type UploadAudioChunkResponse,
  type GetMeetingPrefsResponse,
  type PutEventPrefsRequest,
  type PutEventPrefsResponse,
  type UpdateMeetingPrefsRequest,
  type AddSnapshotResponse,
  type DeleteSnapshotResponse,
  type DeleteTranscriptResponse,
  type ListSnapshotsResponse,
  type NameSpeakerResponse,
  type ConfirmRecordingRequest,
  type CreateRecordingRuleRequest,
  type DeleteRecordingRuleResponse,
  type ListRecordingRulesResponse,
  type ParticipantLinkResponse,
  type RecordingCheckResponse,
  type RecordingRuleResponse,
  type UpdateRecordingRuleRequest,
  type StopMeetingRequest,
  type VocabularyResponse,
  type CreateTodoRequest,
  type DayRequest,
  type DayResponse,
  type ListTodosResponse,
  type TodoResponse,
  type UpdateTodoRequest,
} from "@saas/contracts/meetings";
import { encodeSpokenNames, MEETING_NAMES_HEADER, type SpokenName } from "@saas/contracts/meetings-names";
import { AUDIO_ACTIVITY_PARAM, encodeActivity, type AudioActivity } from "@saas/contracts/meetings-activity";
import type { RequestOptions, Transport } from "./transport.js";

/** Query for {@link MeetingsClient.list}. */
export interface ListMeetingsQuery {
  /** How many to return (server default 50, at most 100). */
  limit?: number;
  /** KG-24: only meetings that happened from this instant (ISO-8601)… */
  from?: string;
  /** …to this one, at most 31 days later. */
  to?: string;
  /** KG-32: only meetings the caller made or recorded; for an agent, its member. Goes with every option but `pageId` and `calendarEvent`. */
  mine?: boolean;
  /** `nextCursor` from the previous page. */
  cursor?: string;
  /**
   * The meeting this page (`pg_…`) holds, if any: the answer is a list of
   * zero or one, and `limit` and `cursor` are ignored (KG-5). See also
   * {@link MeetingsClient.getByPage}.
   */
  pageId?: string;
  /**
   * The caller's own meeting for this calendar event (`<provider>:<eventId>`,
   * KG-15), as zero or one. See {@link MeetingsClient.getByCalendarEvent}.
   */
  calendarEvent?: string;
}

/**
 * Meetings resource client (`client.meetings`): a meeting is a page plus a
 * recording (`mtg_…`). Access to a meeting is access to its page.
 */
export class MeetingsClient {
  /** The workspace's Enhance templates (KG-8): `client.meetings.templates`. */
  readonly templates: MeetingTemplatesClient;
  /** The member's own meeting settings (KG-25): `client.meetings.prefs`. */
  readonly prefs: MeetingPrefsClient;
  /** The member's own to-dos (KG-27): `client.meetings.todos`. */
  readonly todos: TodosClient;

  /** Which meetings may be recorded (KW-3), for owners and admins: `client.meetings.rules`. */
  readonly rules: RecordingRulesClient;

  constructor(private readonly transport: Transport) {
    this.rules = new RecordingRulesClient(transport);
    this.templates = new MeetingTemplatesClient(transport);
    this.prefs = new MeetingPrefsClient(transport);
    this.todos = new TodosClient(transport);
  }

  /**
   * POST /v1/organizations/:orgId/meetings
   *
   * Makes the meeting's page (titled `Meeting <date>` unless `title` is given,
   * under `parentId` if given) and the meeting, in state `idle`. Pass
   * `opts.idempotencyKey` so a retried create makes one meeting.
   *
   * KG-10: `body.id` chooses the meeting's id (a v4 `mtg_…`, see
   * `isClientMeetingId`), and `body.pageId` attaches the meeting to a page
   * that already exists instead of making one (`id` required; no `title` or
   * `parentId`). The same `id` and `pageId` again answers 200 with the
   * meeting (a replay); the id with another page, or taken, 409.
   */
  create(orgId: string, body: CreateMeetingRequest = {}, opts: RequestOptions = {}): Promise<CreateMeetingResponse> {
    return this.transport.request<CreateMeetingResponse>(
      { method: "POST", path: `${orgPath(orgId)}/meetings`, body },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/meeting-imports — a finished meeting from a
   * transcript made elsewhere: the text of a .vtt or .srt file, or plain text
   * (KV-7). 422 with the reason when it cannot be read; nothing is made then.
   */
  importTranscript(orgId: string, body: ImportTranscriptRequest, opts: RequestOptions = {}): Promise<CreateMeetingResponse> {
    return this.transport.request<CreateMeetingResponse>(
      { method: "POST", path: `${orgPath(orgId)}/meeting-imports`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/meetings/:meetingId */
  get(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<GetMeetingResponse> {
    return this.transport.request<GetMeetingResponse>(
      { method: "GET", path: `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/meetings/:meetingId/participant-link
   *
   * A link's token for the people in the meeting (KW-2): whoever has it sees
   * who is recording and can stop it for good. Told once. 409 when the
   * meeting cannot be recorded any more.
   */
  createParticipantLink(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<ParticipantLinkResponse> {
    return this.transport.request<ParticipantLinkResponse>(
      { method: "POST", path: `${meetingPath(orgId, meetingId)}/participant-link` },
      opts,
    );
  }

  /** GET …/meetings/:meetingId/recording-check: which of the workspace's rules applies to recording it (KW-3); null when none does. */
  checkRecording(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<RecordingCheckResponse> {
    return this.transport.request<RecordingCheckResponse>({ method: "GET", path: `${meetingPath(orgId, meetingId)}/recording-check` }, opts);
  }

  /** POST …/meetings/:meetingId/recording-check: the member confirms what a rule asks (KW-3). Answers what applies then. */
  confirmRecording(orgId: string, meetingId: string, body: ConfirmRecordingRequest, opts: RequestOptions = {}): Promise<RecordingCheckResponse> {
    return this.transport.request<RecordingCheckResponse>(
      { method: "POST", path: `${meetingPath(orgId, meetingId)}/recording-check`, body },
      opts,
    );
  }

  /**
   * PATCH /v1/organizations/:orgId/meetings/:meetingId
   *
   * Sets the template Enhance uses by default for this meeting (KG-8):
   * `builtin:<slug>` or `tpl_…`, or null for General. An unknown template
   * answers 422 `unknown_template`.
   */
  update(
    orgId: string,
    meetingId: string,
    body: UpdateMeetingRequest,
    opts: RequestOptions = {},
  ): Promise<UpdateMeetingResponse> {
    return this.transport.request<UpdateMeetingResponse>(
      { method: "PATCH", path: meetingPath(orgId, meetingId), body },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/meetings
   *
   * Newest first. `nextCursor` is null on the last page; otherwise pass it
   * back as `query.cursor`.
   */
  /**
   * POST /v1/organizations/:orgId/meetings' sibling `…/day` (KG-28): the
   * member's day on Home — the brief, what changed, the next meeting and
   * yesterday in short. Send today's calendar events; the server adds the rest.
   */
  day(orgId: string, body: DayRequest, opts: RequestOptions = {}): Promise<DayResponse> {
    return this.transport.request<DayResponse>({ method: "POST", path: `${orgPath(orgId)}/day`, body }, opts);
  }

  /** GET …/meetings/{id}/action-items: the notes' action items and whether each is a task already (KE-4). `names`: what the member is called. */
  actionItems(orgId: string, meetingId: string, names: readonly string[] = [], opts: RequestOptions = {}): Promise<ActionItemsResponse> {
    const query = names.length > 0 ? `?${names.map((n) => `name=${encodeURIComponent(n)}`).join("&")}` : "";
    return this.transport.request<ActionItemsResponse>({ method: "GET", path: `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}/action-items${query}` }, opts);
  }

  /** POST …/meetings/{id}/action-items: adds these to the tasks database. */
  addActionItems(orgId: string, meetingId: string, body: AddActionItemsRequest, opts: RequestOptions = {}): Promise<ActionItemsResponse> {
    return this.transport.request<ActionItemsResponse>({ method: "POST", path: `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}/action-items`, body }, opts);
  }

  /** …/meetings/{id}/series: where this recurring meeting is filed (KX-5). `remember` keeps where this one is, with whether the member was told that others can read there; `forget` drops it. */
  series(orgId: string, meetingId: string, action: "read" | "forget" | { remember: RememberSeriesRequest } = "read", opts: RequestOptions = {}): Promise<SeriesResponse> {
    const method = action === "read" ? "GET" : action === "forget" ? "DELETE" : "PUT";
    return this.transport.request<SeriesResponse>({ method, path: `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}/series`, ...(typeof action === "object" ? { body: action.remember } : {}) }, opts);
  }

  /** POST …/meetings/{id}/share: once its page was given to these people, says so, and whether guests read the transcript (KX-4). */
  share(orgId: string, meetingId: string, body: ShareMeetingRequest, opts: RequestOptions = {}): Promise<ShareMeetingResponse> {
    return this.transport.request<ShareMeetingResponse>({ method: "POST", path: `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}/share`, body }, opts);
  }

  /** POST …/about-me-draft: writes a first About me from the member's own meetings. 503 without a notes model (KE-8). */
  draftAboutMe(orgId: string, opts: RequestOptions = {}): Promise<AboutMeDraftResponse> {
    return this.transport.request<AboutMeDraftResponse>({ method: "POST", path: `${orgPath(orgId)}/about-me-draft`, body: {} }, opts);
  }

  /** POST …/meeting-briefs: what the member's own notes say of the people of an invite (KE-6). */
  brief(orgId: string, body: MeetingBriefRequest, opts: RequestOptions = {}): Promise<MeetingBriefResponse> {
    return this.transport.request<MeetingBriefResponse>({ method: "POST", path: `${orgPath(orgId)}/meeting-briefs`, body }, opts);
  }

  /** GET …/meeting-people: past meetings whose people could go to the member's own databases (KE-2). */
  people(orgId: string, opts: RequestOptions = {}): Promise<MeetingPeopleResponse> {
    return this.transport.request<MeetingPeopleResponse>({ method: "GET", path: `${orgPath(orgId)}/meeting-people` }, opts);
  }

  /** POST …/meeting-people: use them. They are read over the next minutes. */
  usePastPeople(orgId: string, opts: RequestOptions = {}): Promise<MeetingPeopleResponse> {
    return this.transport.request<MeetingPeopleResponse>({ method: "POST", path: `${orgPath(orgId)}/meeting-people`, body: {} }, opts);
  }

  /**
   * KG-17: ask a question across the meetings the caller can open. The answer
   * cites them as `[n]`. 503 `llm_not_configured` until the LLM key is set.
   */
  ask(orgId: string, body: AskMeetingsRequest, opts: RequestOptions = {}): Promise<AskMeetingsResponse> {
    return this.transport.request<AskMeetingsResponse>({ method: "POST", path: `${orgPath(orgId)}/meeting-questions`, body }, opts);
  }

  list(orgId: string, query: ListMeetingsQuery = {}, opts: RequestOptions = {}): Promise<ListMeetingsResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    if (query.pageId !== undefined) params.pageId = query.pageId;
    if (query.calendarEvent !== undefined) params.calendarEvent = query.calendarEvent;
    if (query.from !== undefined) params.from = query.from;
    if (query.to !== undefined) params.to = query.to;
    if (query.mine) params.mine = "1";
    return this.transport.request<ListMeetingsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/meetings`, query: params },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/meetings?pageId=…
   *
   * The meeting the page holds, or null when it holds none (or the caller
   * may not open it). An ordinary page is not an error.
   */
  async getByPage(orgId: string, pageId: string, opts: RequestOptions = {}): Promise<PublicMeeting | null> {
    const res = await this.list(orgId, { pageId }, opts);
    // A server without the filter answers the whole list: only this page's meeting counts.
    return res.meetings.find((m) => m.pageId === pageId) ?? null;
  }

  /**
   * GET /v1/organizations/:orgId/meetings?calendarEvent=…
   *
   * The caller's meeting made from the calendar event `key`
   * (`<provider>:<eventId>`, KG-15), or null.
   */
  async getByCalendarEvent(orgId: string, key: string, opts: RequestOptions = {}): Promise<PublicMeeting | null> {
    const res = await this.list(orgId, { calendarEvent: key }, opts);
    const event = (m: PublicMeeting): string | null =>
      m.calendarEvent ? `${m.calendarEvent.provider}:${m.calendarEvent.eventId}` : null;
    return res.meetings.find((m) => event(m) === key) ?? null;
  }

  /**
   * PUT /v1/organizations/:orgId/meetings/:meetingId/audio/:seq
   *
   * Uploads one recorded chunk (at most 4 MiB and 60 seconds), sent raw with
   * its `Content-Type` (`audio/webm` or `audio/ogg`) and duration. The same
   * `seq` again replaces the chunk until it is transcribed, then is a no-op,
   * so a retry is safe; `opts.idempotencyKey` replays the first answer.
   * The first chunk moves the meeting from `idle` to `recording`.
   */
  uploadAudio(
    orgId: string,
    meetingId: string,
    seq: number,
    body: Blob | Uint8Array | ArrayBuffer,
    audio: UploadAudioOptions,
    opts: RequestOptions = {},
  ): Promise<UploadAudioChunkResponse> {
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      "content-type": audio.contentType ?? "audio/webm",
      [MEETING_AUDIO_DURATION_HEADER]: String(Math.round(audio.durationMs)),
      ...(audio.names && audio.names.length > 0 ? { [MEETING_NAMES_HEADER]: encodeSpokenNames(audio.names) } : {}),
    };
    // Copy bytes into a fresh ArrayBuffer-backed view so TS DOM BodyInit accepts it.
    const rawBody: BodyInit =
      body instanceof Uint8Array ? new Uint8Array(body) : body instanceof ArrayBuffer ? new Uint8Array(body) : body;
    const query = audio.activity
      ? `?${AUDIO_ACTIVITY_PARAM}=${encodeURIComponent(encodeActivity(audio.activity))}`
      : audio.oneSource
        ? `?${MEETING_AUDIO_SOURCES_PARAM}=1`
        : "";
    return this.transport.request<UploadAudioChunkResponse>(
      { method: "PUT", path: `${meetingPath(orgId, meetingId)}/audio/${encodeURIComponent(String(seq))}${query}`, rawBody },
      { ...opts, headers },
    );
  }

  /** DELETE …/meetings/:meetingId/transcript — for good (KV-4); the page and its notes stay. 409 until it is finished. */
  deleteTranscript(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<DeleteTranscriptResponse> {
    return this.transport.request<DeleteTranscriptResponse>({ method: "DELETE", path: `${meetingPath(orgId, meetingId)}/transcript` }, opts);
  }

  /**
   * POST …/meetings/:meetingId/snapshots — a picture of what a shared tab or
   * window shows (KY-1), as WebP. 403 where the workspace keeps none, 409 when
   * the meeting takes no recording or has its fill of them.
   */
  addSnapshot(orgId: string, meetingId: string, picture: Blob | Uint8Array, at: { atMs: number; hash: string }, opts: RequestOptions = {}): Promise<AddSnapshotResponse> {
    const query = new URLSearchParams({ atMs: String(Math.round(at.atMs)), hash: at.hash }).toString();
    const rawBody: BodyInit = picture instanceof Uint8Array ? new Uint8Array(picture) : picture;
    return this.transport.request<AddSnapshotResponse>(
      { method: "POST", path: `${meetingPath(orgId, meetingId)}/snapshots?${query}`, rawBody },
      { ...opts, headers: { ...(opts.headers ?? {}), "content-type": "image/webp" } },
    );
  }

  /** GET …/meetings/:meetingId/snapshots — in the order they were shown. */
  listSnapshots(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<ListSnapshotsResponse> {
    return this.transport.request<ListSnapshotsResponse>({ method: "GET", path: `${meetingPath(orgId, meetingId)}/snapshots` }, opts);
  }

  /**
   * DELETE …/meetings/:meetingId/snapshots/:snapshotId — the picture and its
   * file, for good. 409 `snapshot_in_notes` when the meeting's page shows it,
   * unless `fromNotes` says to take it out of there too (KY-2).
   */
  deleteSnapshot(orgId: string, meetingId: string, snapshotId: string, fromNotes = false, opts: RequestOptions = {}): Promise<DeleteSnapshotResponse> {
    return this.transport.request<DeleteSnapshotResponse>({ method: "DELETE", path: `${meetingPath(orgId, meetingId)}/snapshots/${encodeURIComponent(snapshotId)}${fromNotes ? "?notes=1" : ""}` }, opts);
  }

  /** PUT …/meetings/:meetingId/speakers/:key — name a speaker in the whole transcript (KV-4); null takes the name away. */
  nameSpeaker(orgId: string, meetingId: string, key: string, name: string | null, opts: RequestOptions = {}): Promise<NameSpeakerResponse> {
    return this.transport.request<NameSpeakerResponse>(
      { method: "PUT", path: `${meetingPath(orgId, meetingId)}/speakers/${encodeURIComponent(key)}`, body: { name } },
      opts,
    );
  }

  /**
   * PUT /v1/organizations/:orgId/meetings/:meetingId/transcript/device/:chunkSeq
   *
   * Sends one chunk's transcript made on the device (the desktop app's
   * whisper.cpp, KG-12) instead of its audio: the segments (times relative to
   * the chunk) and the chunk's duration. The server stores them with
   * `source: "device"` and counts the chunk as received and transcribed; it
   * is not metered. The same chunk again, or one already transcribed from
   * its audio, answers 200 and changes nothing, so a retry is safe.
   */
  putDeviceTranscript(
    orgId: string,
    meetingId: string,
    chunkSeq: number,
    body: PutDeviceTranscriptRequest,
    opts: RequestOptions = {},
  ): Promise<PutDeviceTranscriptResponse> {
    return this.transport.request<PutDeviceTranscriptResponse>(
      {
        method: "PUT",
        path: `${meetingPath(orgId, meetingId)}/transcript/device/${encodeURIComponent(String(chunkSeq))}`,
        body,
      },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/meetings/:meetingId/stop
   *
   * Ends the recording and transcribes what is left (202). The meeting comes
   * back `ready`, or `transcribing` while the server finishes; poll `get`.
   */
  stop(orgId: string, meetingId: string, opts: RequestOptions = {}, body: StopMeetingRequest = {}): Promise<StopMeetingResponse> {
    return this.transport.request<StopMeetingResponse>(
      { method: "POST", path: `${meetingPath(orgId, meetingId)}/stop`, ...(Object.keys(body).length > 0 ? { body } : {}) },
      opts,
    );
  }

  /**
   * GET /v1/organizations/:orgId/meetings/:meetingId/transcript
   *
   * The segments in order (server default 500 a page, at most 2000).
   * `nextCursor` is null on the last page.
   */
  getTranscript(
    orgId: string,
    meetingId: string,
    query: TranscriptQuery = {},
    opts: RequestOptions = {},
  ): Promise<GetTranscriptResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    return this.transport.request<GetTranscriptResponse>(
      { method: "GET", path: `${meetingPath(orgId, meetingId)}/transcript`, query: params },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/meetings/:meetingId/enhance
   *
   * Writes Enhanced notes into the meeting's page after the member's notes,
   * from those notes and the transcript (KG-4). Running it again replaces the
   * last run's Enhanced notes; if the member edited them it answers 409
   * `enhanced_notes_edited` — ask, then send again with `{ confirm: true }`.
   * Other answers: 409 `enhance_in_progress`, 422 `nothing_to_enhance`,
   * 502 `enhance_failed` (the run says why), 503 `llm_not_configured`.
   * `body.templateId` (KG-8) picks the template and makes it the meeting's
   * default; an unknown or deleted one answers 422 `unknown_template`.
   */
  enhance(
    orgId: string,
    meetingId: string,
    body: EnhanceMeetingRequest = {},
    opts: RequestOptions = {},
  ): Promise<EnhanceMeetingResponse> {
    return this.transport.request<EnhanceMeetingResponse>(
      { method: "POST", path: `${meetingPath(orgId, meetingId)}/enhance`, body },
      opts,
    );
  }

  /** GET /v1/organizations/:orgId/meetings/:meetingId/enhance-runs — the recent runs, newest first. */
  listEnhanceRuns(orgId: string, meetingId: string, opts: RequestOptions = {}): Promise<ListEnhanceRunsResponse> {
    return this.transport.request<ListEnhanceRunsResponse>(
      { method: "GET", path: `${meetingPath(orgId, meetingId)}/enhance-runs` },
      opts,
    );
  }
}

/**
 * Meeting templates (`client.meetings.templates`, KG-8): Keeper's built-ins
 * (`builtin:<slug>`) and the workspace's own (`tpl_…`). Anyone who may read
 * meetings lists them; adding, editing and deleting is for owners and admins
 * (`meeting.template.manage`) — anyone else gets 404.
 */
export class MeetingTemplatesClient {
  constructor(private readonly transport: Transport) {}

  /** GET /v1/organizations/:orgId/meeting-templates — the built-ins first, then the workspace's, oldest first. */
  list(orgId: string, opts: RequestOptions = {}): Promise<ListMeetingTemplatesResponse> {
    return this.transport.request<ListMeetingTemplatesResponse>(
      { method: "GET", path: `${orgPath(orgId)}/meeting-templates` },
      opts,
    );
  }

  /**
   * POST /v1/organizations/:orgId/meeting-templates
   *
   * A name (1–80 characters) and Markdown instructions (1–8000). A workspace
   * holds at most 50: the 51st answers 422 `template_limit_reached`.
   */
  create(orgId: string, body: CreateMeetingTemplateRequest, opts: RequestOptions = {}): Promise<MeetingTemplateResponse> {
    return this.transport.request<MeetingTemplateResponse>(
      { method: "POST", path: `${orgPath(orgId)}/meeting-templates`, body },
      opts,
    );
  }

  /** PATCH /v1/organizations/:orgId/meeting-templates/:templateId — a workspace template's name and/or instructions. */
  update(
    orgId: string,
    templateId: string,
    body: UpdateMeetingTemplateRequest,
    opts: RequestOptions = {},
  ): Promise<MeetingTemplateResponse> {
    return this.transport.request<MeetingTemplateResponse>(
      { method: "PATCH", path: templatePath(orgId, templateId), body },
      opts,
    );
  }

  /**
   * DELETE /v1/organizations/:orgId/meeting-templates/:templateId
   *
   * Meetings that default to it keep its id; their next Enhance without a
   * template answers 422 `unknown_template` until another is picked.
   */
  delete(orgId: string, templateId: string, opts: RequestOptions = {}): Promise<DeleteMeetingTemplateResponse> {
    return this.transport.request<DeleteMeetingTemplateResponse>(
      { method: "DELETE", path: templatePath(orgId, templateId) },
      opts,
    );
  }
}

/** Options for {@link MeetingsClient.uploadAudio}. */
export interface UploadAudioOptions {
  /** The chunk's length in milliseconds, 1 to 60000. */
  durationMs: number;
  /** `audio/webm` (default) or `audio/ogg`, with parameters such as `codecs` if wanted. */
  contentType?: string;
  /**
   * Which source was loud when (KV-2), relative to the chunk: for a recording
   * of the microphone and a call, so its transcript says Me and Them.
   */
  activity?: readonly AudioActivity[];
  /**
   * The recording is the microphone alone (KV-8): the server keeps its audio
   * until its speakers are told apart, 24 hours at most.
   */
  oneSource?: boolean;
  /** Who the call showed speaking (KV-9), relative to the chunk. */
  names?: readonly SpokenName[];
}

/** Query for {@link MeetingsClient.getTranscript}. */
export interface TranscriptQuery {
  limit?: number;
  cursor?: string;
}

function templatePath(orgId: string, templateId: string): string {
  return `${orgPath(orgId)}/meeting-templates/${encodeURIComponent(templateId)}`;
}

function meetingPath(orgId: string, meetingId: string): string {
  return `${orgPath(orgId)}/meetings/${encodeURIComponent(meetingId)}`;
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}

/** Which meetings the workspace's people may record (`client.meetings.rules`, KW-3). 404 to all but owners and admins. */
export class RecordingRulesClient {
  constructor(private readonly transport: Transport) {}

  list(orgId: string, opts: RequestOptions = {}): Promise<ListRecordingRulesResponse> {
    return this.transport.request<ListRecordingRulesResponse>({ method: "GET", path: rulesPath(orgId) }, opts);
  }

  create(orgId: string, body: CreateRecordingRuleRequest, opts: RequestOptions = {}): Promise<RecordingRuleResponse> {
    return this.transport.request<RecordingRuleResponse>({ method: "POST", path: rulesPath(orgId), body }, opts);
  }

  update(orgId: string, ruleId: string, body: UpdateRecordingRuleRequest, opts: RequestOptions = {}): Promise<RecordingRuleResponse> {
    return this.transport.request<RecordingRuleResponse>({ method: "PATCH", path: `${rulesPath(orgId)}/${encodeURIComponent(ruleId)}`, body }, opts);
  }

  delete(orgId: string, ruleId: string, opts: RequestOptions = {}): Promise<DeleteRecordingRuleResponse> {
    return this.transport.request<DeleteRecordingRuleResponse>({ method: "DELETE", path: `${rulesPath(orgId)}/${encodeURIComponent(ruleId)}` }, opts);
  }
}

function rulesPath(orgId: string): string {
  return `${orgPath(orgId)}/recording-rules`;
}

/**
 * The member's own meeting settings (`client.meetings.prefs`, KG-25): record
 * automatically, the default template, the day brief, and a choice per
 * calendar event. Each member reads and writes only their own.
 */
export class MeetingPrefsClient {
  constructor(private readonly transport: Transport) {}

  /** GET …/meeting-prefs — the settings, and the choices for these events (`provider:eventId`, at most 100). */
  get(orgId: string, eventKeys: readonly string[] = [], opts: RequestOptions = {}): Promise<GetMeetingPrefsResponse> {
    const query: Record<string, string> = {};
    if (eventKeys.length > 0) query.events = eventKeys.join(",");
    return this.transport.request<GetMeetingPrefsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/meeting-prefs`, query },
      opts,
    );
  }

  /** PATCH …/meeting-prefs — change some settings; the others stay. */
  update(orgId: string, body: UpdateMeetingPrefsRequest, opts: RequestOptions = {}): Promise<GetMeetingPrefsResponse> {
    return this.transport.request<GetMeetingPrefsResponse>(
      { method: "PATCH", path: `${orgPath(orgId)}/meeting-prefs`, body },
      opts,
    );
  }

  /** GET …/meeting-vocabulary — the terms spelled as given: the member's own and the workspace's (KV-3). */
  getVocabulary(orgId: string, opts: RequestOptions = {}): Promise<VocabularyResponse> {
    return this.transport.request<VocabularyResponse>({ method: "GET", path: `${orgPath(orgId)}/meeting-vocabulary` }, opts);
  }

  /** PUT …/meeting-vocabulary/{own|workspace} — replace a list; the workspace's needs an owner or admin. */
  putVocabulary(
    orgId: string,
    whose: "own" | "workspace",
    terms: readonly string[],
    opts: RequestOptions = {},
  ): Promise<VocabularyResponse> {
    return this.transport.request<VocabularyResponse>(
      { method: "PUT", path: `${orgPath(orgId)}/meeting-vocabulary/${whose}`, body: { terms } },
      opts,
    );
  }

  /** PUT …/meeting-prefs/events/{key} — one event's choice; both null clears it. */
  setEvent(orgId: string, eventKey: string, body: PutEventPrefsRequest, opts: RequestOptions = {}): Promise<PutEventPrefsResponse> {
    return this.transport.request<PutEventPrefsResponse>(
      { method: "PUT", path: `${orgPath(orgId)}/meeting-prefs/events/${encodeURIComponent(eventKey)}`, body },
      opts,
    );
  }
}

/**
 * The member's own to-dos (`client.meetings.todos`, KG-27): theirs from
 * meetings' action items and the ones they add. Days are the member's own
 * (YYYY-MM-DD); `tzOffsetMinutes` (east of UTC) says when their day starts.
 */
export class TodosClient {
  constructor(private readonly transport: Transport) {}

  /** GET …/todos — open and due by `day`, and those done that day; with `all`, every open task too (KE-5). */
  list(orgId: string, day: string, tzOffsetMinutes = 0, opts: RequestOptions & { all?: boolean } = {}): Promise<ListTodosResponse> {
    return this.transport.request<ListTodosResponse>(
      { method: "GET", path: `${orgPath(orgId)}/todos`, query: { day, tz: tzOffsetMinutes, ...(opts.all ? { all: 1 } : {}) } },
      opts,
    );
  }

  /** POST …/todos */
  create(orgId: string, body: CreateTodoRequest, opts: RequestOptions = {}): Promise<TodoResponse> {
    return this.transport.request<TodoResponse>({ method: "POST", path: `${orgPath(orgId)}/todos`, body }, opts);
  }

  /** PATCH …/todos/{id} — its text, its day, or done. */
  update(orgId: string, id: string, body: UpdateTodoRequest, opts: RequestOptions = {}): Promise<TodoResponse> {
    return this.transport.request<TodoResponse>(
      { method: "PATCH", path: `${orgPath(orgId)}/todos/${encodeURIComponent(id)}`, body },
      opts,
    );
  }

  /** DELETE …/todos/{id} */
  delete(orgId: string, id: string, opts: RequestOptions = {}): Promise<{ deleted: boolean }> {
    return this.transport.request<{ deleted: boolean }>(
      { method: "DELETE", path: `${orgPath(orgId)}/todos/${encodeURIComponent(id)}` },
      opts,
    );
  }
}
