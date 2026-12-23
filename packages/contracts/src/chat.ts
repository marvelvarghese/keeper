// The chat over a workspace (keeper-chat KH-1, design §1).
//
//   GET    /v1/organizations/{org}/chats                    the member's conversations
//   POST   /v1/organizations/{org}/chats                    { title?, scope? }
//   GET    /v1/organizations/{org}/chats/{chat}             it and its messages
//   PATCH  /v1/organizations/{org}/chats/{chat}             { title?, scope? }
//   DELETE /v1/organizations/{org}/chats/{chat}
//   POST   /v1/organizations/{org}/chats/{chat}/messages    { text, scope?, day? } → 202
//   POST   /v1/organizations/{org}/chats/{chat}/stop
//   GET    /v1/organizations/{org}/chats/{chat}/live        Upgrade: websocket
//   POST   /v1/organizations/{org}/chats/{chat}/messages/{msg}/proposals/{id}/apply   KH-4
//   POST   /v1/organizations/{org}/chats/{chat}/messages/{msg}/proposals/{id}/undo
//
// A conversation is one member's: anyone else, an agent and an API key
// included, gets 404. A question is a request, checked and counted as any
// other; the socket only carries the answer, and is authenticated as the live
// transcript's is (`keeper.v1` and `bearer.<token>` subprotocols).

/** The socket's subprotocol, the live transcript's. */
export { MEETING_LIVE_PROTOCOL as CHAT_LIVE_PROTOCOL } from "./meetings-live.js";

/** The longest question, in characters. */
export const CHAT_TEXT_MAX_LENGTH = 8_000;
export const CHAT_TITLE_MAX_LENGTH = 120;
/** Steps that may use tools in one answer; the turn after the last must answer. */
export const CHAT_MAX_STEPS = 12;
/** Tool calls run in one step. */
export const CHAT_MAX_CALLS_PER_STEP = 3;
/**
 * Requests to pages-worker the calls of one step may make between them. Each
 * is six Worker invocations (its own, the roles and four decisions), and
 * Cloudflare documents 32 an invocation.
 */
export const CHAT_MAX_PAGE_REQUESTS_PER_STEP = 5;

/** KH-7: how much an answer may think: `fast` as the chat always has, `deep` longer, for a question worth waiting for. */
export const CHAT_DEPTHS = ["fast", "deep"] as const;
export type ChatDepth = (typeof CHAT_DEPTHS)[number];

/** What a conversation asks over. */
export type ChatScope =
  | { kind: "all" }
  /** `pg_<32 hex>`: this page first. */
  | { kind: "page"; pageId: string }
  /** `prj_<32 hex>`: the pages of one teamspace. */
  | { kind: "teamspace"; teamspaceId: string };

export type ChatMessageRole = "user" | "assistant";
export type ChatMessageStatus = "running" | "done" | "stopped" | "failed";

/** Why an answer failed. */
export const CHAT_RUN_ERRORS = [
  /** The model declined. */
  "refusal",
  /** The answer reached the output limit; what was written is kept. */
  "output_too_long",
  "rate_limited",
  "auth_failed",
  "provider_error",
  "empty_output",
  /** The run was cut off more than once and given up. */
  "interrupted",
] as const;
export type ChatRunError = (typeof CHAT_RUN_ERRORS)[number];

export interface ChatTextPart {
  type: "text";
  text: string;
}

/** Something the answer looked at, in the order it did. */
export interface ChatToolPart {
  type: "tool";
  id: string;
  name: string;
  /** What it looks for or reads, as the member would say it. */
  label: string;
  status: "running" | "done" | "failed";
}

/**
 * Something the answer cites (KH-2). The text says `[n]`; the server numbers
 * only what a tool handed out in this answer, so `n` always has its part. That
 * is of `[n]` as it stands in the text, outside code: `\[2\]` and `[&#50;]`
 * read as one once parsed and are only words.
 */
export interface ChatSourcePart {
  type: "source";
  n: number;
  kind: "page" | "database" | "row" | "meeting";
  /** The page to open: the meeting's own, for a meeting. */
  pageId: string;
  title: string;
  /** The block it was found in. */
  blockId?: string;
  meetingId?: string;
  /** Where in the recording, in milliseconds. */
  ms?: number;
}

/** One step of a scripted run (never on prod): what the platform was asked to do in one invocation. */
export interface ChatTraceStep {
  step: number;
  ms: number;
  /** Tool calls run. */
  calls: number;
  /** Requests to other Workers this step made itself; each makes more of its own. */
  bindingCalls: number;
  /** The status of each, or the error it threw. */
  results: string[];
  /** What each call gave the model, cut. */
  output: string[];
}

export interface ChatTracePart {
  type: "trace";
  steps: ChatTraceStep[];
}

// ── Proposals (KH-4, design §5) ──────────────────────────────
// A change the answer proposes. Nothing is written until the member applies it:
// a request of theirs, decided as any edit of theirs is. What is shown is what
// is written: the app draws these very blocks and values.

