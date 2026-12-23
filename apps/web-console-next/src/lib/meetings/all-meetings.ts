/**
 * All meetings (keeper-meetings KG-32, design §17): the list under the week.
 * Pure TypeScript, no DOM; tested in tests/web-console-next.
 *
 *   withDevice     the server's list with what still waits on this device laid
 *                  over it: a meeting made offline is in it at once
 *   groupByMonth   the rows under their months, newest first
 *   listNotice     what the list says instead of rows, or beside them; a
 *                  failure or no network is never "no meetings"
 */

import type { ListMeetingsResponse, PublicMeeting } from "@saas/contracts/meetings";
import type { OutboxEntry } from "../outbox";
import { overlayMeeting } from "./offline-meeting";

/** Whose meetings: made or recorded by the member, or every one they can open. */
export type MeetingsShow = "mine" | "everyone";

export function parseMeetingsShow(raw: string | null): MeetingsShow {
  return raw === "everyone" ? "everyone" : "mine";
}

/** When it happened: when recording started, or when it was made. The week's rule. */
export function meetingAt(meeting: Pick<PublicMeeting, "startedAt" | "createdAt">): Date {
  return new Date(meeting.startedAt ?? meeting.createdAt);
}

export function meetingTitle(meeting: Pick<PublicMeeting, "title">): string {
  return meeting.title.trim() || "Untitled meeting";
}

/** What a row says about its notes when they are missing; null once they are written. */
export function rowState(meeting: Pick<PublicMeeting, "state" | "notesAt">): string | null {
  if (meeting.state === "recording") return "Recording now";
  if (meeting.notesAt) return null;
  switch (meeting.state) {
    case "transcribing":
      return "Transcribing";
    case "ready":
      return "Needs notes";
    case "failed":
      return "Recording failed";
    default:
      return "Not recorded";
  }
}

/** The server's meetings with the ops still waiting on this device laid over them. */
export function withDevice(meetings: readonly PublicMeeting[], waiting: readonly OutboxEntry[], userId: string | null): PublicMeeting[] {
  // A page is in two pages of the list when one was made between the two reads.
  const byId = new Map(meetings.map((m) => [m.id, m]));
  if (waiting.length === 0) return [...byId.values()];

  for (const { op } of waiting) {
    if (op.kind !== "meeting.create" || byId.has(op.id)) continue;
    const local = overlayMeeting(null, waiting, op.pageId, userId);
    if (local) byId.set(local.id, local);
  }
  const { trashed, titles } = waitingPages(waiting);
  for (const { op } of waiting) {
    if (op.kind !== "page.move") continue;
    for (const [id, m] of byId) if (m.pageId === op.id) byId.set(id, movedMeeting(m, op));
  }
  return [...byId.values()]
    .filter((m) => !trashed.has(m.pageId) && !(m.filedUnder && trashed.has(m.filedUnder.pageId)))
    .map((m) => {
      const meeting = overlayMeeting(m, waiting, m.pageId, userId) ?? m;
      const title = titles.get(m.pageId);
      return title === undefined ? meeting : { ...meeting, title };
    });
}

/** KG-33: a meeting whose page was moved. The new page's title is the next answer's to say. */
export function movedMeeting(meeting: PublicMeeting, to: { parentId: string | null; teamspaceId?: string | null }): PublicMeeting {
  const { page, filedUnder } = meeting;
  return {
    ...meeting,
    ...(filedUnder !== undefined ? { filedUnder: filedUnder && filedUnder.pageId === to.parentId ? filedUnder : null } : {}),
    page: {
      icon: null,
      hasChildren: false,
      ...page,
      parentId: to.parentId,
      teamspaceId: to.teamspaceId !== undefined ? to.teamspaceId : to.parentId ? null : (page?.teamspaceId ?? null),
    },
  };
}

