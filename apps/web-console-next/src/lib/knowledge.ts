/**
 * keeper-knowledge KE-1: what Home and Settings say about the member's
 * People, Companies and Tasks. Dependency-free.
 */

import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import { SHARE_ERROR_CODES } from "@saas/contracts/knowledge";
import type { MeetingBriefResponse, ShareField, ValueChoice } from "@saas/contracts/knowledge";
import { KNOWLEDGE_COLUMNS, KNOWLEDGE_ROLES, type KnowledgeResponse, type MeetingPeopleResponse, type KnowledgeRole, type PublicKnowledgeRole } from "@saas/contracts/knowledge";
import { TURNED_OFF_CODE } from "./workspace-settings";

export const ROLE_LABELS: Record<KnowledgeRole, string> = { people: "People", companies: "Companies", tasks: "Tasks" };

/** Offered once: nobody has made any, the member may, and has not said no on this device. */
export function offersKnowledge(data: KnowledgeResponse | undefined, dismissed: boolean): boolean {
  return Boolean(data?.canSetUp) && !dismissed && KNOWLEDGE_ROLES.every((r) => data!.roles[r].state === "none");
}

/** What one row of Settings says under a role's name. */
export function roleLine(role: KnowledgeRole, now: PublicKnowledgeRole): string {
  if (now.state === "none") return role === "tasks" ? "Not made yet. Your to-dos on Home move there when it is" : "Not made yet";
  if (!now.databaseId) return "The database is gone, or you can't edit it any more";
  if (now.state === "off") return "Off";
  if (now.waiting) return role === "tasks" ? "Other people can open it now, so Keeper adds nothing, and new to-dos stay on Home" : "Other people can open it now, so Keeper adds nothing";
  const names = KNOWLEDGE_COLUMNS[role].filter((c) => now.columns[c.key]).map((c) => c.name);
  return names.length > 0 ? `Uses ${names.join(", ")}` : "None of its columns are used";
}

/** The button that brings a role back, or makes it. */
export function startLabel(now: PublicKnowledgeRole): string {
  return now.databaseId ? "Turn on" : "Make it";
}

/** KE-2: whether to ask about past meetings: there are some, and somewhere for their people to go. */
export function offersPast(data: KnowledgeResponse | undefined, past: MeetingPeopleResponse | undefined): boolean {
  return Boolean(past?.enabled) && past!.past > 0 && (data?.roles.people.state === "on" || data?.roles.companies.state === "on");
}

export function pastQuestion(past: number): string {
  return past === 1 ? "Add the people from your past meeting" : `Add the people from your ${past} past meetings`;
}

/** What Settings says Keeper does here. */
export function fillingLine(data: KnowledgeResponse, past: MeetingPeopleResponse | undefined): string | null {
  const fills = [data.roles.people, data.roles.companies].some((r) => r.state === "on" && !r.waiting);
  if (!past?.enabled || !fills) return null;
  if (past.waiting > 0) return past.waiting === 1 ? "Reading a past meeting for people." : `Reading ${past.waiting} past meetings for people.`;
  return "After you record a meeting from your calendar, Keeper adds the people outside your workspace who were invited, with their name, address and company. It looks nobody up.";
}

/** KE-3: a linked page's day, short: "22 Dec", with the year when it is another. */
export function linkedDay(at: string, now: Date): string {
  const day = new Date(at);
  return new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) }).format(day);
}

/** KE-4: the button under the ticked items. */
export function addTasksLabel(count: number, title: string): string {
  return count === 0 ? `Add to ${title || "Tasks"}` : `Add ${count} to ${title || "Tasks"}`;
}

/** How many of a meeting's items are tasks already; null for none. */
export function thereLine(count: number): string | null {
  return count === 0 ? null : count === 1 ? "1 is there already" : `${count} are there already`;
}

/** KE-6: what of an invite, when it changes, asks for the brief again. */
export function inviteSignature(event: Pick<MeetingCalendarEvent, "title" | "startsAt" | "attendees">): string {
  return [event.title, event.startsAt, ...event.attendees.map((a) => a.email ?? a.name ?? "").sort()].join("|");
}

/** Whether there is anyone else to be reminded of. */
export function hasOthers(event: Pick<MeetingCalendarEvent, "attendees" | "ownAddress">, selfEmail: string | null | undefined): boolean {
  const own = [selfEmail, event.ownAddress].filter(Boolean).map((e) => e!.toLowerCase());
  return event.attendees.some((a) => a.email && !own.includes(a.email.toLowerCase()));
}

/** KE-9: whether a brief has something left open in it, beyond who is coming and when they last met. */
export function hasOpen(brief: MeetingBriefResponse["brief"] | undefined): boolean {
  if (!brief) return false;
  // An answer from before KE-9, in the minutes of a deploy, has none of the lists.
  return [brief.promised, brief.waiting, brief.questions, brief.unfinished, brief.tasks, brief.points].some((list) => (list ?? []).length > 0);
}

const DAY_MS = 86_400_000;

/** KE-9: whether a meeting without a recording may still be to come: until a day after its invite, or three after it was made by hand. */
export function mayStillBe(meeting: { calendarEvent: { endsAt: string } | null; createdAt: string }, now: Date): boolean {
  const last = meeting.calendarEvent ? Date.parse(meeting.calendarEvent.endsAt) + DAY_MS : Date.parse(meeting.createdAt) + 3 * DAY_MS;
  return now.getTime() < last;
}

/** KE-9: whether a meeting made by hand has a title to know it by. */
export function namedByHand(title: string): boolean {
  return title.trim() !== "" && !/^(untitled|new)?\s*(meeting|note|page)?$/i.test(title.trim());
}

// ── Sharing and merging (KE-7) ───────────────────────────────

/** The fields ticked when the dialog opens: all but the day they were last met, which says something of the member's own meetings. */
export function startingFields(fields: readonly ShareField[]): string[] {
  return fields.filter((f) => !f.fixed && f.key !== "lastMet").map((f) => f.key);
}

/** The ticked fields that differ and still need a choice. */
export function unchosen(fields: readonly ShareField[], ticked: ReadonlySet<string>, choices: Readonly<Record<string, ValueChoice>>): ShareField[] {
  return fields.filter((f) => f.differs && ticked.has(f.key) && !choices[f.key]);
}

/** Why a merge was refused, in the server's words when it said why. */
export function mergeProblem(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === SHARE_ERROR_CODES.CHOOSE) return "Something changed meanwhile. Choose again.";
  return e?.code === SHARE_ERROR_CODES.CANNOT_MERGE && e.message ? e.message : "Couldn't merge them. Try again.";
}

/** KE-8: why there is no draft. */
export function draftProblem(code: string | null): string {
  if (code === "llm_not_configured") return "Drafts aren't set up here. You can write the page yourself.";
  if (code === "nothing_to_enhance") return "Your meetings have no notes to write it from yet.";
  if (code === "conflict") return "Others can open your About me page, so Keeper won't write on it.";
  if (code === TURNED_OFF_CODE) return "Your workspace has turned AI notes off. You can write the page yourself.";
  return "Couldn't write the draft. Try again.";
}
