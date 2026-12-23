// The chat panel's rules (keeper-chat KH-3), without React, so the tests can
// run them.

import { appendChatText, type ChatLiveServerMessage, type ChatPart, type ChatRunError, type ChatScope, type ChatSourcePart, type ChatToolPart, type PublicChatMessage } from "@saas/contracts/chat";
import { blockHash } from "@/lib/use-inbox";
import { pagePath } from "@/lib/routes";

/** The messages after one event of the conversation's socket. */
export function applyLive(messages: readonly PublicChatMessage[], event: ChatLiveServerMessage): PublicChatMessage[] {
  if (event.type === "idle") return [...messages];
  if (event.type === "message") {
    const at = messages.findIndex((m) => m.id === event.message.id);
    return at < 0 ? [...messages, event.message] : messages.map((m, i) => (i === at ? event.message : m));
  }
  return messages.map((m) => (m.id === event.messageId && m.status === "running" ? { ...m, parts: appendChatText(m.parts, event.text) } : m));
}

export function isRunning(messages: readonly PublicChatMessage[]): boolean {
  return messages[messages.length - 1]?.status === "running";
}

export function textOf(message: PublicChatMessage): string {
  return message.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");
}

/** Where it looked. What it proposed (KH-4) is shown as what it is. */
export const toolsOf = (parts: readonly ChatPart[]): ChatToolPart[] => parts.filter((p): p is ChatToolPart => p.type === "tool" && !(p.name.startsWith("propose_") && p.status === "done"));
export const sourcesOf = (parts: readonly ChatPart[]): ChatSourcePart[] => parts.filter((p) => p.type === "source");

/** Where a source opens: its page, at the block it was found in or the moment it was said. */
export function sourceHref(slug: string, source: ChatSourcePart): string {
  return pagePath(slug, source.pageId) + sourceHash(source);
}

export function sourceHash(source: ChatSourcePart): string {
  if (source.ms !== undefined) {
    const seconds = Math.floor(source.ms / 1000);
    return `#t=${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  }
  return blockHash(source.blockId ?? "", false);
}

export function sourceTitle(source: ChatSourcePart): string {
  const title = source.title || (source.kind === "meeting" ? "Untitled meeting" : "Untitled");
  return source.ms === undefined ? title : `${title}, ${sourceHash(source).slice(3)}`;
}

/** What a conversation asks over when nobody chose: the page on screen, or everything. */
export function defaultScope(pageId: string | null): ChatScope {
  return pageId && /^pg_[0-9a-f]{32}$/.test(pageId) ? { kind: "page", pageId } : { kind: "all" };
}

export function sameScope(a: ChatScope, b: ChatScope): boolean {
  if (a.kind === "page") return b.kind === "page" && a.pageId === b.pageId;
  if (a.kind === "teamspace") return b.kind === "teamspace" && a.teamspaceId === b.teamspaceId;
  return b.kind === "all";
}

/** `live`: the page asked about is of a meeting being recorded (KH-6). */
export function suggestions(scope: ChatScope, live = false): string[] {
  if (scope.kind === "page" && live) return ["What did I miss?", "What has been decided so far?", "What is still open from last time?"];
  if (scope.kind === "page") return ["Summarize this page", "What is still open on this page?", "What else do we have about this?"];
  return ["What did we decide in this week's meetings?", "Which of my tasks are due soon?", "What changed in the last few days?"];
}

/** KW-4: the workspace's own choice, in Settings. */
export const CHAT_OFF = "Your workspace has turned AI questions off.";

/** Why a question was not taken. */
export function sendFailure(err: unknown): string {
  const { code, status } = (err ?? {}) as { code?: unknown; status?: unknown };
  if (code === "llm_not_configured") return "Chat isn't set up for this workspace yet.";
  if (code === "turned_off_by_workspace") return CHAT_OFF;
  if (code === "rate_limited" || status === 429) return "That's a lot of questions at once. Try again in a moment.";
  if (code === "chat_busy") return "The last question is still being answered.";
  if (code === "not_found") return "This chat is no longer here. Start a new one.";
  if (code === "forbidden") return "You can't use chat in this workspace.";
  return "Keeper couldn't send that. Try again.";
}

/** Why an answer ended early, and whether asking again could help. */
export function runFailure(error: ChatRunError | null): { text: string; retry: boolean } {
  switch (error) {
    case "refusal":
      return { text: "Keeper can't answer that one.", retry: false };
    case "output_too_long":
      return { text: "The answer got too long and stops here.", retry: false };
    case "rate_limited":
      return { text: "Too many questions are being answered right now.", retry: true };
    case "auth_failed":
      return { text: "Chat isn't set up right for this workspace.", retry: false };
    default:
      return { text: "Something went wrong with this answer.", retry: true };
  }
}
