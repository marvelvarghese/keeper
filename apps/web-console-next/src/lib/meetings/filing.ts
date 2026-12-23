/**
 * Where meetings show (keeper-meetings KG-33, design §17). Pure TypeScript,
 * no DOM; tested in tests/web-console-next.
 *
 * A meeting is unfiled when its page has no parent and no teamspace. An
 * unfiled one is under Meetings in the sidebar and not in the page tree; a
 * filed one is in the tree where the member put it, and under Meetings too.
 * It is one page in both, and nothing here is stored: it follows from where
 * the page is.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import type { GetPageAccessResponse, GrantPrincipal, PublicPage, PublicTeamspace } from "@saas/contracts/pages";
import type { MoveIntent } from "../page-tree";
import { qk } from "../query-keys";
import { meetingAt, type MeetingPages } from "./all-meetings";
import type { LandedMeeting } from "./all-meetings-cache";

type Placed = Pick<PublicPage, "parentId" | "teamspaceId">;

/** At the top of the workspace's own section. */
export function isUnfiled(page: Placed): boolean {
  return page.parentId === null && (page.teamspaceId ?? null) === null;
}

/** A page the tree leaves out: the server does too, and this is for what is made or moved here meanwhile. */
export function isUnfiledMeeting(page: Placed & Pick<PublicPage, "meeting">): boolean {
  return page.meeting === true && isUnfiled(page);
}

/** Whether this device knows the page to hold a meeting: the tree says so, the page was opened, or a list has it. */
export function isMeetingPage(qc: QueryClient, orgId: string, page: Pick<PublicPage, "id" | "meeting">): boolean {
  if (page.meeting === true || qc.getQueryData(qk.meetingByPage(orgId, page.id))) return true;
  for (const [, data] of qc.getQueriesData<MeetingPages>({ queryKey: qk.allMeetings(orgId) })) {
    if (data?.pages.some((p) => p.meetings.some((m) => m.pageId === page.id))) return true;
  }
  return (qc.getQueryData<LandedMeeting[]>(qk.landedMeetings(orgId)) ?? []).some((l) => l.meeting.pageId === page.id);
}

/** How many of the member's meetings the sidebar shows. */
export const SIDEBAR_MEETINGS = 5;

/**
 * The sidebar's rows: the latest by when they happened, and the one being read
 * after them when it is not among them.
 */
export function sidebarMeetings(mine: readonly PublicMeeting[], reading: PublicPage | null, orgId: string): PublicPage[] {
  const latest = [...mine].sort((a, b) => meetingAt(b).getTime() - meetingAt(a).getTime()).slice(0, SIDEBAR_MEETINGS);
  const rows = latest.map((m) => meetingPage(m, orgId));
  return reading && !rows.some((p) => p.id === reading.id) ? [...rows, { ...reading, meeting: true }] : rows;
}

/** A meeting's page as the tree's rows take one. */
export function meetingPage(meeting: PublicMeeting, orgId: string): PublicPage {
  return {
    id: meeting.pageId,
    orgId,
    parentId: meeting.page?.parentId ?? null,
    teamspaceId: meeting.page?.teamspaceId ?? null,
    kind: "page",
    databaseId: null,
    title: meeting.title,
    icon: meeting.page?.icon ?? null,
    cover: null,
    position: "",
    createdBy: meeting.createdBy,
    updatedBy: meeting.createdBy,
    createdAt: meeting.createdAt,
    updatedAt: meeting.updatedAt,
    trashedAt: null,
    trashedRoot: null,
    hasChildren: meeting.page?.hasChildren ?? false,
    meeting: true,
  };
}

/** The section a move lands in, when it lands at the top; the page's own when it does not say. */
export function landsUnfiled(page: Placed, intent: Pick<MoveIntent, "parentId" | "teamspaceId">): boolean {
  if (intent.parentId !== null) return false;
  return (intent.teamspaceId !== undefined ? intent.teamspaceId : (page.teamspaceId ?? null)) === null;
}

/** The move that takes `page` back to where it is now; `siblings` are its level, in order. */
export function moveBack(page: Placed & Pick<PublicPage, "id">, siblings: readonly Pick<PublicPage, "id">[]): MoveIntent {
  const i = siblings.findIndex((s) => s.id === page.id);
  const before = i > 0 ? siblings[i - 1] : undefined;
  const after = i >= 0 ? siblings[i + 1] : undefined;
  return {
    id: page.id,
    parentId: page.parentId,
    ...(page.parentId === null ? { teamspaceId: page.teamspaceId ?? null } : {}),
    ...(before ? { afterId: before.id } : after ? { beforeId: after.id } : {}),
  };
}

// --- Who can read it ------------------------------------------------------------

/** What decides who can read a page that is put somewhere. */
export interface Audience {
  /** The nearest restricted page at or above the place, with its title. */
  restricted: { id: string; title: string } | null;
  teamspaceId: string | null;
  /** Who it, or a page above, is shared with: `usr_…`, `grp_…`, `sp_…`, an email, or `workspace`. */
  shared: readonly string[];
  /** On the web: it is published, or a page above it is. */
  published: boolean;
}

/** A place's audience: the page it is under (its access as the server says it), or the top of a section. */
export function audienceOf(teamspaceId: string | null, access: GetPageAccessResponse | null): Audience {
  return {
    restricted: access?.restricted ? { id: access.restricted.pageId, title: access.restricted.title } : null,
    teamspaceId,
    shared: (access?.entries ?? []).map((e) => principalKey(e.principal)),
    published: access?.published === true,
  };
}

