// Which meetings may be recorded (keeper-consent KW-3, design §3).
//
// One question, asked wherever speech reaches the server: when a recording
// starts (the live socket, a first chunk, the app's own check before it opens
// the microphone), on every chunk and device transcript, and by the live
// session while it hears. A meeting recording already is asked about once a
// minute per isolate, so a rule holds within a minute of being made.
//
// Rules see the meeting's title and its calendar event: who was invited, not
// who came. A question that cannot be answered refuses for now (503).

import { MEETING_CALENDAR_ATTENDEES_MAX } from "@saas/contracts/calendar";
import type { RecordingVerdict } from "@saas/contracts/meetings";
import { MEETING_ERROR_CODES } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import type { Uuid } from "@saas/db/ids";
import { createRecordingRulesRepository, type Meeting, type RecordingRule, type RecordingRulesRepository, type RuleAction, type RuleCondition } from "@saas/db/meetings";
import { storedCalendarEvent } from "./calendar-event.js";
import { errorResponse } from "./http.js";
import { rulePublicId } from "./ids.js";

/** How long an answer about a meeting already recording is used. */
export const RULES_CACHED_MS = 60_000;

const STRICTNESS: Record<RuleAction, number> = { warn: 1, confirm: 2, block: 3 };

/** What rules are matched on. */
export interface MeetingFacts {
  titles: readonly string[];
  /** Null: no calendar event. An attendee whose address the calendar hides is null. */
  invited: ReadonlyArray<string | null> | null;
  /** Someone invited is not of the workspace. Asked only when a rule needs it. */
  outsider: boolean;
}

/** Lower case, one space between words, compatibility forms folded: what a title and a rule's words are compared as. */
export function foldText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Scripts written without spaces: a word in them has no edges to look for. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER = /[\p{L}\p{N}]/u;

/** Whether a word or phrase stands in the text by itself: `hr` is in "HR review", not in "through". */
function saysWord(text: string, word: string): boolean {
  if (UNSPACED.test(word)) return text.includes(word);
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
    const before = [...text.slice(0, at)].at(-1) ?? "";
    const after = [...text.slice(at + word.length, at + word.length + 2)][0] ?? "";
    // An edge that is not a letter itself ("1:1", "C++") needs none beside it.
    const opens = !LETTER.test([...word][0] ?? "") || !LETTER.test(before);
    const closes = !LETTER.test([...word].at(-1) ?? "") || !LETTER.test(after);
    if (opens && closes) return true;
  }
  return false;
}

