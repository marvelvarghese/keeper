"use client";

import * as React from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryKey } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { AuthUser } from "@saas/contracts/auth";
import type { CalendarEvent } from "@saas/contracts/calendar";
import type { GetTranscriptResponse, PublicMeeting, PublicMeetingTemplate, TranscriptSegment } from "@saas/contracts/meetings";
import { markUnsent, unsentRegistry } from "@/components/app/use-device-sync";
import { noteCall } from "@/lib/meetings/notice";
import { attendeesLine, meetingCalendarEvent, meetingTitleFor, requestRecordOnOpen } from "@/lib/calendar";
import { useToast } from "@/components/ui/toast";
import { defaultMeetingTitle, localMeeting, overlayMeeting } from "@/lib/meetings/offline-meeting";
import { orderTemplates } from "@/lib/meetings/templates";
import { newClientMeetingId, newClientPageId, type OutboxOp } from "@/lib/outbox";
import { outboxFor, seedLocalPage, subscribeOutbox } from "@/lib/outbox-runtime";
import { applyOptimistic, localPageRecord, undoRefused } from "@/lib/page-cache";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/**
 * Meetings on the client (KG-5): the meeting a page holds, the transcript,
 * and New meeting. A meeting page is an ordinary page; the app knows it for a
 * meeting by asking `GET …/meetings?pageId=`.
 */

interface ErrorLike {
  code?: string;
  message?: string;
}

/**
 * The meeting the page holds, or null for an ordinary page. KG-10: with the
 * ops still waiting on this device laid over it — a meeting made here is
 * shown from its op until the server has it (and the server is not asked).
 */
export function useMeetingByPage(orgId: string, pageId: string) {
  const { client } = useSession();
  const qc = useQueryClient();
  return useQuery<PublicMeeting | null, ErrorLike>({
    queryKey: qk.meetingByPage(orgId, pageId),
    queryFn: async () => {
      const outbox = outboxFor(orgId);
      if (outbox) await outbox.whenLoaded();
      const userId = qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;
      const local = outbox ? overlayMeeting(null, outbox.waiting, pageId, userId) : null;
      if (local && outbox?.isPendingCreate(local.id)) return local;
      const server = await client.meetings.getByPage(orgId, pageId);
      return overlayMeeting(server, outboxFor(orgId)?.waiting ?? [], pageId, userId);
    },
    // KV-8: until its speakers are told apart; it does not take long.
    refetchInterval: (q) => (q.state.data?.separatingSpeakers ? 4_000 : false),
  });
}

/**
 * KG-10: whether the meeting still has ops waiting on this device, and
 * whether its create is one of them (the server does not know it yet).
 */
export function useMeetingWaiting(orgId: string, meetingId: string): { pending: boolean; created: boolean } {
  const read = React.useCallback(() => {
    const outbox = outboxFor(orgId);
    const pending = outbox?.hasPendingMeetingOps(meetingId) ?? false;
    const created = !(outbox?.isPendingCreate(meetingId) ?? false);
    return `${pending ? 1 : 0}${created ? 1 : 0}`;
  }, [orgId, meetingId]);
  const subscribe = React.useCallback((fn: () => void) => subscribeOutbox(orgId, fn), [orgId]);
  const key = React.useSyncExternalStore(subscribe, read, () => "01");
  return { pending: key[0] === "1", created: key[1] === "1" };
}

/** Put a meeting the server just answered with into the cache. */
export function useSetMeeting(orgId: string) {
  const qc = useQueryClient();
  return React.useCallback(
    (meeting: PublicMeeting) => qc.setQueryData(qk.meetingByPage(orgId, meeting.pageId), meeting),
    [qc, orgId],
  );
}

/** The workspace's meeting templates (KG-8): the built-ins first, then its own. */
export function useMeetingTemplates(orgId: string) {
  const { client } = useSession();
  return useQuery<PublicMeetingTemplate[], ErrorLike>({
    queryKey: qk.meetingTemplates(orgId),
    queryFn: async () => orderTemplates((await client.meetings.templates.list(orgId)).templates),
    staleTime: 60_000,
  });
}

const TRANSCRIPT_PAGE = 500;

/**
 * The transcript, in order, paged by 500. `pollMs` asks again on that
 * interval (KG-7: while a meeting records elsewhere and no live socket is up).
 */
