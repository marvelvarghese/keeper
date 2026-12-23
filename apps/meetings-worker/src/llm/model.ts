// The notes model (design §5). One interface, like the transcriber's; the
// implementation is chosen by `MEETINGS_LLM_PROVIDER` per environment and the
// model by `MEETINGS_LLM_MODEL`. The key is the runtime secret
// `MEETINGS_LLM_API_KEY`, read by name and never logged. KG-4 ships Anthropic
// and a fake for tests.

import type { EnhanceRunError } from "@saas/contracts/meetings";
import type { Env } from "../env.js";
import { createAnthropicNotesModel } from "./anthropic.js";
import { createFakeNotesModel } from "./fake.js";

/** What the model is given: stable instructions, the template, and the meeting as data. */
export interface NotesModelInput {
  /** The fixed rules; the same for every meeting and template, so the provider can cache them. */
  system: string;
  /** The template (KG-8): a second system block after the rules, outside the cached prefix. */
  template: string;
  /** The meeting: title, date, the member's notes and the transcript, inside tags. */
  user: string;
  /** KV-5: the images on the member's page, named as the notes name them. */
  images?: readonly NotesImage[];
}

export interface NotesImage {
  /** `Image 1`, or (KY-2) `Slide 1` */
  label: string;
  /** Where it is from, after its label: the member's notes when absent. */
  from?: string;
  /** KY-2: a slide: left out first when the provider refuses the pictures. */
  slide?: boolean;
  mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
  bytes: Uint8Array;
}

export interface NotesModelOutput {
  /** The notes, Markdown only. */
  markdown: string;
  /** KY-2: it was written without the slides, which the provider refused. */
  withoutSlides?: boolean;
  /** The model that wrote them, as the provider reports it. */
  model: string;
  /** Every input token billed, cache reads and writes included. */
  inputTokens: number;
  outputTokens: number;
}

export interface NotesModel {
  /** The model asked for (recorded on the run before it is called). */
  readonly model: string;
  write(input: NotesModelInput): Promise<NotesModelOutput>;
}

/**
 * A failed write, with the run's error code. Tokens are set when the provider
 * answered (a refusal or a cut-off answer still used them).
 */
export class NotesModelError extends Error {
  constructor(
    readonly code: EnhanceRunError,
    message: string,
    readonly detail: string | null = null,
    readonly usage: { model: string; inputTokens: number; outputTokens: number } | null = null,
  ) {
    super(message);
    this.name = "NotesModelError";
  }

  /** The run's `error`: the code, with a refusal's category when there is one. */
  get runError(): string {
    return this.detail ? `${this.code}:${this.detail}` : this.code;
  }
}

export const DEFAULT_LLM_PROVIDER = "anthropic";
export const DEFAULT_LLM_MODEL = "claude-opus-5-5";

/**
 * The notes model for this environment, or null when none can run: no key
 * for the provider, or a provider this build does not know. The caller
 * answers 503 `llm_not_configured`.
 */
export function resolveNotesModel(env: Env): NotesModel | null {
  if (env.NOTES_MODEL) return env.NOTES_MODEL;
  const provider = env.MEETINGS_LLM_PROVIDER ?? DEFAULT_LLM_PROVIDER;
  const model = env.MEETINGS_LLM_MODEL || DEFAULT_LLM_MODEL;
  if (provider === "anthropic") {
    const apiKey = env.MEETINGS_LLM_API_KEY;
    if (!apiKey) return null;
    return createAnthropicNotesModel({ apiKey, model });
  }
  // The fake writes made-up notes: never where a member could read them.
  if (provider === "fake" && env.ENVIRONMENT !== "stage" && env.ENVIRONMENT !== "prod") {
    return createFakeNotesModel();
  }
  return null;
}
