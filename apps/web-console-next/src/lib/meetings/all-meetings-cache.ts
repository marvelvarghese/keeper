/**
 * The cached lists of All meetings (KG-32) as ops land: an op leaves the
 * outbox when the server has it, and until the list is asked for again the
 * cached one must hold what the op did.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import type { SearchPagesResponse } from "@saas/contracts/pages";
import { isFinalAnswer } from "../offline-cache";
import type { OutboxOp } from "../outbox";
import { qk } from "../query-keys";
import { insertMeeting, mapMeetings, type MeetingPages } from "./all-meetings";

/** How much of a long list is kept when it is left: it is asked for again page by page on the next visit. */
export const KEPT_PAGES = 4;

/** Ask for the lists again, those on screen now. */
export async function refreshMeetingLists(qc: QueryClient, orgId: string): Promise<void> {
  const queryKey = qk.allMeetings(orgId);
  // A first answer still on its way was asked for before this: invalidating
  // does not stop it, and it would arrive without what just landed.
  await qc.cancelQueries({ queryKey, predicate: (q) => q.state.data === undefined });
  // A Load more on its way comes in first: asking again would drop it.
  const more = qc.getQueryCache().findAll({ queryKey, predicate: (q) => q.state.fetchStatus === "fetching" && isLoadMore(q.state.fetchMeta) });
  await Promise.all(more.map((q) => q.promise?.catch(() => undefined)));
  await qc.invalidateQueries({ queryKey });
}

function isLoadMore(meta: unknown): boolean {
  return Boolean((meta as { fetchMore?: { direction?: string } } | null)?.fetchMore?.direction);
}

/** A meeting that landed, and when: shown until a list has been asked for since. */
export interface LandedMeeting {
  meeting: PublicMeeting;
  at: number;
}

/** Those a list answered at `answeredAt` (0: not yet) cannot hold. */
export function landedSince(landed: readonly LandedMeeting[], answeredAt: number): PublicMeeting[] {
  return landed.filter((l) => l.at > answeredAt).map((l) => l.meeting);
}

/** An op the server has: put it in the lists, then ask for them again. */
export function settleMeetingLists(qc: QueryClient, orgId: string, op: OutboxOp, result: unknown): void {
  const patch = (fn: (data: MeetingPages) => MeetingPages) =>
    qc.setQueriesData<MeetingPages>({ queryKey: qk.allMeetings(orgId) }, (data) => (data ? fn(data) : data));
  const patchLanded = (fn: (landed: LandedMeeting[]) => LandedMeeting[]) =>
    qc.setQueryData<LandedMeeting[]>(qk.landedMeetings(orgId), (landed) => fn(landed ?? []));
  const patchFound = (fn: (results: SearchPagesResponse["results"]) => SearchPagesResponse["results"]) => {
    const queryKey = qk.meetingSearch(orgId);
    qc.setQueriesData<SearchPagesResponse>({ queryKey }, (data) => (data ? { ...data, results: fn(data.results) } : data));
    void qc.invalidateQueries({ queryKey });
  };
  const meeting = (result as { meeting?: PublicMeeting } | null)?.meeting;
  switch (op.kind) {
    case "meeting.create":
      if (meeting) {
        patch((data) => insertMeeting(data, meeting));
        patchLanded((landed) => [...landed, { meeting, at: Date.now() }]);
      }
      break;
    case "page.trash":
      patch((data) => mapMeetings(data, (m) => (m.pageId === op.id || m.filedUnder?.pageId === op.id ? null : m)));
      patchLanded((landed) => landed.filter((l) => l.meeting.pageId !== op.id));
      patchFound((results) => results.filter((r) => r.page.id !== op.id));
      break;
    case "page.update": {
      const title = op.title;
      if (title === undefined) return;
      patch((data) =>
        mapMeetings(data, (m) => {
          if (m.pageId === op.id) return { ...m, title };
          return m.filedUnder?.pageId === op.id ? { ...m, filedUnder: { ...m.filedUnder, title } } : m;
        }),
      );
      patchLanded((landed) => landed.map((l) => (l.meeting.pageId === op.id ? { ...l, meeting: { ...l.meeting, title } } : l)));
      patchFound((results) => results.map((r) => (r.page.id === op.id ? { ...r, page: { ...r.page, title } } : r)));
      break;
    }
    case "page.move":
    case "page.restore":
      break;
    case "meeting.stop":
    case "meeting.enhance":
    case "audio.upload":
    case "transcript.device":
      // The list's own answer says where it is filed; this one does not.
      if (meeting) patch((data) => mapMeetings(data, (m) => (m.id === meeting.id ? { ...m, ...meeting } : m)));
      // Chunks come every half minute: the next visit asks.
      if (op.kind === "audio.upload" || op.kind === "transcript.device") return;
      break;
    default:
      return;
  }
  void refreshMeetingLists(qc, orgId);
}

/**
 * Leaving the list: only its first pages stay, with where to go on from, once
 * whatever is on its way has come in. One the server refused goes altogether.
 */
export async function leaveMeetingList(qc: QueryClient, key: readonly unknown[]): Promise<void> {
  const query = qc.getQueryCache().find<MeetingPages>({ queryKey: key, exact: true });
  if (!query) return;
  if (query.state.fetchStatus === "fetching") await query.promise?.catch(() => undefined);
  // Back on it meanwhile: nothing is taken from under the reader.
  if (query.getObserversCount() > 0) return;
  const { data, status, error, dataUpdatedAt } = query.state;
  if (status === "error") {
    // Writing data to it would make it an answer again.
    if (isFinalAnswer(error)) qc.removeQueries({ queryKey: key, exact: true });
    return;
  }
  if (!data || data.pages.length <= KEPT_PAGES) return;
  // As old as it was: this is no answer.
  qc.setQueryData<MeetingPages>(key, { pages: data.pages.slice(0, KEPT_PAGES), pageParams: data.pageParams.slice(0, KEPT_PAGES) }, { updatedAt: dataUpdatedAt });
}
