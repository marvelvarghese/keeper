// KV-1's probe: TEMPORARY, stage only, removed by the next task (KV-2).
//
// `PUT …/meetings/{id}/audio/{seq}?probe=<json>` sends the body to a speech
// model and answers what the model said, unparsed. Nothing is stored. It needs
// `ENVIRONMENT=stage`, a caller who may write the meeting, and that meeting's
// workspace to be the one `MEETINGS_STT_PROBE` names: stage has open sign-up,
// and Nova is billed by the minute.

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

export function probeEnabled(env: Env, orgPublicId: string): boolean {
  return env.ENVIRONMENT === "stage" && !!env.MEETINGS_STT_PROBE && env.MEETINGS_STT_PROBE === orgPublicId;
}

/** `readSmall` buffers a body up to an ordinary chunk's size: Whisper takes base64. Nova gets the stream. */
export async function runProbe(
  env: Env,
  rawProbe: string,
  request: Request,
  contentType: string,
  requestId: string,
  readSmall: () => Promise<Uint8Array | string>,
): Promise<Response> {
  let probe: { model?: unknown; options?: unknown };
  try {
    probe = JSON.parse(rawProbe) as typeof probe;
  } catch {
    return validationError(requestId, { probe: ["Must be JSON"] });
  }
  const options = Object.fromEntries(Object.entries(Object(probe?.options)).filter(([key]) => OPTIONS.has(key)));
  if (!env.AI) return errorResponse("internal_error", "No AI binding", 503, requestId);
  const bytes = Number(request.headers.get("content-length"));
  if (!request.body || !(bytes > 0 && bytes <= PROBE_MAX_BYTES)) {
    return validationError(requestId, { "content-length": [`Must be from 1 to ${PROBE_MAX_BYTES}`] });
  }
  const started = Date.now();
  try {
    let output: unknown;
    if (probe?.model === "whisper") {
      const audio = await readSmall();
      if (typeof audio === "string") return validationError(requestId, { body: [audio] });
      const language = typeof options.language === "string" ? { language: options.language } : {};
      output = await env.AI.run(WHISPER_MODEL, { audio: toBase64(audio), task: "transcribe", ...language });
    } else {
      output = await runNova(env.AI, request.body, contentType, options);
    }
    return successResponse({ ms: Date.now() - started, bytes, output }, requestId);
  } catch (error) {
    // The caller sent the audio, so the provider's reason tells them nothing new.
    const reason = error instanceof Error ? error.message.slice(0, 400) : "unknown";
    return successResponse({ ms: Date.now() - started, bytes, error: reason }, requestId);
  }
}
