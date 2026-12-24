/**
 * KX-2: a follow-up drafted from a page's notes. Nothing here sends anything:
 * the member copies the text, or opens it in their own mail app.
 */

import { FOLLOW_UP_LIMITS, isEmailAddress, type FollowUpDraft, type FollowUpSuggestion } from "@saas/contracts/follow-ups";

/** Windows and some mail apps cut a longer address short, or do nothing with it. */
export const MAILTO_MAX = 1_900;

type Message = Pick<FollowUpDraft, "to" | "subject" | "body">;

function address(to: readonly string[], subject: string, body: string): string {
  // `@` and `,` stay readable: mail apps do not all decode them in the path.
  const people = to.map((a) => encodeURIComponent(a).replace(/%40/g, "@")).join(",");
  return `mailto:${people}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.replace(/\r?\n/g, "\r\n"))}`;
}

/** The message as an address a mail app opens. One too long is cut at a word, and says where the rest is. */
export function mailtoLink({ to, subject, body }: Message, notesUrl: string): string {
  const whole = address(to, subject, body);
  if (whole.length <= MAILTO_MAX) return whole;
  const rest = `…\n\nThe rest is in the notes: ${notesUrl}`;
  // By character, so that one of several bytes is never cut through.
  const characters = [...body];
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (address(to, subject, characters.slice(0, middle).join("") + rest).length <= MAILTO_MAX) low = middle;
    else high = middle - 1;
  }
  const cut = characters.slice(0, low).join("");
  const word = cut.replace(/\s+\S*$/, "");
  // A text with no spaces (Japanese, a long address) is cut where it must be.
  return address(to, subject, (word.length > cut.length / 2 ? word : cut).trimEnd() + rest);
}

/** Addresses out of what was typed or pasted: "Ada <ada@x.org>, bob@x.org". `rest` is what is not one. */
export function readAddresses(text: string): { addresses: string[]; rest: string } {
  const addresses: string[] = [];
  const rest: string[] = [];
  for (const part of text.split(/[,;\n]+/)) {
    const said = part.trim();
    if (!said) continue;
    const inside = /<([^<>]+)>\s*$/.exec(said)?.[1]?.trim() ?? said;
    if (isEmailAddress(inside)) addresses.push(inside);
    // "ada@x.org bob@x.org"
    else if (said.split(/\s+/).every(isEmailAddress)) addresses.push(...said.split(/\s+/));
    else rest.push(said);
  }
  return { addresses, rest: rest.join(", ") };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** With these added, each once, and no more than a draft takes. */
export function addPeople(to: readonly string[], more: readonly string[]): string[] {
  const out = [...to];
  for (const a of more) if (!out.some((b) => same(a, b)) && out.length < FOLLOW_UP_LIMITS.recipients) out.push(a);
  return out;
}

/** Who was invited and is not in it yet. */
export function stillToSuggest(suggestions: readonly FollowUpSuggestion[], to: readonly string[]): FollowUpSuggestion[] {
  return suggestions.filter((s) => !to.some((a) => same(a, s.email)));
}

/** An answer from a server older than KX-3 says nothing of sending: that is a draft. */
export function withState(draft: FollowUpDraft): FollowUpDraft {
  return { ...draft, state: (draft.state as FollowUpDraft["state"] | undefined) ?? "draft" };
}

/** What the draft is signed with. */
export function signature(displayName: string | null | undefined): string | undefined {
  return displayName?.trim().split(/\s+/)[0]?.slice(0, 80) || undefined;
}
