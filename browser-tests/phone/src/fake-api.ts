import type { CalendarEvent } from "@saas/contracts/calendar";
import type { Page, Route } from "@playwright/test";
import type { GetChatResponse, PublicChat } from "@saas/contracts/chat";
import type { PublicDatabase, PublicRow } from "@saas/contracts/databases";
import type { PublicMeeting, PublicTodo, TranscriptSegment } from "@saas/contracts/meetings";
import type { PublicLibraryPage, PublicPage } from "@saas/contracts/pages";
import { docState, LONG_PAGE, SHORT_PAGE, type Block } from "./docs";

/** A made-up workspace, answered in the browser: no request leaves it. */
const EDGE = /^https:\/\/keeper-api-edge-stage\./;
const hex = (n: number) => n.toString(16).padStart(32, "0");
const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();

export const ORG = `org_${hex(1)}`;
export const SLUG = "field-notes";
const ADA = `usr_${hex(1)}`;

function page(n: number, title: string, icon: string | null, more: Partial<PublicPage> = {}): PublicPage {
  return {
    id: `pg_${hex(n)}`,
    orgId: ORG,
    parentId: null,
    kind: "page",
    databaseId: null,
    title,
    icon,
    cover: null,
    position: `a${n}`,
    createdBy: ADA,
    updatedBy: ADA,
    createdAt: at(24 * n),
    updatedAt: at(n * n * 4),
    trashedAt: null,
    trashedRoot: null,
    hasChildren: false,
    teamspaceId: null,
    ...more,
  };
}

export const LONG = page(1, "Onboarding, third version", "🧭");
export const SHORT = page(2, "Pricing notes", null);
export const CALL = page(3, "Customer call with Tomás", null);
export const ROADMAP = page(4, "Roadmap for spring", "🌱");
/** Its words have a link to the pricing notes. */
export const GUIDE = page(5, "Interview guide", null);
const GUIDE_PAGE: Block[] = [
  { text: "Before the first question, read the ", link: { text: "pricing notes", href: `http://127.0.0.1:3001/w/${SLUG}/p/${SHORT.id}` } },
  { text: "Then ask what they did last time." },
];
const OTHERS = [
  ROADMAP,
  GUIDE,
  page(6, "What we learned from the first hundred people who tried it", null),
  page(7, "Office move", "📦"),
];
/** A database with three rows, not in the lists the phone's tests count. */
export const BOOKS = page(20, "Reading list", "📚", { kind: "database" });
export const BOOK_ROWS = ["The left hand of darkness", "Piranesi", "A month in the country"].map((title, i) =>
  page(21 + i, title, null, { kind: "row", databaseId: BOOKS.id, parentId: BOOKS.id }),
);
const AUTHOR = `prop_${hex(1)}`;
const BOOKS_DATABASE: PublicDatabase = {
  id: BOOKS.id,
  title: BOOKS.title,
  icon: BOOKS.icon,
  inline: false,
  properties: [{ id: AUTHOR, databaseId: BOOKS.id, name: "Author", type: "text", config: {}, position: "a0" }],
  views: [{ id: `view_${hex(1)}`, databaseId: BOOKS.id, name: "All", type: "table", config: {}, position: "a0" }],
};
const AUTHORS = ["Ursula K. Le Guin", "Susanna Clarke", "J. L. Carr"];
export const PAGES = [LONG, SHORT, CALL, ...OTHERS];

const MEETING: PublicMeeting = {
  id: `mtg_${hex(1)}`,
  pageId: CALL.id,
  title: CALL.title,
  state: "ready",
  templateId: null,
  startedAt: at(3),
  endedAt: at(2),
  language: null,
  createdBy: ADA,
  recordedBy: ADA,
  notesAt: null,
  calendarEvent: null,
  createdAt: at(3),
  updatedAt: at(2),
};