/** Changes one answer may propose. */
export const CHAT_MAX_PROPOSALS = 5;
/** The most text one may hold, in characters. */
export const CHAT_PROPOSAL_MAX_CHARS = 20_000;

/** Words and their look: no link, mention or equation. */
export interface ProposedText {
  type: "text";
  text: string;
  styles: { bold?: true; italic?: true; strike?: true; underline?: true; code?: true };
}
export const PROPOSED_TEXT_BLOCKS = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "callout", "codeBlock"] as const;
/** What a proposal writes to a page: a closed set, none of which leads anywhere, loads anything or tells anyone. */
export type ProposedBlock =
  | {
      type: (typeof PROPOSED_TEXT_BLOCKS)[number];
      id?: string;
      props: { level?: number; checked?: boolean; language?: string; emoji?: string };
      content: ProposedText[];
      children: ProposedBlock[];
    }
  | { type: "divider"; id?: string }
  | { type: "table"; id?: string; content: { type: "tableContent"; headerRows?: number; rows: { cells: ProposedText[][] }[] } };

export interface ProposedColumn {
  /** `prop_…` */
  id: string;
  name: string;
}
interface ProposedPlace {
  /** Set when people outside the workspace could open it as it was proposed. */
  openTo?: { public: boolean; guests: boolean };
}
export type ChatProposalChange = ProposedPlace & ProposedChange;
type ProposedChange =
  | { kind: "append"; pageId: string; title: string; seq: number; blocks: ProposedBlock[] }
  /** The blocks named, one after the other on the page, give way to `blocks`. */
  | { kind: "replace_blocks"; pageId: string; title: string; seq: number; blockIds: string[]; before: ProposedBlock[]; blocks: ProposedBlock[] }
  /** `pageId` is the new page's, chosen here. `parentTitle` null for the top level. */
  | { kind: "create_page"; pageId: string; title: string; parentId: string | null; parentTitle: string | null; teamspaceId: string | null; blocks: ProposedBlock[] }
  /** `shown` are the values as the member reads them, by column. */
  | { kind: "add_rows"; databaseId: string; title: string; columns: ProposedColumn[]; rows: { id: string; title: string; values: Record<string, unknown>; shown: Record<string, string> }[] }
  | {
      kind: "update_rows";
      databaseId: string;
      title: string;
      columns: ProposedColumn[];
      rows: { id: string; title: string; was: Record<string, unknown>; to: Record<string, unknown>; shownWas: Record<string, string>; shownTo: Record<string, string> }[];
    };

export interface ChatProposalPart {
  type: "proposal";
  id: string;
  change: ChatProposalChange;
  state: "open" | "applied" | "undone";
  /** What it changes had changed when it was last applied: it is shown as it is now, to be looked at again. */
  moved?: boolean;
  /** What Undo needs; none when it can no longer be undone from here. */
  undo?: { seq?: number; versionId?: string };
}

/**
 * How applying or undoing went. `changed`: what it is about has changed since,
 * so nothing was written; the proposal is as it would be now. `gone`: what it is
 * about is no longer there, or the member may no longer change it.
 */
export type ChatProposalOutcome = "done" | "changed" | "gone";
export interface ChatProposalResponse {
  outcome: ChatProposalOutcome;
  message: PublicChatMessage;
}

export type ChatPart = ChatTextPart | ChatToolPart | ChatSourcePart | ChatTracePart | ChatProposalPart;

export interface PublicChatMessage {
  /** `msg_<32 hex>` */
  id: string;
  seq: number;
  role: ChatMessageRole;
  parts: ChatPart[];
  status: ChatMessageStatus;
  error: ChatRunError | null;
  tokens: number;
  createdAt: string;
}

export interface PublicChat {
  /** `chat_<32 hex>` */
  id: string;
  title: string;
  scope: ChatScope;
  createdAt: string;
  updatedAt: string;
}

export interface CreateChatRequest {
  title?: string;
  scope?: ChatScope;
}
export interface UpdateChatRequest {
  title?: string;
  scope?: ChatScope;
}
export interface ChatResponse {
  chat: PublicChat;
}
export interface ListChatsResponse {
  chats: PublicChat[];
  nextCursor: string | null;
}
export interface GetChatResponse {
  chat: PublicChat;
  messages: PublicChatMessage[];
}

/**
 * A run written in advance, for the platform probe and for checking the tools
 * where no model key is set. Refused on prod. Its calls run as the member, with
 * the access they have, exactly as the model's would.
 */
export interface ChatScript {
  steps: Array<{ calls: Array<{ tool: string; input: Record<string, unknown> }> }>;
  answer: string;
  /** Pause between the answer's words, to watch it stream. */
  delayMs?: number;
  /** Run every call of a step, past CHAT_MAX_CALLS_PER_STEP: the probe's control. */
  uncapped?: boolean;
}

