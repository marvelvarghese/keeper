/**
 * The cached lists of All meetings (KG-32) as ops land: an op leaves the
 * outbox when the server has it, and until the list is asked for again the
 * cached one must hold what the op did.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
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
  await qc.invalidateQueries({ queryKey });
}

/** An op the server has: put it in the lists, then ask for them again. */
export function settleMeetingLists(qc: QueryClient, orgId: string, op: OutboxOp, result: unknown): void {
  const patch = (fn: (data: MeetingPages) => MeetingPages) =>
    qc.setQueriesData<MeetingPages>({ queryKey: qk.allMeetings(orgId) }, (data) => (data ? fn(data) : data));
  const meeting = (result as { meeting?: PublicMeeting } | null)?.meeting;
  switch (op.kind) {
    case "meeting.create":
      if (meeting) patch((data) => insertMeeting(data, meeting));
      break;
    case "page.trash":
      patch((data) => mapMeetings(data, (m) => (m.pageId === op.id || m.filedUnder?.pageId === op.id ? null : m)));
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

/** Leaving the list: only its first pages stay, with where to go on from. */
export function trimMeetingList(qc: QueryClient, key: readonly unknown[]): void {
  const data = qc.getQueryData<MeetingPages>(key);
  if (!data || data.pages.length <= KEPT_PAGES) return;
  // As old as it was: this is no answer.
  qc.setQueryData<MeetingPages>(
    key,
    { pages: data.pages.slice(0, KEPT_PAGES), pageParams: data.pageParams.slice(0, KEPT_PAGES) },
    { updatedAt: qc.getQueryState(key)?.dataUpdatedAt ?? 0 },
  );
}