/** The call, as one of the calendar with two more people, for what shows who was there (KZ-21). */
const CALL_EVENT: PublicMeeting["calendarEvent"] = {
  provider: "google",
  eventId: "call",
  title: CALL.title,
  startsAt: at(3),
  endsAt: at(2),
  attendees: [
    { email: "tomas@example.com", name: "Tomás Reyes" },
    { email: "linh@example.com", name: "Linh Tran" },
  ],
};
const SAID: TranscriptSegment[] = [
  ["me", "Thanks for making the time. How did the first week go?"],
  ["them", "Better than we thought. Two people still print the plan."],
  ["me", "Then let us start with the plan on paper."],
].map(([speaker, text], i) => ({ seq: i * 1000, startMs: i * 23_000, endMs: i * 23_000 + 9_000, speaker: speaker!, text: text!, source: "batch" }));

/** A conversation from before, with an answer and its sources. */
const CHAT: PublicChat = { id: `chat_${hex(7)}`, title: "What the plans cost", scope: { kind: "all" }, createdAt: at(30), updatedAt: at(26) };
const CHAT_MESSAGES: GetChatResponse["messages"] = [
  { id: `msg_${hex(1)}`, seq: 1, role: "user", parts: [{ type: "text", text: "What do the plans cost?" }], status: "done", error: null, tokens: 0, createdAt: at(26) },
  {
    id: `msg_${hex(2)}`,
    seq: 2,
    role: "assistant",
    parts: [
      { type: "text", text: "There are three plans. The smallest one is free for two people [1], and the talk with Tomás moved the second to Friday [2]." },
      { type: "source", n: 1, kind: "page", pageId: SHORT.id, title: SHORT.title },
      { type: "source", n: 2, kind: "meeting", pageId: CALL.id, title: CALL.title, meetingId: MEETING.id },
    ],
    status: "done",
    error: null,
    tokens: 0,
    createdAt: at(26),
  },
];

const TODOS: PublicTodo[] = ["Send Tomás the export", "Read the interview notes"].map((text, i) => ({
  id: `todo_${hex(i + 1)}`,
  text,
  origin: "member",
  source: null,
  dueDay: null,
  doneAt: null,
  createdAt: at(5),
}));

/** What the app asked for and this file does not know: a 404, as a server without it answers. */
export const unknown = new Set<string>();

export interface Seen {
  method: string;
  path: string;
  body: unknown;
}

/** The browsers' clock (playwright.config.ts): India, 5:30 ahead. */
const AHEAD = 5.5 * 3_600_000;
/** A time of this week on that clock: `day` 0 is Monday. */
export const inWeek = (day: number, hour: number): Date => {
  const there = new Date(Date.now() + AHEAD);
  return new Date(Date.UTC(there.getUTCFullYear(), there.getUTCMonth(), there.getUTCDate() - ((there.getUTCDay() + 6) % 7) + day, hour) - AHEAD);
};
const WEEK_EVENTS = [
  { id: "ev1", title: "Design review", from: inWeek(1, 10), to: inWeek(1, 11) },
  { id: "ev2", title: CALL.title, from: inWeek(2, 13), to: inWeek(2, 14) },
].map(
  (e): CalendarEvent => ({
    provider: "google",
    id: e.id,
    key: `google:${e.id}`,
    title: e.title,
    startsAt: e.from.toISOString(),
    endsAt: e.to.toISOString(),
    allDay: false,
    attendees: [],
    conferenceUrl: null,
    location: null,
    declined: false,
  }),
);

/**
 * `calendar`: a connected one, with two events this week; the second has the
 * call's page. `call`: the call as it is given here, with who was there and
 * what was said. `chats`: one from before.
 */
