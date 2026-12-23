// The chat's turns through the Anthropic API, as Enhance's calls are made
// (src/llm/anthropic.ts): streamed, adaptive thinking left on, the server-side
// refusal fallback, the fixed rules cached. The conversation's own prefix is
// cached too, so a step pays for what the last one added.

import Anthropic from "@anthropic-ai/sdk";
import { ChatModelError, type ChatModel, type ChatTurnInput, type ChatTurnOutput, type ChatUsage } from "./model.js";

/** The longest turn, in tokens, thinking included. */
export const CHAT_MAX_TOKENS = 16_000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

type Client = Pick<Anthropic, "beta">;

function usageOf(message: Anthropic.Beta.BetaMessage): ChatUsage {
  const usage = message.usage;
  return {
    model: message.model,
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
  };
}

export function turnFromMessage(message: Anthropic.Beta.BetaMessage): ChatTurnOutput {
  const usage = usageOf(message);
  switch (message.stop_reason) {
    case "end_turn":
    case "stop_sequence":
      return { content: message.content, wantsTools: false, usage };
    case "tool_use":
      return { content: message.content, wantsTools: true, usage };
    case "refusal":
      throw new ChatModelError("refusal", "The model declined", usage);
    case "max_tokens":
    case "model_context_window_exceeded":
      throw new ChatModelError("output_too_long", "The answer did not fit", usage);
    default:
      // A stop this build does not know can leave calls that must not run.
      throw new ChatModelError("provider_error", "The model stopped early", usage);
  }
}

export function createAnthropicChatModel(options: { apiKey: string; model: string; effort?: "medium" | "high"; client?: Client }): ChatModel {
  const client: Client = options.client ?? new Anthropic({ apiKey: options.apiKey });
  return {
    async turn(input: ChatTurnInput): Promise<ChatTurnOutput> {
      // Kept as it grows: a turn that is stopped still used what it used.
      let seen: Anthropic.Beta.BetaMessage | null = null;
      let written = 0;
      try {
        const stream = client.beta.messages.stream(
          {
            model: options.model,
            max_tokens: CHAT_MAX_TOKENS,
            betas: [FALLBACK_BETA],
            fallbacks: "default",
            output_config: { effort: options.effort ?? "medium" },
            cache_control: { type: "ephemeral" },
            system: [
              { type: "text", text: input.system, cache_control: { type: "ephemeral" } },
              { type: "text", text: input.context },
            ],
            tools: input.tools,
            tool_choice: { type: input.mayUseTools ? "auto" : "none" },
            messages: input.messages,
          },
          { signal: input.signal },
        );
        stream.on("streamEvent", (_event, snapshot) => {
          seen = snapshot;
        });
        stream.on("text", (text) => {
          written += text.length;
          input.onText(text);
        });
        return turnFromMessage(await stream.finalMessage());
      } catch (err) {
        if (err instanceof ChatModelError) throw err;
        const partial = seen as Anthropic.Beta.BetaMessage | null;
        const usage = partial ? usageOf(partial) : null;
        if (input.signal.aborted) {
          // The output count comes with the end of the stream: until then, estimated from the text.
          throw new ChatModelError("aborted", "Stopped", usage && { ...usage, outputTokens: Math.max(usage.outputTokens, Math.ceil(written / 4)) });
        }
        if (err instanceof Anthropic.RateLimitError) throw new ChatModelError("rate_limited", "The model provider is rate limiting this key", usage);
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
          throw new ChatModelError("auth_failed", "The model provider rejected MEETINGS_LLM_API_KEY", usage);
        }
        throw new ChatModelError("provider_error", "The model provider failed", usage);
      }
    },
  };
}
