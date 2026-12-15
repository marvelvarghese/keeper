import type {
  CreateMeetingRequest,
  CreateMeetingResponse,
  GetMeetingResponse,
  ListMeetingsResponse,
} from "@saas/contracts/meetings";
import type { RequestOptions, Transport } from "./transport.js";

/** Query for {@link MeetingsClient.list}. */
export interface ListMeetingsQuery {
  /** How many to return (server default 50, at most 100). */
  limit?: number;
  /** `nextCursor` from the previous page. */
  cursor?: string;
}

/**
 * Meetings resource client (`client.meetings`): a meeting is a page plus a
 * recording (`mtg_…`). Access to a meeting is access to its page.
 */
export class MeetingsClient {
  constructor(private readonly transport: Transport) {}

  /**
   * POST /v1/organizations/:orgId/meetings
   *
   * Makes the meeting's page (titled `Meeting <date>` unless `title` is given,
   * under `parentId` if given) and the meeting, in state `idle`. Pass
   * `opts.idempotencyKey` so a retried create makes one meeting.
   */
  create(orgId: string, body: CreateMeetingRequest = {}, opts: RequestOptions = {}): Promise<CreateMeetingResponse> {
    return this.transport.request<CreateMeetingResponse>(
      { method: "POST", path: `${orgPath(orgId)}/meetings`, body },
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
   * GET /v1/organizations/:orgId/meetings
   *
   * Newest first. `nextCursor` is null on the last page; otherwise pass it
   * back as `query.cursor`.
   */
  list(orgId: string, query: ListMeetingsQuery = {}, opts: RequestOptions = {}): Promise<ListMeetingsResponse> {
    const params: Record<string, string | number | undefined> = {};
    if (query.limit !== undefined) params.limit = query.limit;
    if (query.cursor !== undefined) params.cursor = query.cursor;
    return this.transport.request<ListMeetingsResponse>(
      { method: "GET", path: `${orgPath(orgId)}/meetings`, query: params },
      opts,
    );
  }
}

function orgPath(orgId: string): string {
  return `/v1/organizations/${encodeURIComponent(orgId)}`;
}
