// KG-17: an answer across meetings as the app shows it. The rules, without
// React, so the tests can run them.

import type { MeetingAnswerSource } from "@saas/contracts/meetings";

export type AnswerPart = { text: string } | { source: MeetingAnswerSource };

/**
 * The answer's plain text with each `[n]` that names a source made that
 * source. Nothing else in it becomes a link: the text is the model's.
 */
export function answerParts(answer: string, sources: readonly MeetingAnswerSource[]): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let at = 0;
  for (const match of answer.matchAll(/\[(\d{1,3})\]/g)) {
    const source = sources.find((s) => s.n === Number(match[1]));
    if (!source) continue;
    if (match.index > at) parts.push({ text: answer.slice(at, match.index) });
    parts.push({ source });
    at = match.index + match[0].length;
  }
  if (at < answer.length) parts.push({ text: answer.slice(at) });
  return parts;
}

/** What to tell the member when a question got no answer. */
export function askFailure(err: unknown): string {
  switch ((err as { code?: unknown } | null)?.code) {
    case "llm_not_configured":
      return "Questions aren't set up for this workspace yet.";
    case "turned_off_by_workspace":
      return "Your workspace has turned AI questions off.";
    case "rate_limited":
      return "Too many questions at once. Try again in a moment.";
    default:
      return "Keeper couldn't answer that. Try again.";
  }
}
