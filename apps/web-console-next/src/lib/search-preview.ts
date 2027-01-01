/**
 * The page beside a search's results (keeper-desktop KL-4): which of its lines
 * the match is in, and the asked words in a line.
 */

import type { SketchLine } from "./page-sketch";
import type { SnippetRun } from "./search-snippet";

/** The words of a search, without signs at their ends; a single letter says too little to mark, a number does not. */
export function searchWords(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""));
  return [...new Set(words.filter((w) => w.length > 1 || /\d/.test(w)))].sort((a, b) => b.length - a.length);
}

/** `text` in runs, each of `words` marked where a word begins with it. */
export function markWords(text: string, words: readonly string[]): SnippetRun[] {
  if (words.length === 0 || !text) return text ? [{ text, match: false }] : [];
  const any = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const runs: SnippetRun[] = [];
  let from = 0;
  for (const m of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})`, "giu"))) {
    if (m.index > from) runs.push({ text: text.slice(from, m.index), match: false });
    runs.push({ text: m[0], match: true });
    from = m.index + m[0].length;
  }
  if (from < text.length) runs.push({ text: text.slice(from), match: false });
  return runs;
}

/** The line to show first: the one the server named, or the first with the most of the words. -1 for none. */
export function lineOfMatch(lines: readonly SketchLine[], blockId: string | null, words: readonly string[]): number {
  const named = blockId ? lines.findIndex((l) => l.id === blockId) : -1;
  if (named >= 0) return named;
  let best = -1;
  let most = 0;
  lines.forEach((line, i) => {
    const found = new Set(markWords(line.text, words).filter((r) => r.match).map((r) => r.text.toLowerCase())).size;
    if (found > most) {
      most = found;
      best = i;
    }
  });
  return best;
}

/** The heading a block is under (or is), for a source: "Pricing notes, What we decided". Null for none. */
export function headingOf(lines: readonly SketchLine[], blockId: string | null): string | null {
  const at = blockId ? lines.findIndex((l) => l.id === blockId) : -1;
  for (let i = at; i >= 0; i--) if (lines[i]!.kind === "heading") return lines[i]!.text;
  return null;
}
