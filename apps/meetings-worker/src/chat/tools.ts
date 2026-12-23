// What the chat may look at (KH-1; the rest of design §3 is KH-2). Each call is
// made as the member and decided by pages-worker when it runs: nothing about
// access is kept in the conversation. What comes back is bounded and marked as
// data.

import type { ActorContext } from "../authz.js";
import { renderSafeMarkdown } from "../enhance/markdown-guard.js";
import { getPageContent } from "../pages-client.js";
import type { ChatToolDefinition } from "./model.js";

/** The most of a page one call reads, in characters. */
export const READ_PAGE_MAX = 40_000;

export interface ToolContext {
  pages: Fetcher;
  db: D1Database;
  orgPublicId: string;
  actor: ActorContext;
  requestId: string;
}

export interface ToolResult {
  ok: boolean;
  /** For the model. */
  content: string;
}

interface Tool {
  definition: ChatToolDefinition;
  /** What the member sees while it runs. */
  label(input: Record<string, unknown>): string;
  run(ctx: ToolContext, input: Record<string, unknown>): Promise<ToolResult>;
}

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
const NOT_FOUND: ToolResult = { ok: false, content: "No such page, or the member cannot open it." };
const FAILED: ToolResult = { ok: false, content: "This could not be read just now." };

/** Text others wrote, inside tags it cannot close. */
export function asData(attributes: Record<string, string>, text: string): string {
  const attrs = Object.entries(attributes).map(([k, v]) => ` ${k}="${v.replace(/[<>"&]/g, " ")}"`).join("");
  return `<keeper-data${attrs}>\n${text.replace(/<(\/?)keeper-data/gi, "<$1keeper_data")}\n</keeper-data>`;
}

const readPage: Tool = {
  definition: {
    name: "read_page",
    description: "Read one page as Markdown, by its id (pg_…). A long page comes in parts: ask for the next with `part`.",
    input_schema: {
      type: "object",
      properties: { page_id: { type: "string" }, part: { type: "integer", description: "1 for the start of the page" } },
      required: ["page_id"],
      additionalProperties: false,
    },
  },
  label: () => "Reading a page",
  async run(ctx, input) {
    const id = input.page_id;
    if (typeof id !== "string" || !PAGE_ID_RE.test(id)) return { ok: false, content: "page_id must be an id like pg_…" };
    const part = input.part === undefined ? 1 : input.part;
    if (typeof part !== "number" || !Number.isInteger(part) || part < 1) return { ok: false, content: "part must be 1 or more" };
    const read = await getPageContent(ctx.pages, ctx.orgPublicId, id, ctx.actor, ctx.requestId);
    if (!read.ok) return read.status === 404 ? NOT_FOUND : FAILED;
    let markdown: string;
    try {
      markdown = renderSafeMarkdown(read.value.blocks, { includeBlockIds: false });
    } catch {
      return FAILED;
    }
    const parts = Math.max(1, Math.ceil(markdown.length / READ_PAGE_MAX));
    if (part > parts) return { ok: false, content: `The page has ${parts} part${parts === 1 ? "" : "s"}.` };
    const text = markdown.slice((part - 1) * READ_PAGE_MAX, part * READ_PAGE_MAX);
    return { ok: true, content: asData({ page: id, part: `${part} of ${parts}` }, text || "(The page is empty.)") };
  },
};

const TOOLS: readonly Tool[] = [readPage];

export const CHAT_TOOLS: ChatToolDefinition[] = TOOLS.map((tool) => tool.definition);

export function toolLabel(name: string, input: unknown): string {
  const tool = TOOLS.find((t) => t.definition.name === name);
  return tool ? tool.label(asInput(input)) : "Looking";
}

function asInput(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

export async function runTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.definition.name === name);
  if (!tool) return { ok: false, content: `There is no tool called ${name.slice(0, 60)}.` };
  try {
    return await tool.run(ctx, asInput(input));
  } catch {
    return FAILED;
  }
}
