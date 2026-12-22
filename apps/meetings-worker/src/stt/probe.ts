// KV-1's probe: TEMPORARY, stage only, removed by the next task (KV-2).
//
// `PUT …/meetings/{id}/audio/{seq}?probe=<json>` sends the body to a speech
// model and answers what the model said, unparsed. Nothing is stored. It needs
// `MEETINGS_STT_PROBE=on` and `ENVIRONMENT=stage`, and a caller who may write
// the meeting; the edge counts it with audio uploads.

import type { Env } from "../env.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import { runNova } from "./nova.js";
import { toBase64, WHISPER_MODEL } from "./workers-ai.js";

export const PROBE_MAX_BYTES = 48 * 1024 * 1024;

/** The Nova options the probe may set. */
const OPTIONS: ReadonlySet<string> = new Set([
  "language",
  "detect_language",
  "diarize",
  "keyterm",
  "multichannel",
  "channels",
  "encoding",
  "smart_format",
  "punctuate",
  "utterances",
]);

export function probeEnabled(env: Env): boolean {
  return env.ENVIRONMENT === "stage" && env.MEETINGS_STT_PROBE === "on";
}

export async function runProbe(
  env: Env,
  rawProbe: string,
  audio: Uint8Array,
  contentType: string,
  requestId: string,
): Promise<Response> {
  let probe: { model?: unknown; options?: unknown };
  try {
    probe = JSON.parse(rawProbe) as typeof probe;
  } catch {
    return validationError(requestId, { probe: ["Must be JSON"] });
  }
  const options = Object.fromEntries(Object.entries(Object(probe?.options)).filter(([key]) => OPTIONS.has(key)));
  if (!env.AI) return errorResponse("internal_error", "No AI binding", 503, requestId);
  const started = Date.now();
  try {
    const output =
      probe?.model === "whisper"
        ? await env.AI.run(WHISPER_MODEL, {
            audio: toBase64(audio),
            task: "transcribe",
            ...(typeof options.language === "string" ? { language: options.language } : {}),
          })
        : await runNova(env.AI, audio, contentType, options);
    return successResponse({ ms: Date.now() - started, bytes: audio.byteLength, output }, requestId);
  } catch (error) {
    // The caller sent the audio, so the provider's reason tells them nothing new.
    const reason = error instanceof Error ? error.message.slice(0, 400) : "unknown";
    return successResponse({ ms: Date.now() - started, bytes: audio.byteLength, error: reason }, requestId);
  }
}