/** The pages waiting to go to the trash, and the titles waiting to be saved. */
export function waitingPages(waiting: readonly OutboxEntry[]): { trashed: ReadonlySet<string>; titles: ReadonlyMap<string, string> } {
  const trashed = new Set<string>();
  const titles = new Map<string, string>();
  for (const { op } of waiting) {
    if (op.kind === "page.trash") trashed.add(op.id);
    else if (op.kind === "page.restore") trashed.delete(op.id);
    else if (op.kind === "page.update" && op.title !== undefined) titles.set(op.id, op.title);
  }
  return { trashed, titles };
}

/** The list as its query keeps it: pages of answers. */
export interface MeetingPages {
  pages: ListMeetingsResponse[];
  pageParams: unknown[];
}

/** A meeting the server just made, put in the list, so it is there until the list is asked for again. */
export function insertMeeting(data: MeetingPages, meeting: PublicMeeting): MeetingPages {
  const [first, ...rest] = data.pages;
  if (!first || data.pages.some((p) => p.meetings.some((m) => m.id === meeting.id))) return data;
  return { ...data, pages: [{ ...first, meetings: [meeting, ...first.meetings] }, ...rest] };
}

/** Every meeting of the list changed by `fn`; null takes one out. */
export function mapMeetings(data: MeetingPages, fn: (meeting: PublicMeeting) => PublicMeeting | null): MeetingPages {
  return { ...data, pages: data.pages.map((p) => ({ ...p, meetings: p.meetings.map(fn).filter((m): m is PublicMeeting => m !== null) })) };
}

export interface MeetingMonth {
  /** `2026-12` */
  key: string;
  /** `December 2026` */
  label: string;
  meetings: PublicMeeting[];
}

/**
 * Newest first, by month. The server pages by when a meeting was made, and one
 * can be recorded much later, so the order is by when it happened, over what is
 * loaded.
 */
export function groupByMonth(meetings: readonly PublicMeeting[]): MeetingMonth[] {
  const months: MeetingMonth[] = [];
  const sorted = [...meetings].sort((a, b) => meetingAt(b).getTime() - meetingAt(a).getTime() || (a.id < b.id ? 1 : -1));
  for (const meeting of sorted) {
    const at = meetingAt(meeting);
    const key = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
    let month = months[months.length - 1];
    if (month?.key !== key) {
      month = { key, label: at.toLocaleDateString("en-GB", { month: "long", year: "numeric" }), meetings: [] };
      months.push(month);
    }
    month.meetings.push(meeting);
  }
  return months;
}

/** `Wed 16, 10:30`: under its month's heading. */
export function dayAndTime(at: Date): string {
  const day = at.toLocaleDateString("en-GB", { weekday: "short" });
  return `${day} ${at.getDate()}, ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** The meetings whose title has every word typed: what search falls back to on this device. */
export function matchTitles(meetings: readonly PublicMeeting[], query: string): PublicMeeting[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return meetings.filter((m) => words.every((w) => meetingTitle(m).toLowerCase().includes(w)));
}

export type ListNotice =
  | "loading"
  /** Asked, and there are none. */
  | "empty"
  /** No network, and nothing kept on this device. */
  | "offline-empty"
  /** No network, and the list is not on this device: any rows are meetings made here and not sent yet. */
  | "offline-new"
  /** No network: the rows are the ones kept. */
  | "offline"
  /** Asked, and it failed, with nothing to show. */
  | "failed"
  /** It failed, but there are rows from before. */
  | "stale"
  | null;

/** `more`: older ones follow, so no rows is not yet "none". */
export function listNotice(s: { online: boolean; loaded: boolean; failed: boolean; rows: number; more: boolean }): ListNotice {
  if (!s.online) return s.loaded ? "offline" : s.rows > 0 ? "offline-new" : "offline-empty";
  if (s.failed) return s.loaded ? "stale" : "failed";
  if (!s.loaded) return "loading";
  return s.rows === 0 && !s.more ? "empty" : null;
}
