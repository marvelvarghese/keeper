// The chat's model (KH-1, design §1): one turn of a conversation that may ask
// for tools. The provider, key and model are the notes model's
// (src/llm/model.ts). The loop that runs the turns is
// src/chat/conversation.ts, one alarm each.

import type Anthropic from "@anthropic-ai/sdk";
import type { ChatRunError } from "@saas/contracts/chat";
import type { Env } from "../env.js";
import { DEFAULT_LLM_MODEL, DEFAULT_LLM_PROVIDER } from "../llm/model.js";
import { createAnthropicChatModel } from "./anthropic.js";

export type ChatModelMessage = Anthropic.Beta.BetaMessageParam;
export type ChatModelBlock = Anthropic.Beta.BetaContentBlock;
export type ChatToolDefinition = Anthropic.Beta.BetaTool;

export interface ChatTurnInput {
  /** The fixed rules: the same for every member and question, so they are cached. */
  system: string;
  /** What changes from one conversation to the next: the day, the scope. */
  context: string;
  tools: ChatToolDefinition[];
  messages: ChatModelMessage[];
  /** False on the last turn: it has to answer from what it has. */
  mayUseTools: boolean;
  signal: AbortSignal;
  onText(text: string): void;
}

export interface ChatUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ChatTurnOutput {
  /** As the provider answered: sent back unchanged with the tool results. */
  content: ChatModelBlock[];
  /** True when it wants tools run; otherwise the answer is over. */
  wantsTools: boolean;
  usage: ChatUsage;
}

export interface ChatModel {
  turn(input: ChatTurnInput): Promise<ChatTurnOutput>;
}

/** A turn that failed. `aborted` when its signal stopped it: not the provider's fault. */
export class ChatModelError extends Error {
  constructor(
    readonly code: ChatRunError | "aborted",
    message: string,
    readonly usage: ChatUsage | null = null,
  ) {
    super(message);
    this.name = "ChatModelError";
  }
}

/** The chat's model here, or null when none can run (the caller answers 503 `llm_not_configured`). */
export function resolveChatModel(env: Env): ChatModel | null {
  if (env.CHAT_MODEL) return env.CHAT_MODEL;
  if ((env.MEETINGS_LLM_PROVIDER ?? DEFAULT_LLM_PROVIDER) !== "anthropic" || !env.MEETINGS_LLM_API_KEY) return null;
  return createAnthropicChatModel({ apiKey: env.MEETINGS_LLM_API_KEY, model: env.MEETINGS_LLM_MODEL || DEFAULT_LLM_MODEL });
}
