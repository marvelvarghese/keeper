// The live provider (KG-6, design §3–4). Which one the `MeetingSession`
// Durable Object uses is `MEETINGS_LIVE_PROVIDER`:
//
//   whisper-window      (default) the session cuts the PCM into windows of
//                       4–6 s and sends each, as WAV, to the batch transcriber
//                       (Workers AI Whisper). No vendor, no secret; the text
//                       trails speech by a window plus Whisper's latency.
//   workers-ai-stream   Workers AI Deepgram Flux over the binding's WebSocket
//                       (`ai.run(model, inputs, { websocket: true })`), through
//                       the Transcriber's optional `stream()`. No vendor
//                       account and no secret either — it is billed as Workers
//                       AI — but unverified until deployed, so it is off by
//                       default. A session whose stream fails falls back to
//                       whisper-window for the rest of it.

import type { Env } from "../env.js";
import { resolveTranscriber, type Transcriber } from "./transcriber.js";
import { createWorkersAiStreamTranscriber } from "./workers-ai-stream.js";

/** A stretch of text from a stream, in ms from the start of that stream. */
export interface StreamSegment {
  startMs: number;
  endMs: number;
  text: string;
  /** False: may still change (an interim). True: the provider will not revise it. */
  final: boolean;
}

export interface StreamOptions {
  /** Of the PCM16LE mono audio `send` takes. */
  sampleRate: number;
  /** BCP 47; absent means the provider's default. */
  language?: string;
  onSegment(segment: StreamSegment): void;
  /** The stream failed or closed unasked; nothing more will arrive. `detail` says why, when known. */
  onError(detail?: string): void;
}

export interface TranscriberStream {
  /** PCM16LE mono samples at `sampleRate`. */
  send(pcm: ArrayBuffer): void;
  /** No more audio: wait (bounded) for the last finals, then close. */
  finish(): Promise<void>;
}

export const LIVE_PROVIDERS = ["whisper-window", "workers-ai-stream"] as const;
export type LiveProviderName = (typeof LIVE_PROVIDERS)[number];
export const DEFAULT_LIVE_PROVIDER: LiveProviderName = "whisper-window";

export type LiveProvider =
  | { kind: "window"; transcriber: Transcriber }
  | { kind: "stream"; transcriber: Transcriber & Required<Pick<Transcriber, "stream">>; fallback: Transcriber | null };

function hasStream(transcriber: Transcriber): transcriber is Transcriber & Required<Pick<Transcriber, "stream">> {
  return typeof transcriber.stream === "function";
}

/**
 * The live provider for this environment, or null when none can run (no
 * transcriber at all): the session then holds the socket and stores nothing,
 * and the batch chunks make the transcript.
 */
export function resolveLiveProvider(env: Env): LiveProvider | null {
  const window = resolveTranscriber(env);
  if ((env.MEETINGS_LIVE_PROVIDER ?? DEFAULT_LIVE_PROVIDER) === "workers-ai-stream") {
    const streaming = env.TRANSCRIBER ?? (env.AI ? createWorkersAiStreamTranscriber(env.AI) : null);
    if (streaming && hasStream(streaming)) return { kind: "stream", transcriber: streaming, fallback: window };
  }
  return window ? { kind: "window", transcriber: window } : null;
}
