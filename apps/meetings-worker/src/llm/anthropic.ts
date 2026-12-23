// Enhance through the Anthropic API (KG-C), with the official TypeScript SDK.
//
// - Streamed, then `finalMessage()`: the input (a long transcript) and the
//   output can both be long, and a stream does not time out the way one long
//   request can.
// - Server-side refusal fallback (`fallbacks: "default"`, beta
//   `server-side-fallback-2026-07-01`): if the model declines, the API runs
//   the same request on a fallback model inside the same call. A
//   `stop_reason` of `refusal` on the final message means the whole chain
//   declined.
// - No `thinking` (adaptive by default on this model; disabling it or a
//   budget is a 400), no sampling parameters, no assistant prefill. Effort is
//   `medium`.
// - The system prompt is two blocks: the fixed rules, cached, then the
//   template (KG-8); the meeting is the user message.

import Anthropic from "@anthropic-ai/sdk";
import { toBase64 } from "../stt/workers-ai.js";
import { NotesModelError, type NotesImage, type NotesModel, type NotesModelInput, type NotesModelOutput } from "./model.js";

/** The longest notes the model may write, in tokens. */
export const NOTES_MAX_TOKENS = 16_000;

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** The slice of the SDK client this module calls; tests pass their own. */
export type AnthropicClient = Pick<Anthropic, "beta">;

export interface AnthropicNotesModelOptions {
  apiKey: string;
  model: string;
  /** Test seam: replaces the client built from `apiKey`. */
  client?: AnthropicClient;
}

function usageOf(message: Anthropic.Beta.BetaMessage): { model: string; inputTokens: number; outputTokens: number } {
  const usage = message.usage;
  return {
    model: message.model,
    // Cache reads and writes are input too: all of it is metered.
    inputTokens:
      (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
  };
}

/** Turn the final message into notes, or the run's error. Reads `stop_reason` before any content. */
export function notesFromMessage(message: Anthropic.Beta.BetaMessage): NotesModelOutput {
  const usage = usageOf(message);
  if (message.stop_reason === "refusal") {
    const category = message.stop_details?.category ?? null;
    throw new NotesModelError("refusal", "The model declined to write these notes", category, usage);
  }
  if (message.stop_reason === "max_tokens") {
    throw new NotesModelError("output_too_long", "The notes did not fit the output limit", null, usage);
  }
  let markdown = "";
  for (const block of message.content) {
    if (block.type === "text") markdown += block.text;
  }
  markdown = markdown.trim();
  if (markdown.length === 0) {
    throw new NotesModelError("empty_output", "The model wrote no notes", null, usage);
  }
  return { markdown, ...usage };
}

/** The images first, each under its name, then the meeting that refers to them. */
function withImages(images: readonly NotesImage[], user: string): Anthropic.Beta.BetaContentBlockParam[] {
  return [
    ...images.flatMap((image): Anthropic.Beta.BetaContentBlockParam[] => [
      { type: "text", text: `${image.label}, ${image.from ?? "from the member's notes"}:` },
      { type: "image", source: { type: "base64", media_type: image.mediaType, data: toBase64(image.bytes) } },
    ]),
    { type: "text", text: user },
  ];
}

export function createAnthropicNotesModel(options: AnthropicNotesModelOptions): NotesModel {
  const client: AnthropicClient = options.client ?? new Anthropic({ apiKey: options.apiKey });
  return {
    model: options.model,
    async write(input: NotesModelInput): Promise<NotesModelOutput> {
      // A picture the API will not take (its dimensions, a damaged file) is a
      // 400 for the whole request: then without the slides, which are the most
      // and the least of them, and then without any.
      const images = input.images ?? [];
      const own = images.filter((image) => !image.slide);
      const tries = [images, ...(own.length < images.length ? [own] : []), ...(own.length > 0 ? [[]] : [])];
      for (const [i, some] of tries.entries()) {
        try {
          const output = await ask({ system: input.system, template: input.template, user: input.user, ...(some.length > 0 ? { images: some } : {}) });
          return some.length < images.length && own.length < images.length ? { ...output, withoutSlides: true } : output;
        } catch (err) {
          if (!(err instanceof NotesModelError && err.detail === "400" && i < tries.length - 1)) throw err;
        }
      }
      throw new NotesModelError("provider_error", "The model provider failed");
    },
  };

  async function ask(input: NotesModelInput): Promise<NotesModelOutput> {
      let message: Anthropic.Beta.BetaMessage;
      try {
        const stream = client.beta.messages.stream({
          model: options.model,
          max_tokens: NOTES_MAX_TOKENS,
          betas: [FALLBACK_BETA],
          fallbacks: "default",
          output_config: { effort: "medium" },
          // The fixed rules are the cached prefix; the template follows them,
          // so a change of template does not cost the cache (KG-8).
          system: [
            { type: "text", text: input.system, cache_control: { type: "ephemeral" } },
            ...(input.template ? [{ type: "text" as const, text: input.template }] : []),
          ],
          messages: [{ role: "user", content: input.images?.length ? withImages(input.images, input.user) : input.user }],
        });
        message = await stream.finalMessage();
      } catch (err) {
        // Most specific first. The SDK has already retried what retrying helps.
        if (err instanceof Anthropic.RateLimitError) {
          throw new NotesModelError("rate_limited", "The model provider is rate limiting this key");
        }
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
          throw new NotesModelError("auth_failed", "The model provider rejected MEETINGS_LLM_API_KEY");
        }
        if (err instanceof Anthropic.APIError) {
          const status = typeof err.status === "number" ? String(err.status) : null;
          throw new NotesModelError("provider_error", "The model provider failed", status);
        }
        throw new NotesModelError("provider_error", "The model provider could not be reached");
      }
      return notesFromMessage(message);
  }
}
