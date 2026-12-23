// What the chat may look at (keeper-chat design §3, KH-2). Every call is made
// as the member and decided when it runs, by pages-worker's access function:
// the run keeps who the member is and nothing about what they may open. A page
// they cannot open reads as one that does not exist, and a search or a list
// says nothing of what it left out.
//
// What comes back is bounded, inside <keeper-data> tags the text cannot close,
// and numbered for citing (sources.ts).

import type { ChatProposalPart, ChatScope } from "@saas/contracts/chat";
import type { Uuid } from "@saas/db/ids";
import { neutralize } from "../ask/compose.js";
import type { AudioStore } from "../audio/store.js";
import type { ActorContext } from "../authz.js";
import type { PagesCallResult } from "../pages-client.js";
import type { ChatToolDefinition } from "./model.js";
import type { Sources } from "./sources.js";

/** The most text one call gives the model, in characters. */
export const RESULT_MAX = 40_000;

export interface ToolContext {
  pages: Fetcher;
  db: D1Database;
  orgId: Uuid;
  orgPublicId: string;
  actor: ActorContext;
  requestId: string;
  scope: ChatScope;
  sources: Sources;
  /** KY-2: where slides are read from; null where there is none. */
  store: AudioStore | null;
  /** The question being answered, in the member's own words. */
  question: string;
  /** KH-4: what the answer has proposed so far; a tool adds to it. */
  proposals: ChatProposalPart[];
}

export interface ToolResult {
  ok: boolean;
  /** For the model. */
  content: string;
  /** What the member sees it looked at, once that is known. */
  label?: string;
  /** KY-2: pictures that come with it, each under a line of ours. */
  pictures?: Array<{ label: string; bytes: Uint8Array }>;
}

/**
 * The most bytes of pictures one step's results hold: they are kept with the
 * step, as base64, in one value of at most 2 MB.
 */
export const STEP_PICTURES_BYTES = 1_200_000;

export interface Tool {
  definition: ChatToolDefinition;
  /** Requests to pages-worker a call makes at most. */
  requests: number;
  /** What the member sees while it runs. */
  label(input: Record<string, unknown>): string;
  run(ctx: ToolContext, input: Record<string, unknown>): Promise<ToolResult>;
}

export const FAILED: ToolResult = { ok: false, content: "This could not be read just now. Try once more, or say that it could not be read." };
export const refused = (content: string): ToolResult => ({ ok: false, content });

/** pages-worker's refusal as the model hears it: closed, missing and in another workspace are one answer. */
export function pagesFailure(result: Extract<PagesCallResult<unknown>, { ok: false }>, what: string): ToolResult {
  return result.status === 404 ? refused(`No such ${what}, or the member cannot open it.`) : FAILED;
}

/** Text others wrote: it opens and closes no tag, and offers no citation. */
export const plain = (text: string): string => neutralize(text).replace(/\[(?=\s{0,3}\d{1,5}[\s,@\]])/g, "(");
export const line = (text: string, max = 300): string => {
  const one = plain(text.replace(/\s+/g, " ").trim());
  return one.length > max ? `${one.slice(0, max)}…` : one;
};

/** `body` is already plain; only our own numbers are in brackets in it. */
export function asData(attributes: Record<string, string | number>, body: string): string {
  const attrs = Object.entries(attributes).map(([k, v]) => ` ${k}="${line(String(v)).replace(/"/g, "'")}"`).join("");
  return `<keeper-data${attrs}>\n${body}\n</keeper-data>`;
}

/** Part `part` of a long text, cut between lines where it can be. */
export function partOf(text: string, part: number, max = RESULT_MAX): { text: string; parts: number } {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const at = rest.lastIndexOf("\n", max);
    const cut = at > max / 2 ? at + 1 : max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return { text: parts[part - 1] ?? "", parts: parts.length };
}

/** As `partOf`, from the end: part 1 is the last of the text, in its own order. Lines, so that none is cut. */
export function partFromEnd(lines: readonly string[], part: number, max = RESULT_MAX): { text: string; parts: number } {
  const parts: string[][] = [[]];
  let size = 0;
  for (const text of [...lines].reverse()) {
    if (size + text.length + 1 > max && size > 0) {
      parts.push([]);
      size = 0;
    }
    parts[parts.length - 1]!.unshift(text);
    size += text.length + 1;
  }
  return { text: (parts[part - 1] ?? []).join("\n"), parts: parts.length };
}

export function readPart(input: Record<string, unknown>): number | null {
  const part = input.part ?? 1;
  return typeof part === "number" && Number.isInteger(part) && part >= 1 ? part : null;
}
