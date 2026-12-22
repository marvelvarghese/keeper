/**
 * Using a transcript (KV-4): find a word in it, copy it, and name who speaks.
 * Pure TypeScript, no DOM: tested in tests/web-console-next.
 */

import type { MeetingCalendarEvent } from "@saas/contracts/calendar";
import { hasTimes, type TranscriptSegment } from "@saas/contracts/meetings";
import { formatStamp } from "./meeting-flow";

/** One match: characters `[start, end)` of the segment's text. */
export interface TranscriptMatch {
  seq: number;
  start: number;
  end: number;
}

/** Lower case, without accents, and where each character of it came from. */
function fold(text: string): { folded: string; at: number[] } {
  let folded = "";
  const at: number[] = [];
  let index = 0;
  for (const char of text) {
    const plain = char.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").toLowerCase();
    for (let i = 0; i < plain.length; i++) at.push(index);
    folded += plain;
    index += char.length;
  }
  at.push(text.length);
  return { folded, at };
}

/** Every place the words appear, in the transcript's order. Case and accents do not matter. */
export function findInTranscript(segments: readonly Pick<TranscriptSegment, "seq" | "text">[], query: string): TranscriptMatch[] {
  const needle = fold(query.trim().replace(/\s+/g, " ")).folded;
  if (needle.length === 0) return [];
  const matches: TranscriptMatch[] = [];
  for (const { seq, text } of segments) {
    const { folded, at } = fold(text);
    for (let from = folded.indexOf(needle); from >= 0; from = folded.indexOf(needle, from + needle.length)) {
      const end = from + needle.length;
      // Up to where the next character starts, so an accent written apart is marked with its letter.
      matches.push({ seq, start: at[from]!, end: at[end]! });
    }
  }
  return matches;
}

/** A text in pieces, the matches marked; `current` is the one the reader is on. */
export function markText(
  text: string,
  matches: readonly TranscriptMatch[],
  current: TranscriptMatch | undefined,
): Array<{ text: string; mark: "none" | "match" | "current" }> {
  const pieces: Array<{ text: string; mark: "none" | "match" | "current" }> = [];
  let upto = 0;
  for (const match of matches) {
    if (match.start > upto) pieces.push({ text: text.slice(upto, match.start), mark: "none" });
    pieces.push({ text: text.slice(match.start, match.end), mark: match === current ? "current" : "match" });
    upto = match.end;
  }
  if (upto < text.length) pieces.push({ text: text.slice(upto), mark: "none" });
  return pieces;
}

/** The next match, or the one before, round and round. */
export function stepMatch(current: number, count: number, by: 1 | -1): number {
  return count === 0 ? 0 : (current + by + count) % count;
}

/** The transcript as text: `[12:05] Priya: What was said`, a line each; without the times when it has none (KV-7). */
export function transcriptText(
  segments: readonly Pick<TranscriptSegment, "startMs" | "endMs" | "source" | "speaker" | "text">[],
  nameOf: (speaker: string) => string,
): string {
  const timed = hasTimes(segments);
  return segments
    .map((s) => `${timed ? `${formatStamp(s.startMs)} ` : ""}${s.speaker ? `${nameOf(s.speaker)}: ` : ""}${s.text.replace(/\s+/g, " ").trim()}`)
    .join("\n");
}

/** Names to offer for a speaker: the people on the meeting's calendar event, less those already given. */
export function nameSuggestions(event: Pick<MeetingCalendarEvent, "attendees"> | null | undefined, given: readonly string[]): string[] {
  const taken = new Set(given.map((name) => name.toLowerCase()));
  const names: string[] = [];
  for (const { name, email } of event?.attendees ?? []) {
    const shown = name?.trim() || email?.trim();
    if (!shown || taken.has(shown.toLowerCase())) continue;
    taken.add(shown.toLowerCase());
    names.push(shown);
  }
  return names;
}