export interface SendChatMessageRequest {
  text: string;
  /** Changes what the conversation asks over from here on. */
  scope?: ChatScope;
  /** The member's own day, YYYY-MM-DD, for "today" and "last week". UTC's without it. */
  day?: string;
  /** `fast` without it. The workspace's own choice, where it made one, comes first. */
  depth?: ChatDepth;
  script?: ChatScript;
}
/** 202: the question, and the answer that is being written. */
export interface SendChatMessageResponse {
  question: PublicChatMessage;
  answer: PublicChatMessage;
}
/** False when nothing was running. */
export interface StopChatResponse {
  stopped: boolean;
}

// ── Saved prompts (KH-5) ─────────────────────────────────────
//
//   GET    /v1/organizations/{org}/chat-prompts
//   POST   /v1/organizations/{org}/chat-prompts        { name, text, scope?, shared? }
//   PATCH  /v1/organizations/{org}/chat-prompts/{id}   { name?, text?, scope? }
//   DELETE /v1/organizations/{org}/chat-prompts/{id}

export const CHAT_PROMPT_NAME_MAX_LENGTH = 80;
/** A member's own, and the same again for the workspace's. */
export const CHAT_PROMPTS_MAX = 50;

/** What it asks over by itself: the page or meeting on screen, where there is one, or everything. */
export type ChatPromptScope = "page" | "all";

export interface PublicChatPrompt {
  /** `prm_<32 hex>`, or `builtin:<name>`. */
  id: string;
  name: string;
  /** The question it asks. */
  text: string;
  scope: ChatPromptScope;
  /** `own`: this member's, seen by no one else. `workspace`: everyone's here, changed by admins. */
  kind: "builtin" | "own" | "workspace";
}
export interface ListChatPromptsResponse {
  prompts: PublicChatPrompt[];
  /** Whether the member may share one with the workspace, and change those that are. */
  canShare: boolean;
}
export interface CreateChatPromptRequest {
  name: string;
  text: string;
  scope?: ChatPromptScope;
  shared?: boolean;
}
export interface UpdateChatPromptRequest {
  name?: string;
  text?: string;
  scope?: ChatPromptScope;
}
export interface ChatPromptResponse {
  prompt: PublicChatPrompt;
}

export const CHAT_ERROR_CODES = {
  /** 503: no model key in this environment. */
  LLM_NOT_CONFIGURED: "llm_not_configured",
  /** 409: the last question is still being answered. */
  CHAT_BUSY: "chat_busy",
  /** 422: the member, or the workspace, has CHAT_PROMPTS_MAX prompts. */
  PROMPT_LIMIT_REACHED: "prompt_limit_reached",
} as const;

// ── The socket, server to client ─────────────────────────────
// The client sends nothing. A socket opened while an answer runs gets it whole
// so far, then what is added; so one that dropped just opens another.
//
// Text of an answer still `running` is as the model wrote it: a page may have
// told it to write a link, an image or an address. Show it with none of them
// followed, loaded or clickable (`withoutLinks` in @saas/blocks/unlinked). Only
// the final message has been through that, and has its sources.

/** The answer as it stands: replaces what the client has. The last one has a final status. */
export interface ChatLiveMessage {
  type: "message";
  message: PublicChatMessage;
}
/** Text added to the answer's last text part (a new one when the last part is not text). */
export interface ChatLiveText {
  type: "text";
  messageId: string;
  text: string;
}
/** Nothing is running: read the conversation instead. The socket closes. */
export interface ChatLiveIdle {
  type: "idle";
}
export type ChatLiveServerMessage = ChatLiveMessage | ChatLiveText | ChatLiveIdle;

/** The server closes the socket with this once the answer is over. */
export const CHAT_LIVE_CLOSE_DONE = 4000;

const PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;
const PROJECT_ID_RE = /^prj_[0-9a-f]{32}$/;

/** The scope as it came in a request, or null when it is not one. */
export function parseChatScope(value: unknown): ChatScope | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind === "all") return { kind: "all" };
  if (raw.kind === "page" && typeof raw.pageId === "string" && PAGE_ID_RE.test(raw.pageId)) return { kind: "page", pageId: raw.pageId };
  if (raw.kind === "teamspace" && typeof raw.teamspaceId === "string" && PROJECT_ID_RE.test(raw.teamspaceId)) {
    return { kind: "teamspace", teamspaceId: raw.teamspaceId };
  }
  return null;
}

/** A citation as an answer writes it: `[3]`, `[3, 7]`, `[3@12:40]`. */
export const CHAT_CITATION_RE = /\[(\d{1,5}(?:@\d{1,4}(?::\d{2}){1,2})?(?:\s{0,3},\s{0,3}\d{1,5}(?:@\d{1,4}(?::\d{2}){1,2})?){0,20})\]/g;

/** `parts` with text added, as both ends add it. */
export function appendChatText(parts: readonly ChatPart[], text: string): ChatPart[] {
  const last = parts[parts.length - 1];
  if (last?.type === "text") return [...parts.slice(0, -1), { type: "text", text: last.text + text }];
  return [...parts, { type: "text", text }];
}
