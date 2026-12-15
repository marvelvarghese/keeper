import type { Transcriber } from "./transcriber.js";

/**
 * A transcriber for tests and local runs: it reads the "audio" as UTF-8 text
 * and answers one segment per `|`-separated part, each a second long. An
 * upload of `hello|world` transcribes to `hello` (0–1000 ms) and `world`
 * (1000–2000 ms). Empty audio has no segments.
 */
export function createFakeTranscriber(): Transcriber & { calls: number } {
  const fake = {
    calls: 0,
    transcribe(audio: ArrayBuffer, opts: { language?: string }) {
      fake.calls += 1;
      const text = new TextDecoder().decode(audio).trim();
      const parts = text.length === 0 ? [] : text.split("|");
      return Promise.resolve({
        segments: parts.map((part, index) => ({ startMs: index * 1000, endMs: (index + 1) * 1000, text: part.trim() })),
        language: opts.language ?? "en",
      });
    },
  };
  return fake;
}
