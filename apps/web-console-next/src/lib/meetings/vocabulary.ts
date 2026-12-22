/**
 * The language a meeting is transcribed in, and the names and terms spelled
 * as given (KV-3): what Settings and the meeting's menu show. The limits are
 * the server's; checking them here only says so sooner.
 */

import { MEETING_LANGUAGES, VOCABULARY_TERM_MAX_LENGTH } from "@saas/contracts/meetings";

/** The menus' value for "no language chosen" (a select cannot hold null). */
export const DETECT = "detect";

export interface LanguageOption {
  value: string;
  label: string;
}

/** A language's name in the reader's own language: `es` → `Spanish`. */
export function languageName(code: string, locale = "en"): string {
  try {
    const name = new Intl.DisplayNames([locale], { type: "language" }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(locale) + name.slice(1) : code;
  } catch {
    return code;
  }
}

export function languageOptions(locale = "en"): LanguageOption[] {
  return MEETING_LANGUAGES.map((value) => ({ value, label: languageName(value, locale) })).sort((a, b) => a.label.localeCompare(b.label, locale));
}

/** What the meeting's menu calls following the default: the member's language, or detection. */
export function followLabel(preferred: string | null | undefined, locale = "en"): string {
  return preferred ? `${languageName(preferred, locale)} (your default)` : "Detect language";
}

/** The terms in a text box, one a line: blanks and repeats left out. */
export function termsFromText(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((term) => {
      const key = term.toLowerCase();
      return term.length > 0 && !seen.has(key) && seen.add(key);
    });
}

/** Why the terms cannot be saved, or null. */
export function termsProblem(terms: readonly string[], max: number): string | null {
  const long = terms.find((term) => term.length > VOCABULARY_TERM_MAX_LENGTH);
  if (long) return `"${long.slice(0, 24)}…" is too long. A term can have ${VOCABULARY_TERM_MAX_LENGTH} characters.`;
  if (terms.length > max) return `That's ${terms.length} terms. Keep it to ${max}.`;
  return null;
}
