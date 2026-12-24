// The two triggers. Zapier asks every few minutes and starts a Zap once for
// each `id` it has not seen, so a trigger answers with what is new enough and
// nothing older, newest first: an old thing that came into a list because a
// newer one was deleted would start a Zap. The `id` says what is the same thing.

import { call, inWorkspace, pageLink, type Keeper, type Workspace } from "./client.js";
import { getDatabase, readable } from "./fields.js";

const PAGE_SIZE = 100;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** `examples`: for whoever sets a Zap up, the latest there are, whatever their age. Never for a poll that starts Zaps. */
export interface PollOptions {
  examples?: boolean;
  now?: Date;
}

/** How far back a poll reads: long enough for a Zap that was held up. */
const ROWS_BACK_MS = 3 * DAY;
const ROWS_PAGES_MAX = 10;
/** A row made in the app starts empty: it is told of once somebody has had time to write its name. */
export const ROW_SETTLES_MS = MINUTE;
/** Notes may be written long after the meeting. */
const MEETINGS_BACK_MS = 30 * DAY;
const MEETINGS_PAGES_MAX = 5;

/** Reads pages until one ends the list, `enough` says so, or `max` were read. Something that moved between two pages comes once. */
async function pages<T extends { id: string }>(max: number, read: (cursor: string | null) => Promise<{ items: T[]; next: string | null }>, enough: (last: T) => boolean): Promise<T[]> {
  const found = new Map<string, T>();
  let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const { items, next }: { items: T[]; next: string | null } = await read(cursor);
    for (const item of items) if (!found.has(item.id)) found.set(item.id, item);
    const last = items.at(-1);
    if (!next || (last && enough(last))) break;
    cursor = next;
  }
  return [...found.values()];
}

// ── New row in a database ────────────────────────────────────

interface Row {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  values: Record<string, unknown>;
}

export interface NewRow {
  /** The row's page id. A row taken out of the trash keeps it, so it is not new again. */
  id: string;
  title: string;
  link: string;
  created_at: string;
  /** The columns, by property id: `outputFields` names them. */
  [property: string]: unknown;
}

export async function newRows(keeper: Keeper, workspace: Workspace, databaseId: string, { examples = false, now = new Date() }: PollOptions = {}): Promise<NewRow[]> {
  const database = await getDatabase(keeper, workspace, databaseId);
  const rows = await pages<Row>(
    examples ? 1 : ROWS_PAGES_MAX,
    async (cursor) => {
      const got = await call<{ rows: Row[]; nextCursor: string | null }>(keeper, "POST", inWorkspace(workspace, `/databases/${encodeURIComponent(databaseId)}/query`), {
        body: { sorts: [{ property: "created_time", direction: "desc" }], limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) },
      });
      return { items: got.rows, next: got.nextCursor };
    },
    (last) => now.getTime() - Date.parse(last.createdAt) > ROWS_BACK_MS,
  );
  return rows
    .filter((row) => {
      const age = now.getTime() - Date.parse(row.createdAt);
      return examples || (age >= ROW_SETTLES_MS && age <= ROWS_BACK_MS);
    })
    .map((row) => ({ ...readable(database, row.values), id: row.id, title: row.title, link: pageLink(keeper, workspace, row.id), created_at: row.createdAt }));
}

// ── Meeting notes ready ──────────────────────────────────────

interface Meeting {
  id: string;
  pageId: string;
  title: string;
  startedAt: string | null;
  createdAt: string;
  notesAt?: string | null;
  page?: { teamspaceId: string | null };
}

export interface NotesReady {
  /** The meeting's id: notes written again are the same meeting's, and start no Zap twice. */
  id: string;
  title: string;
  link: string;
  /** When the meeting began, or was made. */
  date: string;
  notes_at: string;
  page_id: string;
}

/**
 * Meetings of the last 30 days that have notes and whose page the key may open,
 * those of one teamspace when it is given. The notes themselves: `meetingNotes`.
 */
export async function notesReady(keeper: Keeper, workspace: Workspace, teamspaceId: string | null = null, { examples = false, now = new Date() }: PollOptions = {}): Promise<NotesReady[]> {
  const meetings = await pages<Meeting>(
    MEETINGS_PAGES_MAX,
    async (cursor) => {
      const got = await call<{ meetings: Meeting[]; nextCursor: string | null }>(
        keeper,
        "GET",
        inWorkspace(workspace, `/meetings?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
      );
      return { items: got.meetings, next: got.nextCursor };
    },
    (last) => !examples && now.getTime() - Date.parse(last.createdAt) > MEETINGS_BACK_MS,
  );
  return meetings
    .filter((m) => examples || now.getTime() - Date.parse(m.createdAt) <= MEETINGS_BACK_MS)
    .filter((m) => teamspaceId === null || m.page?.teamspaceId === teamspaceId)
    .flatMap((m) => (m.notesAt ? [{ id: m.id, title: m.title, link: pageLink(keeper, workspace, m.pageId), date: m.startedAt ?? m.createdAt, notes_at: m.notesAt, page_id: m.pageId }] : []))
    .sort((a, b) => Date.parse(b.notes_at) - Date.parse(a.notes_at));
}

/**
 * The page's text as Markdown, asked for one meeting when its Zap runs, not
 * for each at every poll. It is what the page says; the transcript is no part of it.
 */
export async function meetingNotes(keeper: Keeper, workspace: Workspace, pageId: string): Promise<string> {
  return (await call<{ markdown: string }>(keeper, "GET", inWorkspace(workspace, `/pages/${encodeURIComponent(pageId)}/content?format=markdown`))).markdown;
}
