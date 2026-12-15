// KG-26: where each line of the notes came from.
//
// The prompt asks the model to end a line drawn from the transcript with that
// moment's time, "[mm:ss]". Here each such time becomes a link the app opens
// the transcript at (`#t=mm:ss`), when the meeting has a transcript line at or
// before it; a time past the last line, which no line could have come from, is
// dropped. The blocks Enhance writes are drawn grey (BlockNote's `gray` text
// colour) so the member tells them from their own; headings keep the page's
// colour, as they are structure, not content.

import type { MarkdownBlock } from "@saas/blocks/markdown";

/** A bare `[mm:ss]` the model wrote: not already a link, not an image. */
const STAMP_RE = /(\s?)(?<!!)\[(\d{1,3}):([0-5]\d)\](?!\()/g;

/** Seconds a time may run past the last transcript line and still be kept. */
const SLACK_MS = 30_000;

/** Turn each `[mm:ss]` into a link to that moment, or drop it if the meeting has none. */
export function linkTimestamps(markdown: string, lastLineMs: number | null): string {
  return markdown.replace(STAMP_RE, (_all, space: string, minutes: string, seconds: string) => {
    const ms = (Number(minutes) * 60 + Number(seconds)) * 1000;
    if (lastLineMs === null || ms > lastLineMs + SLACK_MS) return "";
    const stamp = `${minutes.padStart(2, "0")}:${seconds}`;
    return `${space}[${stamp}](#t=${stamp})`;
  });
}

/** The written blocks, grey except headings, all the way down. */
export function greyBlocks(blocks: readonly MarkdownBlock[]): MarkdownBlock[] {
  return blocks.map((block) => {
    const children = Array.isArray(block.children) ? greyBlocks(block.children as MarkdownBlock[]) : block.children;
    if (block.type === "heading") return { ...block, ...(children !== undefined ? { children } : {}) };
    return {
      ...block,
      props: { ...(block.props ?? {}), textColor: "gray" },
      ...(children !== undefined ? { children } : {}),
    };
  });
}
