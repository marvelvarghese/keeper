// keeper-knowledge KE-9: what comes back before a meeting, from the notes of
// the earlier ones: what is the member's to do, what is the others', what was
// left open, and a page that is not finished. No model reads or writes any of
// it: each line is one of the page's own, and says which page.
//
// A line of a list cannot be ticked, so nothing says when it was done. Such
// lines are taken from the latest notes only; from older ones only a box still
// unticked, or a to-do still open.

import type { MarkdownBlock } from "@saas/blocks/markdown";
import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import { FILL_ATTENDEES_MAX, type BriefLine } from "@saas/contracts/knowledge";
import { isMine } from "../enhance/todos.js";

export const ITEMS_MAX = 3;
export const PAGES_MAX = 2;
const TEXT_MAX = 240;
const BLOCKS_MAX = 2_000;

// ── Which earlier meetings are about the same ────────────────

/** Words that say that it is a meeting, and not which. */
const PLAIN: ReadonlySet<string> = new Set(
  "a an and at for in of on the to with w x vs my our new untitled note notes meeting meet call catch catchup up chat sync synch standup stand weekly biweekly daily monthly quarterly review discussion discuss session intro introduction follow followup talk video phone zoom teams google quick re fwd one monday tuesday wednesday thursday friday saturday sunday jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december today tomorrow".split(" "),
);

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** The words of a title that say what or whom it is about. */
export const topicWords = (title: string): string[] => [...new Set(wordsOf(title))].filter((w) => w.length > 1 && !PLAIN.has(w) && !/^\d+$/.test(w));

export interface MeetingAbout {
  title: string;
  /** The others' addresses. */
  emails: ReadonlySet<string>;
  /** The others' first names, in lower case. */
  names: ReadonlySet<string>;
  seriesId: string | null;
}

/** An address's name as people say it: "grace" in grace.hopper@…; none for an address of no person. */
const nameInAddress = (email: string) => {
  const first = email.split("@")[0]!.split(/[._+-]/)[0]!.toLowerCase();
  return /^\p{L}{3,}$/u.test(first) ? first : null;
};

export function aboutOf(title: string, event: Pick<MeetingCalendarEvent, "attendees" | "ownAddress" | "seriesId"> | null, own: readonly (string | null | undefined)[]): MeetingAbout {
  const mine = new Set([...own, event?.ownAddress].flatMap((a) => (a ? [a.trim().toLowerCase()] : [])));
  const emails = new Set<string>();
  const names = new Set<string>();
  for (const a of event?.attendees ?? []) {
    const email = a.email?.trim().toLowerCase() ?? "";
    if (mine.has(email)) continue;
    if (email) emails.add(email);
    const first = a.name && !a.name.includes("@") ? wordsOf(a.name)[0] : email ? nameInAddress(email) : null;
    if (first && first.length > 1) names.add(first);
  }
  return { title, emails, names, seriesId: event?.seriesId ?? null };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** At least a quarter of all who were at one or the other were at both. */
const PEOPLE_SHARED = 0.25;

/** Whether an earlier meeting is one to be reminded of before this one. */
export function isRelated(next: MeetingAbout, earlier: MeetingAbout): boolean {
  if (next.seriesId && next.seriesId === earlier.seriesId) return true;
  if (next.emails.size > 0 && earlier.emails.size > 0) {
    // An event for everyone is not a meeting with someone.
    if (next.emails.size > FILL_ATTENDEES_MAX || earlier.emails.size > FILL_ATTENDEES_MAX) return false;
    const both = [...next.emails].filter((e) => earlier.emails.has(e)).length;
    return both / (next.emails.size + earlier.emails.size - both) >= PEOPLE_SHARED;
  }
  // One of them was made by hand, and has only its title.
  const a = topicWords(next.title);
  const b = topicWords(earlier.title);
  // "1:1" with one is not "1:1" with another: a title that says nothing counts only where neither says who.
  const says = a.length > 0 || (next.emails.size === 0 && earlier.emails.size === 0);
  if (says && next.title.trim() && same(next.title, earlier.title) && !/^(untitled|new)?\s*(meeting|note|page)?$/i.test(next.title.trim())) return true;
  const few = 4;
  if (next.names.size > 0 && next.names.size <= few && b.some((w) => next.names.has(w))) return true;
  if (earlier.names.size > 0 && earlier.names.size <= few && a.some((w) => earlier.names.has(w))) return true;
  if (a.length === 0 || b.length === 0) return false;
  return a.every((w) => b.includes(w)) || b.every((w) => a.includes(w));
}

// ── Reading a page ───────────────────────────────────────────

export interface Line {
  type: string;
  text: string;
  /** Nothing is written in it: no words, and no page, day or person named. */
  blank: boolean;
  /** Of a heading; 0 for any other line. */
  level: number;
  checked: boolean;
  /** Something is written under it. */
  answered: boolean;
  /** The heading it stands under, of the first two levels. */
  section: string;
}

interface Inline {
  text?: unknown;
  content?: unknown;
}

/** The words of a line; a link's are its own. A mention of a page has none here. */
function words(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const part of content as Inline[]) {
    if (typeof part.text === "string") out += part.text;
    else if (Array.isArray(part.content)) for (const t of part.content as Inline[]) if (typeof t.text === "string") out += t.text;
  }
  return out;
}

