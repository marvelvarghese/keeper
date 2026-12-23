// The chat's tools by name (keeper-chat design §3). What each may do is in
// tool.ts and the files beside it.

import { withoutAddresses } from "@saas/blocks/unlinked";
import type { ChatToolDefinition } from "./model.js";
import { FAILED, line, refused, type Tool, type ToolContext, type ToolResult } from "./tool.js";
import { listDatabases, queryDatabase } from "./tools-databases.js";
import { lookAtSlides, readTranscriptPart, searchMeetings } from "./tools-meetings.js";
import { proposeAppend, proposePage, proposeReplace, proposeRowChanges, proposeRows } from "./tools-propose.js";
import { readPageTool, searchPagesTool } from "./tools-pages.js";

const TOOLS: readonly Tool[] = [searchPagesTool, readPageTool, listDatabases, queryDatabase, searchMeetings, readTranscriptPart, lookAtSlides, proposeAppend, proposeReplace, proposePage, proposeRows, proposeRowChanges];

export const CHAT_TOOLS: ChatToolDefinition[] = TOOLS.map((tool) => tool.definition);

const byName = (name: string): Tool | undefined => TOOLS.find((tool) => tool.definition.name === name);

function asInput(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
}

export function toolLabel(name: string, input: unknown): string {
  return shownLabel(byName(name)?.label(asInput(input)) ?? "Looking");
}

/** A label is plain text to the member; it names no address either. */
export function shownLabel(label: string): string {
  return withoutAddresses(label).slice(0, 120);
}

/** Requests to pages-worker the call may make; a step has a few to share. */
export function toolRequests(name: string): number {
  return byName(name)?.requests ?? 0;
}

export async function runTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolResult> {
  const tool = byName(name);
  if (!tool) return refused(`There is no tool called ${line(name, 60)}.`);
  try {
    return await tool.run(ctx, asInput(input));
  } catch {
    return FAILED;
  }
}
