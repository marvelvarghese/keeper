// Speech-to-text (design §4). One interface; the implementation is chosen by
// `MEETINGS_STT_PROVIDER` per environment. KG-3 ships Workers AI Whisper and
// a fake for tests; a streaming vendor arrives with the live transcript (KG2).

import type { TimedWord } from "@saas/contracts/meetings-activity";
import type { Env } from "../env.js";
import { createFakeTranscriber } from "./fake.js";
import { createNovaTranscriber } from "./nova.js";
import type { StreamOptions, TranscriberStream } from "./stream.js";
import { createWorkersAiTranscriber } from "./workers-ai.js";

export interface TranscribedSegment {
  /** Milliseconds from the start of this audio (not of the meeting). */
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
  /** KV-2: the segment's words with their times, when the provider gives them. */
  words?: TimedWord[];
}

export interface TranscriptionResult {
  segments: TranscribedSegment[];
  /** The language the provider heard, when it says. */
  language?: string;
}

export interface TranscribeOptions {
  /** BCP 47; absent means let the provider detect it. */
  language?: string;
  /** The chunk's media type, e.g. `audio/webm`. */
  contentType: string;
  /** KV-1: names and terms to spell as given, for providers that take them. */
  keyterms?: readonly string[];
  /** KV-1: tell the speakers of this one request apart, for providers that can. */
  diarize?: boolean;
}

export interface Transcriber {
  transcribe(audio: ArrayBuffer, opts: TranscribeOptions): Promise<TranscriptionResult>;
  /** KG-6: a live stream of PCM16LE mono audio, for providers that have one (./stream.ts). */
  stream?(opts: StreamOptions): Promise<TranscriberStream>;
}

/**
 * The slice of the Workers AI binding this worker calls. The third argument
 * is the binding's `AiOptions`; `{ websocket: true }` answers a `Response`
 * carrying the provider's WebSocket (KG-6, ./workers-ai-stream.ts).
 */
export interface AiBinding {
  run(model: string, inputs: Record<string, unknown>, options?: Record<string, unknown>): Promise<unknown>;
}

export const DEFAULT_STT_PROVIDER = "workers-ai";

/**
 * The transcriber for this environment, or null when none can run (no AI
 * binding, or a provider this build does not know). Null leaves chunks
 * pending: the sweeper retries them, and a meeting whose chunks never
 * transcribe fails after 30 minutes.
 */
export function resolveTranscriber(env: Env): Transcriber | null {
  if (env.TRANSCRIBER) return env.TRANSCRIBER;
  const provider = env.MEETINGS_STT_PROVIDER ?? DEFAULT_STT_PROVIDER;
  if (provider === "workers-ai") return env.AI ? createWorkersAiTranscriber(env.AI) : null;
  if (provider === "nova-3") return env.AI ? createNovaTranscriber(env.AI) : null;
  // The fake writes made-up text: never where a member could read it.
  if (provider === "fake" && env.ENVIRONMENT !== "stage" && env.ENVIRONMENT !== "prod") {
    return createFakeTranscriber();
  }
  return null;
}