function principalKey(p: GrantPrincipal): string {
  if ("workspace" in p) return "workspace";
  if ("userId" in p) return p.userId;
  if ("groupId" in p) return p.groupId;
  if ("serviceId" in p) return p.serviceId;
  return p.email;
}

const OTHERS = "Others that page is shared with can read it now.";

/** What a move says of who can read the page, and where Undo takes it. */
export interface MoveOutcome {
  /** Null: nobody new can read it. */
  sentence: string | null;
  /** The answers did not come, or cannot be told apart from the page's new place. */
  unknown: boolean;
  /** Where it was; null when that is not known, or not a place this person can put it back to. */
  from: { parentId: string | null; teamspaceId: string | null } | null;
}

/**
 * KG-33: what a move did, from answers asked for as it was sent.
 *
 *   row       the page as it was on screen
 *   pending   it was made or moved here and that is still being sent: the row
 *             is newer than anything the server says
 *   atTop     the row is a meeting's and says "at the top", which it also does
 *             for one under a page this person cannot open: alone it says nothing
 *   own       the page's access, with its place at that moment
 *   above     the access of the row's parent; `into`: of the new one
 *   canOpen   whether the parent `own` names can be opened, when it is not the row's
 */
export function moveOutcome(a: {
  row: Pick<PublicPage, "id" | "kind" | "parentId" | "teamspaceId">;
  pending: boolean;
  atTop: boolean;
  to: { parentId: string | null; teamspaceId: string | null };
  own: GetPageAccessResponse | undefined;
  above: GetPageAccessResponse | null | undefined;
  into: GetPageAccessResponse | null | undefined;
  canOpen: boolean;
  teamspaces: readonly Pick<PublicTeamspace, "id" | "name" | "access">[];
  workspace: string;
}): MoveOutcome {
  const { row, to, own } = a;
  const shown = { parentId: row.parentId, teamspaceId: row.teamspaceId ?? null };
  const same = (x: typeof shown, y: typeof shown) => x.parentId === y.parentId && (x.parentId !== null || x.teamspaceId === y.teamspaceId);
  // Answered before the move was taken in, or after?
  const was = own?.place && !same(own.place, to) ? own.place : null;
  // Someone else moved it since the row was drawn: the server's word counts.
  const elsewhere = !a.pending && was !== null && !same(was, shown) ? was : null;
  const believed = a.pending || !a.atTop || (was !== null && !elsewhere);
  const from = elsewhere ? (elsewhere.parentId === null || a.canOpen ? elsewhere : null) : believed ? shown : null;
  const unknown: MoveOutcome = { sentence: null, unknown: true, from };
  if (!own || a.into === undefined || (a.into && a.into.published === undefined)) return unknown;
  // Restricted itself, it takes that along: nobody new reads it.
  if (own.restricted?.inherited === false) return { sentence: null, unknown: false, from };

  let before: Audience;
  if (elsewhere) before = audienceOf(elsewhere.teamspaceId, own);
  else if (!believed) return unknown;
  else if (a.above !== undefined) {
    // The place it left says it best: the move does not change that answer.
    // What the page is shared with itself goes with it, and is not new.
    const kept = own.entries.filter((e) => e.from === row.id).map((e) => principalKey(e.principal));
    const place = audienceOf(shown.teamspaceId, a.above);
    before = { ...place, shared: [...place.shared, ...kept], published: place.published || (was !== null && own.published === true) };
  } else if (was && same(was, shown)) before = audienceOf(was.teamspaceId, own);
  else return unknown;
  const after = audienceOf(to.teamspaceId, a.into);
  // A published tree holds pages, no databases.
  return { sentence: nowReadableBy(before, row.kind === "database" ? { ...after, published: false } : after, a.teamspaces, a.workspace), unknown: false, from };
}

/**
 * The sentence a move needs when it lets people read the page who could not
 * before; null when it lets in nobody. The server decides who can read it:
 * this only says what follows from the two places.
 */
export function nowReadableBy(from: Audience, to: Audience, teamspaces: readonly Pick<PublicTeamspace, "id" | "name" | "access">[], workspace: string): string | null {
  const nameOf = (id: string) => teamspaces.find((t) => t.id === id)?.name ?? "that teamspace";
  if (to.published && !from.published) return "Anyone on the web can read it now.";
  /** Open to the whole workspace, or the one group of people it is open to. */
  const reach = (a: Audience): "everyone" | string => {
    if (a.shared.includes("workspace")) return "everyone";
    if (a.restricted) return `page:${a.restricted.id}`;
    if (a.teamspaceId === null || teamspaces.find((t) => t.id === a.teamspaceId)?.access === "open") return "everyone";
    return a.teamspaceId;
  };
  const [before, after] = [reach(from), reach(to)];
  if (after !== before && before !== "everyone") {
    if (after === "everyone") return `Everyone in ${workspace} can read it now.`;
    // No title: a page above that this person cannot open, which is not said.
    if (to.restricted) return to.restricted.title.trim() ? `Everyone “${to.restricted.title.trim()}” is shared with can read it now.` : OTHERS;
    return `Everyone in ${nameOf(to.teamspaceId!)} can read it now.`;
  }
  const added = to.shared.filter((who) => who !== "workspace" && !from.shared.includes(who));
  // Where everyone in the workspace reads it already, only someone from outside is new.
  const isNew = before === "everyone" ? added.some((who) => who.includes("@")) : added.length > 0;
  return isNew ? OTHERS : null;
}