export async function withFakeApi(browserPage: Page, { calendar = false, call, chats = false }: { calendar?: boolean; call?: Partial<PublicMeeting>; chats?: boolean } = {}): Promise<{ seen: Seen[] }> {
  const seen: Seen[] = [];
  const favorites = new Set([LONG.id]);
  const trashed = new Set<string>();
  const edited = new Map<string, Partial<PublicPage>>();
  const meeting: PublicMeeting = call ? { ...MEETING, calendarEvent: CALL_EVENT, ...call } : MEETING;
  const live = () => PAGES.filter((p) => !trashed.has(p.id));

  const answer = (method: string, url: URL, body: unknown): unknown => {
    const path = url.pathname.replace(/^\/v1/, "");
    const q = url.searchParams;
    if (path === "/organizations") return { organizations: [{ id: ORG, name: "Field Notes", slug: SLUG, createdAt: at(900), role: "owner" }] };
    if (path === "/auth/profile") return { user: { id: ADA, email: "ada@example.com", displayName: "Ada", lastOrgSlug: SLUG } };
    if (path === "/shared-with-me") return { workspaces: [] };
    if (path === "/auth/joinable-workspaces") return { workspaces: [] };
    const inOrg = `/organizations/${ORG}`;
    if (!path.startsWith(inOrg)) return undefined;
    const rest = path.slice(inOrg.length);
    const one = /^\/pages\/(pg_[0-9a-f]{32})(\/[a-z-]+)?$/.exec(rest);
    if (rest === "/pages" && method === "GET") {
      if (q.get("all")) return { pages: live().map((p): PublicLibraryPage => ({ ...p, root: { id: p.id, title: p.title } })) };
      return { pages: q.get("parent") === "root" || !q.get("parent") ? live() : [] };
    }
    if (one) {
      const found = [...PAGES, BOOKS, ...BOOK_ROWS].find((p) => p.id === one[1]);
      if (!found) return undefined;
      const now = { ...found, ...edited.get(found.id), trashedAt: trashed.has(found.id) ? at(0) : null };
      if (!one[2]) {
        if (method === "DELETE") trashed.add(found.id);
        if (method === "PATCH") edited.set(found.id, { ...edited.get(found.id), ...(body as Partial<PublicPage>) });
        return method === "DELETE" ? { page: { ...now, trashedAt: at(0) } } : { page: { ...now, ...edited.get(found.id) }, breadcrumb: [] };
      }
      if (one[2] === "/restore") {
        trashed.delete(found.id);
        return { page: { ...now, trashedAt: null } };
      }
      if (one[2] === "/doc") {
        if (method === "GET") return { state: docState(found.id === LONG.id ? LONG_PAGE : found.id === GUIDE.id ? GUIDE_PAGE : SHORT_PAGE), seq: 3, schemaVersion: 9 };
        return { seq: 4, update: "AAA=" };
      }
      if (one[2] === "/backlinks") return { pages: [] };
      if (one[2] === "/comments") return { threads: [] };
      if (one[2] === "/access") return { level: "full", grants: [], restricted: false };
    }
    if (rest === `/databases/${BOOKS.id}`) return { database: BOOKS_DATABASE };
    if (rest === `/databases/${BOOKS.id}/query`) {
      const asked = JSON.stringify(body);
      const rows = BOOK_ROWS.map((p, i): PublicRow => ({ id: p.id, title: edited.get(p.id)?.title ?? p.title, icon: null, createdAt: at(9), createdBy: ADA, updatedAt: at(9), position: `a${i}`, values: { [AUTHOR]: AUTHORS[i]! } }));
      const named = asked.includes('"equals"') ? rows.filter((r) => asked.includes(JSON.stringify(r.title))) : rows;
      return { rows: named, nextCursor: null, total: named.length };
    }
    if (rest === "/favorites") return { favorites: live().filter((p) => favorites.has(p.id)).map((p, i) => ({ page: p, position: `a${i}`, createdAt: at(9) })) };
    if (rest.startsWith("/favorites/")) {
      const id = rest.split("/")[2]!;
      if (method === "PUT") favorites.add(id);
      else favorites.delete(id);
      return method === "PUT" ? { favorite: { page: PAGES.find((p) => p.id === id), position: "a9", createdAt: at(0) } } : { pageId: id, removed: true };
    }
    if (rest === "/search") return { results: /part 9/i.test(q.get("q") ?? "") ? [{ page: LONG, snippet: "\ue000Part 9\ue001: Later on", blockId: null }] : [], nextCursor: null };
    if (rest === "/recents") return { recents: live().slice(0, 5).map((p, i) => ({ page: p, visitedAt: at(i + 1) })) };
    if (rest === "/trash") return { pages: PAGES.filter((p) => trashed.has(p.id)) };
    if (rest === "/shared") return { pages: [] };
    if (rest === "/teamspaces") return { teamspaces: [] };
    if (rest === "/templates") return { templates: [] };
    if (rest === "/inbox") return { items: [], unreadCount: 2, nextCursor: null };
    if (rest === "/reminders") return { reminders: [] };
    if (rest === "/members") return { members: [] };
    if (rest === "/todos") return { todos: TODOS.map((t) => ({ ...t, dueDay: q.get("day") })) };
    if (rest === "/meeting-people") return { offered: false, waiting: 0 };
    if (rest === "/meeting-templates") return { templates: [] };
    if (rest === "/chat-prompts") return { prompts: [], canShare: true };
    if (rest === "/meeting-prefs")
      return {
        prefs: { autoRecord: "off", defaultTemplateId: null, dayBrief: true, language: null, autoEnhance: false, transcriptDays: null, noticeOffer: false, noticeText: null, hideNumbers: false },
        workspace: { transcriptDays: null, aiChat: true, aiNotes: true, chatDepth: null, canEdit: true },
        events: [],
      };
    if (rest === "/day")
      return {
        enabled: true,
        brief: { sentences: [[{ text: "Two meetings today, and the pricing notes changed last night." }]], source: "template", writtenAt: at(1) },
        changes: [],
        next: null,
        yesterday: [],
      };
    if (calendar && rest === "/integrations/calendar") return { accounts: [{ provider: "google", status: "active", accountEmail: "ada@example.com", connectedAt: at(99) }], available: ["google"] };
    if (calendar && rest === "/integrations/calendar/events") return { events: WEEK_EVENTS.filter((e) => e.startsAt >= (q.get("from") ?? "") && e.startsAt < (q.get("to") ?? "9")), problems: [] };
    if (calendar && rest === "/meetings" && method === "GET" && !q.get("pageId")) {
      const e = WEEK_EVENTS[1]!;
      return { meetings: [{ ...MEETING, startedAt: e.startsAt, endedAt: e.endsAt, calendarEvent: { provider: e.provider, eventId: e.id, title: e.title, startsAt: e.startsAt, endsAt: e.endsAt, attendees: [] } }], nextCursor: null };
    }
    if (rest === "/meetings" && method === "GET") {
      if (q.get("pageId")) return { meetings: q.get("pageId") === CALL.id ? [meeting] : [], nextCursor: null };
      return { meetings: [meeting], nextCursor: null };
    }
    if (rest === `/meetings/${MEETING.id}`) return { meeting };
    if (rest === `/meetings/${MEETING.id}/transcript`) return { segments: call && meeting.state === "ready" ? SAID : [], nextCursor: null };
    if (rest === "/chats" && method === "GET") return { chats: chats ? [CHAT] : [], nextCursor: null };
    if (chats && rest === `/chats/${CHAT.id}`) return { chat: CHAT, messages: CHAT_MESSAGES } satisfies GetChatResponse;
    if (rest === "/chats" && method === "POST")
      return { chat: { id: `chat_${hex(1)}`, title: "", scope: (body as { scope?: unknown })?.scope ?? { kind: "all" }, createdAt: at(0), updatedAt: at(0) } };
    return undefined;
  };

  const handle = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      // Not JSON: a file or bytes.
    }
    seen.push({ method: request.method(), path: url.pathname, body });
    const data = answer(request.method(), url, body);
    const meta = { requestId: "req_fake", cursor: null };
    if (data === undefined) {
      unknown.add(`${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 404, headers: cors, json: { error: { code: "not_found", message: "Not found", details: {} }, meta } });
    }
    return route.fulfill({ status: 200, headers: cors, json: { data, meta } });
  };

  await browserPage.context().route(/.*/, (route) => {
    const url = route.request().url();
    if (EDGE.test(url)) return handle(route);
    if (url.startsWith("http://127.0.0.1:3001/") || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
    return route.abort();
  });
  await browserPage.addInitScript(() => localStorage.setItem("keeper.next.token", "a-made-up-token"));
  return { seen };
}