const LIST: ReadonlySet<string> = new Set(["bulletListItem", "numberedListItem"]);
/** What is nothing without words in it; a picture or a table is something. */
const PLAIN_TYPES: ReadonlySet<string> = new Set(["paragraph", "heading", "quote", "toggleListItem", "checkListItem", ...LIST]);
const STAMP_RE = /\s*\[\d{1,3}:[0-5]\d\](?:\(#t=[^)]*\))?/g;

/** The lines of a page in reading order. Without recursion: a page's nesting is what someone made it. */
export function readLines(blocks: readonly MarkdownBlock[]): Line[] {
  const lines: Line[] = [];
  let section = "";
  const waiting = [...blocks].reverse();
  while (waiting.length > 0 && lines.length < BLOCKS_MAX) {
    const block = waiting.pop()!;
    const under = [...(block.children ?? []), ...(block.syncedAccess === "none" ? [] : (block.syncedContent ?? []))];
    const text = words(block.content).replace(STAMP_RE, "").replace(/\s+/g, " ").trim();
    const level = block.type === "heading" ? Number(block.props?.level ?? 1) || 1 : 0;
    if (level > 0 && level <= 2) section = text;
    const blank = text === "" && PLAIN_TYPES.has(block.type) && !(Array.isArray(block.content) && block.content.some((c) => c.type !== "text"));
    lines.push({ type: block.type, text, blank, level, checked: block.props?.checked === true, answered: under.some((b) => words(b.content).trim() !== ""), section });
    waiting.push(...under.reverse());
  }
  return lines;
}

// ── What is in the notes ─────────────────────────────────────

const ACTIONS_RE = /^(action items?|actions|next steps|to-?dos?|tasks)$/i;
const QUESTIONS_RE = /^(open |unanswered )?questions$|^follow-?ups?( for next time)?$|^(for )?next time$/i;
/** Sections whose questions have their answers, or are no one's to answer. */
const ANSWERED_RE = /questions? (and|&) answers?|candidate|^faq$|^interview/i;
const NOTHING_RE = /^(none|n\/a|nothing)( recorded)?\.?$/i;
const OWNER_RE = /^(.{1,60}?)(?:\s+[—–-]\s+|:\s+)(.+)$/;

export interface Said {
  text: string;
  /** It can be ticked, and is not: still open, however old. */
  box: boolean;
}

export interface FromNotes {
  promised: Said[];
  waiting: Array<Said & { /** Without whose it is. */ task: string }>;
  questions: Said[];
  /** What is someone else's who is not coming: told to nobody, and not the member's. */
  elsewhere: string[];
}

export interface Whose {
  /** What the member is called, in lower case. */
  mine: readonly string[];
  /** The member recorded it, so "Me" is them. */
  me: boolean;
  /** First names of who is coming; empty when it is not known. */
  others: ReadonlySet<string>;
}

const cut = (text: string) => (text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1).trimEnd()}…` : text);

export function readOpen(lines: readonly Line[], who: Whose): FromNotes {
  const out: FromNotes = { promised: [], waiting: [], questions: [], elsewhere: [] };
  const isOther = (owner: string) => {
    const first = wordsOf(owner)[0] ?? "";
    return who.others.has(first) || (who.me && /^them$/i.test(owner.trim()));
  };
  for (const line of lines) {
    const box = line.type === "checkListItem";
    if (!line.text || line.level > 0 || NOTHING_RE.test(line.text) || (box && line.checked)) continue;
    const actions = ACTIONS_RE.test(line.section);
    if (box || (actions && LIST.has(line.type))) {
      const owned = OWNER_RE.exec(line.text);
      const owner = owned?.[1] ?? null;
      const task = owned?.[2]?.replace(/[.;]$/, "") ?? "";
      if (owner && isMine(owner, who.mine, who.me)) out.promised.push({ text: cut(task), box });
      else if (owner && isOther(owner)) out.waiting.push({ text: cut(`${owner.trim()}: ${task}`), task, box });
      // Of a list, only what has an owner says whose it is. A box nobody is named on is the member's: it is their page.
      else if (box && !(owner && /^unassigned$/i.test(owner.trim())) && !(owner && actions)) out.promised.push({ text: cut(line.text), box });
      else if (owner && actions && who.others.size === 0 && !/^(unassigned|them|speaker\b.*)$/i.test(owner.trim())) out.waiting.push({ text: cut(`${owner.trim()}: ${task}`), task, box });
      else if (owner) out.elsewhere.push(task);
      continue;
    }
    if (ANSWERED_RE.test(line.section) || line.answered) continue;
    const asked = /[?？؟]["”’)\]]*$/u.test(line.text);
    if ((asked && (line.type === "paragraph" || LIST.has(line.type))) || (QUESTIONS_RE.test(line.section) && LIST.has(line.type))) out.questions.push({ text: cut(line.text), box: false });
  }
  return out;
}

export interface NotesOf {
  pageId: string;
  title: string;
  at: string;
  lines: readonly Line[];
  me: boolean;
}

export type Open = Record<"promised" | "waiting" | "questions", BriefLine[]>;

/** The line a page made from an invite begins with: nobody's note. */
const SEEDED_RE = /^Attendees: /;

/**
 * What is still open in these notes, newest first. `todos`: the member's
 * to-dos that came from them; null when that is not known, and then a line
 * that may long be done is left out.
 */
export function openFrom(notes: readonly NotesOf[], todos: ReadonlyArray<{ pageId: string; text: string; done: boolean }> | null, mine: readonly string[], others: ReadonlySet<string>): Open {
  const out: Open = { promised: [], waiting: [], questions: [] };
  const seen = new Set<string>();
  const latest = notes.find((n) => n.lines.some((l) => l.text !== "" && !SEEDED_RE.test(l.text)))?.pageId;
  for (const { pageId, title, at, lines, me } of notes) {
    const add = (list: BriefLine[], text: string) => {
      const key = keyOf(text);
      if (!key || seen.has(key)) return;
      seen.add(key);
      if (list.length < ITEMS_MAX) list.push({ text, pageId, title, at });
    };
    const found = readOpen(lines, { mine, me, others });
    const own = (todos ?? []).filter((t) => t.pageId === pageId);
    for (const said of found.promised) {
      const todo = own.find((t) => keyOf(t.text) === keyOf(said.text));
      // With to-dos from these notes, a line that is none was taken off the list by the member.
      if (todo ? !todo.done : said.box || (todos !== null && own.length === 0 && pageId === latest)) add(out.promised, said.text);
      else seen.add(keyOf(said.text));
    }
    // The member may keep what is someone else's among their own tasks: it stays the other's, and ends when it is done there.
    const theirs = new Set([...found.waiting.map((w) => w.task), ...found.elsewhere].map(keyOf));
    for (const todo of own) if (!todo.done && !theirs.has(keyOf(todo.text))) add(out.promised, cut(todo.text));
    for (const said of found.waiting) {
      if (own.some((t) => t.done && keyOf(t.text) === keyOf(said.task))) seen.add(keyOf(said.text));
      else if (said.box || pageId === latest) add(out.waiting, said.text);
    }
    if (pageId === latest) for (const said of found.questions) add(out.questions, said.text);
  }
  return out;
}

// ── A page that is not finished ──────────────────────────────

/** The first names said of someone, for whose a line is. */
export const firstNames = (names: ReadonlyArray<string | null>): string[] => names.flatMap((n) => (n && !n.includes("@") ? wordsOf(n).slice(0, 1) : [])).filter((n) => n.length > 1);

/** Why a page looks unfinished, in words for the member; null when it does not. */
export function unfinished(lines: readonly Line[]): string | null {
  const written = lines.filter((l) => !l.blank);
  if (written.length === 0) return "Nothing in it yet";
  const boxes = lines.filter((l) => l.type === "checkListItem" && !l.checked && l.text !== "").length;
  if (boxes > 0) return boxes === 1 ? "1 box to tick" : `${boxes} boxes to tick`;
  const empty = written.find((l, i) => l.level > 0 && (i === written.length - 1 || (written[i + 1]!.level > 0 && written[i + 1]!.level <= l.level)));
  if (empty) return `Nothing under “${empty.text.length > 60 ? `${empty.text.slice(0, 59).trimEnd()}…` : empty.text}” yet`;
  if (lines.some((l) => l.type !== "codeBlock" && /\b(TODO|TBD)\b/.test(l.text))) return "Has a TODO in it";
  return null;
}

/** The words two lines are told apart by. */
export const keyOf = (text: string): string => wordsOf(text).join(" ");