export function useTranscript(orgId: string, meetingId: string, enabled: boolean, pollMs: number | false = false) {
  const { client } = useSession();
  const q = useInfiniteQuery<
    GetTranscriptResponse,
    ErrorLike,
    InfiniteData<GetTranscriptResponse, string | undefined>,
    QueryKey,
    string | undefined
  >({
    queryKey: qk.transcript(orgId, meetingId),
    queryFn: ({ pageParam }) => {
      const query: { limit: number; cursor?: string } = { limit: TRANSCRIPT_PAGE };
      if (pageParam) query.cursor = pageParam;
      return client.meetings.getTranscript(orgId, meetingId, query);
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    refetchInterval: pollMs,
  });
  const segments = React.useMemo(() => (q.data?.pages ?? []).flatMap((p) => p.segments), [q.data]);
  // KV-4: the names are the whole transcript's, so the page read last has them.
  const speakers = React.useMemo(() => q.data?.pages.at(-1)?.speakers ?? [], [q.data]);
  /** The rest of the transcript, for what needs all of it (search, copy). */
  const loadAll = async (): Promise<TranscriptSegment[]> => {
    let result: Pick<typeof q, "hasNextPage" | "data" | "isError"> = q;
    while (result.hasNextPage) {
      result = await q.fetchNextPage();
      if (result.isError) throw new Error("The transcript could not be read");
    }
    return (result.data?.pages ?? []).flatMap((p) => p.segments);
  };
  return {
    segments,
    speakers,
    loadAll,
    loading: q.isLoading,
    error: q.error,
    hasMore: q.hasNextPage,
    loadingMore: q.isFetchingNextPage,
    loadMore: () => void q.fetchNextPage(),
    reload: () => void q.refetch(),
  };
}

/**
 * New meeting: the page and the meeting are made here (KG-10, design §10) and
 * go through the workspace's outbox — a `page.create` with a client page id
 * and the deterministic seed (KN-1, KN-3), then a `meeting.create` with a
 * client `mtg_` id attached to it — online or not, so a meeting made offline
 * is made the same way as one made online. The page opens at once.
 *
 * KG-15: `from.event` makes it the meeting of a calendar event: titled from
 * the event, with an Attendees line, remembering the event; `from.record`
 * starts recording as the page opens (through Record, so the consent notice
 * still shows the first time).
 */
export interface CreateMeetingFrom {
  /** KG-15: the calendar event the meeting is for. */
  event?: CalendarEvent;
  /** KG-20: a title when there is no event ("Zoom call"). */
  title?: string;
  record?: boolean;
  /** KW-1: the desktop app noticed a call: there are others to tell. */
  call?: boolean;
}

export function useCreateMeeting(orgId: string, workspaceSlug: string) {
  const qc = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const busy = React.useRef(false);

  return React.useCallback(async (from?: CreateMeetingFrom): Promise<PublicMeeting | null> => {
    if (busy.current) return null;
    busy.current = true;
    const outbox = outboxFor(orgId);
    const pageId = newClientPageId();
    const meetingId = newClientMeetingId();
    const now = new Date();
    const title = from?.event
      ? meetingTitleFor(from.event)
      : from?.title?.trim()
        ? `${from.title.trim().slice(0, 200)} ${now.toISOString().slice(0, 10)}`
        : defaultMeetingTitle(now);
    const calendarEvent = from?.event ? meetingCalendarEvent(from.event) : undefined;
    const firstLines = from?.event ? [attendeesLine(from.event)].filter((l): l is string => l !== null) : [];
    const userId = qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;
    const pageOp: OutboxOp = { kind: "page.create", id: pageId, parentId: null, title, meeting: true };
    try {
      if (!outbox) throw new Error("no outbox");
      const page = localPageRecord({ id: pageId, orgId, parentId: null, title, userId, now: now.toISOString(), meeting: true });
      applyOptimistic(qc, orgId, pageOp, { page });
      const meeting = localMeeting({
        id: meetingId,
        pageId,
        title,
        userId,
        createdAt: now.toISOString(),
        calendarEvent: calendarEvent ?? null,
      });
      qc.setQueryData(qk.meetingByPage(orgId, pageId), meeting);
      // The device copy is seeded before the page opens, so it opens offline.
      const [, seeded] = await Promise.all([
        outbox.enqueue(pageOp, { label: title }),
        userId ? seedLocalPage(userId, orgId, pageId, firstLines).catch(() => false) : Promise.resolve(false),
      ]);
      // The Attendees line is the member's to send, like any typing.
      if (seeded && userId && firstLines.length > 0) markUnsent(unsentRegistry(userId, orgId), pageId, true);
      await outbox.enqueue(
        calendarEvent ? { kind: "meeting.create", id: meetingId, pageId, calendarEvent } : { kind: "meeting.create", id: meetingId, pageId },
        { label: title },
      );
      if (from?.event) qc.setQueryData(qk.meetingByCalendarEvent(orgId, from.event.key), meeting);
      if (from?.call) noteCall(pageId);
      if (from?.record) requestRecordOnOpen(pageId);
      void qc.invalidateQueries({ queryKey: qk.meetings(orgId), refetchType: "none" });
      router.push(pagePath(workspaceSlug, pageId));
      return meeting;
    } catch {
      // The device would not keep it: take the page back.
      undoRefused(qc, orgId, [
        { seq: 0, op: pageOp, idempotencyKey: "", createdAt: 0, attempts: 0, lastError: null, context: {} },
      ]);
      qc.setQueryData(qk.meetingByPage(orgId, pageId), null);
      toast("Couldn't create a meeting");
      return null;
    } finally {
      busy.current = false;
    }
  }, [orgId, qc, router, toast, workspaceSlug]);
}
