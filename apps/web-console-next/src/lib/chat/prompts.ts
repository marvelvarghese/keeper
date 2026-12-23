// Prompts saved for the chat (keeper-chat KH-5), without React.

import { CHAT_PROMPT_NAME_MAX_LENGTH, CHAT_PROMPTS_MAX, CHAT_TEXT_MAX_LENGTH, type ChatPromptScope, type ChatScope, type PublicChatPrompt } from "@saas/contracts/chat";
import { defaultScope } from "./chat";

/** What a prompt asks over: the page on screen when it is about one and there is one, else everything. */
export function promptScope(prompt: Pick<PublicChatPrompt, "scope">, pageId: string | null): ChatScope {
  return prompt.scope === "page" ? defaultScope(pageId) : { kind: "all" };
}

const KINDS = [
  { kind: "own", label: "Yours" },
  { kind: "workspace", label: "Shared in this workspace" },
  { kind: "builtin", label: "Built in" },
] as const;

/** The groups that have any, the member's own first. */
export function promptGroups(prompts: readonly PublicChatPrompt[]): Array<{ label: string; prompts: PublicChatPrompt[] }> {
  return KINDS.map(({ kind, label }) => ({ label, prompts: prompts.filter((p) => p.kind === kind) })).filter((g) => g.prompts.length > 0);
}

/** The slash menu's group of prompts, and the words that find it. */
export const PROMPT_GROUP = "Ask the chat";
export const PROMPT_ALIASES = ["ask", "chat", "ai", "prompt"];

/** What the slash menu found: the prompts first when their own word was typed, so Enter does not take "Database", found by "tasks". */
export function promptsFirst<T extends { group?: string }>(items: T[], query: string): T[] {
  if (!PROMPT_ALIASES.includes(query.trim().toLowerCase())) return items;
  return [...items.filter((i) => i.group === PROMPT_GROUP), ...items.filter((i) => i.group !== PROMPT_GROUP)];
}

export interface PromptDraft {
  name: string;
  text: string;
  scope: ChatPromptScope;
  shared: boolean;
}

/** A copy to change: the member's own, whoever's it was. */
export function copyOf(prompt: PublicChatPrompt): PromptDraft {
  return { name: `${[...prompt.name].slice(0, CHAT_PROMPT_NAME_MAX_LENGTH - 7).join("")} (copy)`, text: prompt.text, scope: prompt.scope, shared: false };
}

/** What is missing, or null when it can be saved. */
export function draftProblem(draft: PromptDraft): { field: "name" | "text"; message: string } | null {
  if (!draft.name.trim()) return { field: "name", message: "Give it a name." };
  if (!draft.text.trim()) return { field: "text", message: "Write what it should ask." };
  return draft.text.trim().length > CHAT_TEXT_MAX_LENGTH ? { field: "text", message: `Use at most ${CHAT_TEXT_MAX_LENGTH} characters.` } : null;
}

/** Whether the member may change this one; else they can copy it. */
export const mayChange = (prompt: Pick<PublicChatPrompt, "kind">, canShare: boolean): boolean => prompt.kind === "own" || (prompt.kind === "workspace" && canShare);

export function promptFailure(err: unknown, what: "save" | "delete"): string {
  const { code } = (err ?? {}) as { code?: unknown };
  if (code === "prompt_limit_reached") return `You can save ${CHAT_PROMPTS_MAX} prompts. Delete one first.`;
  if (code === "forbidden") return "Only an admin can change the workspace's prompts.";
  if (code === "not_found") return "This prompt is no longer here.";
  return what === "save" ? "Couldn't save the prompt. Try again." : "Couldn't delete the prompt. Try again.";
}
