// Citations (keeper-chat design §4). Whatever a tool gives the model has a
// number of ours; the model cites by number, and the answer keeps only numbers
// that were handed out while it was written. So a link in an answer always
// goes to something this member could open when it was read, whatever a page
// tells the model to write. No other link, address or image is left in it.

import { CHAT_CITATION_RE, type ChatPart, type ChatSourcePart, type ChatTextPart } from "@saas/contracts/chat";

export type Source = Omit<ChatSourcePart, "type" | "n" | "ms"> & {
  /** The moments of the recording the model was shown, in seconds. */
  seconds?: number[];
};

/** Numbers what one answer's tools hand out, from 1. The same thing again keeps its number. */
export class Sources {
  constructor(readonly list: Source[] = []) {}

  add(source: Source): number {
    const at = this.list.findIndex((s) => s.pageId === source.pageId && s.kind === source.kind && s.meetingId === source.meetingId);
    if (at < 0) return this.list.push({ ...source });
    const known = this.list[at]!;
    if (source.title) known.title = source.title;
    if (source.blockId) known.blockId ??= source.blockId;
    if (source.seconds) known.seconds = [...new Set([...(known.seconds ?? []), ...source.seconds])];
    return at + 1;
  }
}

const IMAGE_RE = /!\[([^\]\n]{0,300})\](?:\([^)\n]{0,2000}\)|\[[^\]\n]{0,300}\])/g;
const LINK_RE = /\[([^[\]\n]{0,500})\]\(([^()\n]{0,2000})\)/g;
/** An address with a scheme, or one a renderer would link by itself. */
const ADDRESS_RE = /(?:\b[a-z][a-z0-9+.-]{0,20}:\/\/|\bwww\.|(?<=[(<\s="'`]|^)\/\/)[^\s<>"'`)\]]+/gim;
export const LEFT_OUT = "(link left out)";

/** Text with no image, no link and no address in it; the words of a link stay. */
export function withoutLinks(text: string): string {
  let out = text.replace(IMAGE_RE, "$1");
  // Taking one link away can leave another around it.
  for (let i = 0; i < 4; i++) {
    const next = out.replace(LINK_RE, (_all, label: string) => (/^\d{1,5}(@[\d:]+)?$/.test(label) ? `[${label}]` : label));
    if (next === out) break;
    out = next;
  }
  // Whatever is still shaped like a link, or defines one, no longer is.
  return out.replace(ADDRESS_RE, LEFT_OUT).replace(/\]\(/g, "] (").replace(/\]:/g, "] :");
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
  const text = (part: ChatTextPart): ChatTextPart => ({
    type: "text",
    text: withoutLinks(part.text).replace(CHAT_CITATION_RE, (_all, refs: string) => refs.split(",").map(number).join("")),
  });
  return [...parts.map((part) => (part.type === "text" ? text(part) : part)), ...cited];
}

/** An earlier answer's text for the model: its numbers mean nothing in the next one. */
export function withoutCitations(text: string): string {
  return text.replace(CHAT_CITATION_RE, "");
}