/** The domain of an address, in its DNS form, as rules are stored; null when it has none. */
function domainOf(email: string): string | null {
  const typed = email.trim().toLowerCase().split("@").at(-1)!.replace(/\.$/, "");
  if (typed.length === 0 || /[/:?#\s]/.test(typed)) return null;
  try {
    return new URL(`https://${typed}`).hostname;
  } catch {
    return null;
  }
}

export function matches(when: RuleCondition, facts: MeetingFacts): boolean {
  switch (when.kind) {
    case "outside":
      return facts.outsider;
    case "domain":
      return (facts.invited ?? []).some((email) => {
        const domain = email ? domainOf(email) : null;
        return domain !== null && when.domains.some((wanted) => domain === wanted || domain.endsWith(`.${wanted}`));
      });
    case "title":
      return facts.titles.some((title) => when.words.some((word) => saysWord(foldText(title), foldText(word))));
    case "no_event":
      return facts.invited === null;
    default:
      // A condition from a newer worker: it cannot be judged, so it holds.
      return true;
  }
}

/**
 * The strictest rule that applies, the oldest of equals; null when none does.
 * One that asks for a confirmation is about starting: it applies until it has
 * one since it last changed, and never to a recording under way, which may
 * come to fit it only because its title was written meanwhile.
 */
export function strictest(
  rules: readonly RecordingRule[],
  facts: MeetingFacts,
  meeting: Pick<Meeting, "startedAt">,
  confirmed: ReadonlyMap<string, Date>,
): RecordingRule | null {
  let found: RecordingRule | null = null;
  for (const rule of rules) {
    if (!matches(rule.when, facts)) continue;
    if (rule.action === "confirm") {
      if (meeting.startedAt) continue;
      const at = confirmed.get(rule.id);
      if (at && at >= rule.updatedAt) continue;
    }
    if (!found || STRICTNESS[rule.action] > STRICTNESS[found.action]) found = rule;
  }
  return found;
}

export function toVerdict(rule: RecordingRule): RecordingVerdict {
  return { ruleId: rulePublicId(rule.id), action: rule.action, message: rule.message, version: rule.updatedAt.toISOString() };
}

async function judge(repo: RecordingRulesRepository, meeting: Meeting): Promise<RecordingRule | null | "unavailable"> {
  const orgId = meeting.orgId as Uuid;
  const rules = await repo.listRules(orgId);
  if (!rules.ok) return "unavailable";
  if (rules.value.length === 0) return null;

  const event = storedCalendarEvent(meeting.calendarEvent);
  const invited = event ? event.attendees.map((a) => a.email?.trim() || null) : null;
  let outsider = false;
  if (invited && rules.value.some((rule) => rule.when.kind === "outside")) {
    // An address the calendar does not show may be anyone's, and so may those
    // past the most a meeting keeps.
    outsider = invited.includes(null) || invited.length >= MEETING_CALENDAR_ATTENDEES_MAX;
    if (!outsider) {
      const asked = await repo.hasOutsider(orgId, invited.map((email) => email!.toLowerCase()));
      if (!asked.ok) return "unavailable";
      outsider = asked.value;
    }
  }
  const confirmed = rules.value.some((rule) => rule.action === "confirm") ? await repo.listConfirmations(orgId, meeting.id as Uuid) : null;
  if (confirmed && !confirmed.ok) return "unavailable";
  const facts: MeetingFacts = { titles: [meeting.title, ...(event ? [event.title] : [])], invited, outsider };
  return strictest(rules.value, facts, meeting, confirmed?.value ?? new Map());
}

const CACHE_MAX = 1_000;
const cache = new Map<string, { at: number; rule: RecordingRule | null }>();

/** The rule that applies to a meeting. `fresh` asks again: for a start, not for a chunk of a recording under way. */
export async function mayRecord(db: D1Database, meeting: Meeting, fresh: boolean, now: number = Date.now()): Promise<RecordingRule | null | "unavailable"> {
  const known = cache.get(meeting.id);
  if (!fresh && known && now - known.at < RULES_CACHED_MS) return known.rule;
  const rule = await judge(createRecordingRulesRepository(createSqlExecutor(db)), meeting);
  if (rule === "unavailable") return rule;
  if (cache.size >= CACHE_MAX) cache.clear();
  // What refuses is not remembered: a confirmation, or the rule's end, counts at once.
  if (refuses(rule)) cache.delete(meeting.id);
  else cache.set(meeting.id, { at: now, rule });
  return rule;
}

export function refuses(rule: RecordingRule | null): rule is RecordingRule {
  return rule !== null && rule.action !== "warn";
}

/** Null when what is recorded of the meeting may be taken; the refusal otherwise. */
export async function refusedByRule(db: D1Database, meeting: Meeting, requestId: string): Promise<Response | null> {
  const rule = await mayRecord(db, meeting, meeting.state === "idle");
  if (rule === "unavailable") return errorResponse("internal_error", "Service unavailable", 503, requestId);
  if (!refuses(rule)) return null;
  const blocked = rule.action === "block";
  return errorResponse(
    blocked ? MEETING_ERROR_CODES.RECORDING_BLOCKED : MEETING_ERROR_CODES.RECORDING_UNCONFIRMED,
    blocked ? "This workspace does not let this meeting be recorded" : "This workspace asks for a confirmation before this meeting is recorded",
    409,
    requestId,
    { state: meeting.state, rule: toVerdict(rule) },
  );
}
