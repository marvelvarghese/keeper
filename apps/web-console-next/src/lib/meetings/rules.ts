/**
 * What a workspace lets its people record (KW-3), in words: for Settings, and
 * for the member a rule stops or asks. Pure TypeScript, no DOM.
 */

import {
  RECORDING_RULE_TERMS_MAX,
  RECORDING_RULE_WORD_MAX_LENGTH,
  type RecordingRuleAction,
  type RecordingRuleWhen,
  type RecordingVerdict,
} from "@saas/contracts/meetings";

export const RULE_ACTIONS: ReadonlyArray<{ value: RecordingRuleAction; label: string }> = [
  { value: "block", label: "Don't record" },
  { value: "confirm", label: "Ask for a confirmation" },
  { value: "warn", label: "Warn" },
];

export type RuleKind = RecordingRuleWhen["kind"];

export const RULE_KINDS: ReadonlyArray<{ value: RuleKind; label: string }> = [
  { value: "outside", label: "Someone outside the workspace is invited" },
  { value: "domain", label: "Someone from a company is invited" },
  { value: "title", label: "The title has a certain word or phrase" },
  { value: "no_event", label: "There is no calendar event" },
];

/** `Someone at acme.com is invited` */
export function whenLine(when: RecordingRuleWhen): string {
  switch (when.kind) {
    case "domain":
      return `Someone at ${either(when.domains)} is invited`;
    case "title":
      return `The title has ${either(when.words.map((word) => `"${word}"`))} in it`;
    default:
      return RULE_KINDS.find((k) => k.value === when.kind)?.label ?? "Something this version of the app doesn't know";
  }
}

function either(items: readonly string[]): string {
  return items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
}

/** The terms typed for a rule, one a line or with commas; blanks and repeats left out. */
export function termsOf(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/[\n,]/)
    .map((term) => term.replace(/\s+/g, " ").trim())
    .filter((term) => term.length > 0 && !seen.has(term.toLowerCase()) && seen.add(term.toLowerCase()));
}

/** What the form would save, or why it cannot. The server has the last word on what a domain is. */
export function ruleWhen(kind: RuleKind, text: string): { when: RecordingRuleWhen } | { problem: string } {
  if (kind === "outside" || kind === "no_event") return { when: { kind } };
  const terms = termsOf(text);
  if (terms.length === 0) return { problem: kind === "domain" ? "Write a domain, such as acme.com" : "Write a word or a phrase" };
  if (terms.length > RECORDING_RULE_TERMS_MAX) return { problem: `That's ${terms.length}. Keep it to ${RECORDING_RULE_TERMS_MAX}` };
  if (kind === "domain") {
    const odd = terms.find((term) => !/^[^\s/:]+\.[^\s/:.]+$/.test(term));
    return odd ? { problem: `"${odd.slice(0, 40)}" isn't a domain, such as acme.com` } : { when: { kind, domains: terms } };
  }
  const long = terms.find((term) => term.length > RECORDING_RULE_WORD_MAX_LENGTH);
  return long ? { problem: `"${long.slice(0, 24)}…" is too long` } : { when: { kind, words: terms } };
}

export function termsText(when: RecordingRuleWhen): string {
  return when.kind === "domain" ? when.domains.join("\n") : when.kind === "title" ? when.words.join("\n") : "";
}

export interface RuleWords {
  title: string;
  text: string;
  /** What goes on with it; null when nothing does. */
  go: string | null;
}

/** What is said when a rule ended a recording, or refused its first part: what is lost, then why. */
export function endedText(rule: RecordingVerdict): RuleWords {
  const why = rule.message ?? (rule.action === "confirm" ? "Your workspace asks for a confirmation before this meeting is recorded." : "Your workspace doesn't allow recording this meeting.");
  return { title: "The recording ended", text: `${why}\n\nWhat hadn't been sent wasn't kept.`, go: null };
}

/** What the member reads: the admin's words, else ours. */
export function verdictText(rule: RecordingVerdict): RuleWords {
  switch (rule.action) {
    case "block":
      return { title: "This meeting can't be recorded", text: rule.message ?? "Your workspace doesn't allow recording this meeting.", go: null };
    case "confirm":
      return { title: "Before you record", text: rule.message ?? "Your workspace asks you to confirm before you record this meeting.", go: "Confirm and record" };
    default:
      return { title: "Before you record", text: rule.message ?? "Your workspace advises against recording this meeting.", go: "Record" };
  }
}

// --- What the server refused -------------------------------------------------------

/** Why the server takes no more of a recording: someone in the meeting stopped it (KW-2), or a rule (KW-3). */
export type RecordingRefusal = { by: "participant" } | { by: "rule"; rule: RecordingVerdict };

export function recordingRefusal(err: unknown): RecordingRefusal | null {
  const e = (err ?? {}) as { code?: unknown; details?: unknown };
  if (e.code === "recording_stopped") return { by: "participant" };
  if (e.code !== "recording_blocked" && e.code !== "recording_unconfirmed") return null;
  const said = ((e.details as { rule?: Partial<RecordingVerdict> } | null)?.rule ?? {}) as Partial<RecordingVerdict>;
  return {
    by: "rule",
    rule: {
      ruleId: typeof said.ruleId === "string" ? said.ruleId : "",
      action: e.code === "recording_blocked" ? "block" : "confirm",
      message: typeof said.message === "string" ? said.message : null,
      version: typeof said.version === "string" ? said.version : "",
    },
  };
}

/** What is said of a recording that was refused after it was made: offline, or in the middle. */
export function refusedLine(refusal: RecordingRefusal, name: string): string {
  if (refusal.by === "participant") return `Someone in the meeting stopped the recording of ${name}. What hadn't been sent wasn't kept`;
  const why = refusal.rule.action === "block" ? `Your workspace doesn't allow recording ${name}` : `Your workspace asks for a confirmation before ${name} is recorded`;
  return `${why}. What hadn't been sent wasn't kept${refusal.rule.message ? `: ${refusal.rule.message}` : ""}`;
}
