// Citations (keeper-chat design §4). Whatever a tool gives the model has a
// number of ours; the model cites by number, and the answer keeps only numbers
// that were handed out while it was written. So a link in an answer always
// goes to something this member could open when it was read, whatever a page
// tells the model to write. No other link, address or image is left in it.

import { outsideCode, withoutLinks } from "@saas/blocks/unlinked";
import { CHAT_CITATION_RE, type ChatPart, type ChatSourcePart, type ChatTextPart } from "@saas/contracts/chat";

export type Source = Omit<ChatSourcePart, "type" | "n" | "ms"> & {
  /** The moments of the recording the model was shown, in seconds. */
  seconds?: number[];
  /** What was said in it was given to the model: asked again before the model is (KW-4). */
  heard?: boolean;
};

/** Characters of a title a source keeps. */
const TITLE_MAX = 200;

/** Numbers what one answer's tools hand out, from 1. The same thing again keeps its number. */
export class Sources {
  constructor(readonly list: Source[] = []) {}

  add(given: Source): number {
    // Titles have no length of their own, and a run may hold a thousand of these.
    const source = { ...given, title: [...given.title].slice(0, TITLE_MAX).join("") };
    const at = this.list.findIndex((s) => s.pageId === source.pageId && s.kind === source.kind && s.meetingId === source.meetingId);
    if (at < 0) return this.list.push(source);
    const known = this.list[at]!;
    if (source.title) known.title = source.title;
    if (source.heard) known.heard = true;
    if (source.blockId) known.blockId ??= source.blockId;
    if (source.seconds) known.seconds = [...new Set([...(known.seconds ?? []), ...source.seconds])];
    return at + 1;
  }
}

function seconds(moment: string): number {
  return moment.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * The answer as it is kept: links and addresses gone, citations numbered from
 * 1 in the order they appear, those of ours only, each with its source after
 * the text. A moment is kept when the model was shown that line.
 */
export function finishParts(parts: readonly ChatPart[], sources: readonly Source[]): ChatPart[] {
  const cited: ChatSourcePart[] = [];
  const number = (ref: string): string => {
    const [n, moment] = ref.trim().split("@");
    const source = sources[Number(n) - 1];
    if (!source) return "";
    const at = moment ? seconds(moment) : null;
    const ms = at !== null && source.seconds?.includes(at) ? at * 1000 : undefined;
    let found = cited.find((c) => c.pageId === source.pageId && c.kind === source.kind && c.ms === ms);
    if (!found) {
      const { kind, pageId, title, blockId, meetingId } = source;
      found = { type: "source", n: cited.length + 1, kind, pageId, title, ...(blockId ? { blockId } : {}), ...(meetingId ? { meetingId } : {}), ...(ms !== undefined ? { ms } : {}) };
      cited.push(found);
    }
    return `[${found.n}]`;
  };
  // Ours are told from what the model wrote, until the end, by a moment nobody can write ahead.
  const ours = `@${100_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 900_000_000)}]`;
  const cite = (words: string): string => words.replace(CHAT_CITATION_RE, (_all, refs: string) => refs.split(",").map(number).join("").replaceAll("]", ours));
  // Text past all limits loses its brackets, ours too: then only the number is left of a citation.
  const text = (part: ChatTextPart): ChatTextPart => ({ type: "text", text: withoutLinks(part.text, cite).replaceAll(ours, "]").replaceAll(ours.slice(0, -1), "") });
  return [...parts.map((part) => (part.type === "text" ? text(part) : part)), ...cited];
}

/** An earlier answer's text for the model: its numbers mean nothing in the next one. */
export function withoutCitations(text: string): string {
  return outsideCode(text, (words) => words.replace(CHAT_CITATION_RE, ""));
}
