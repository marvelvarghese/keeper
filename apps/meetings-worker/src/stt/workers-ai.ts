// Workers AI Whisper (design §4): no vendor, no secret, the audio never leaves
// Cloudflare.
//
// The model's schema (developers.cloudflare.com/workers-ai/models/
// whisper-large-v3-turbo, schema-input.json and schema-output.json, read
// 2026-12-15): input `audio` is base64 of the audio bytes (or
// `{ body, contentType }`), with optional `language`, `task`, `vad_filter`
// and others; output is `{ text, word_count?, vtt?, transcription_info?:
// { language, duration, … }, segments?: [{ start, end, text, words?, … }] }`
// with times in seconds. The docs do not say which containers or codecs the
// model decodes; whether it takes Opus in WebM (what browsers record) is
// unverified — see the runbook.

import type { TimedWord } from "@saas/contracts/meetings-activity";
import type { AiBinding, TranscribedSegment, Transcriber, TranscriptionResult } from "./transcriber.js";

export const WHISPER_MODEL = "@cf/openai/whisper-large-v3-turbo";

/** Base64 of bytes, in slices so a 4 MiB chunk does not blow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  const SLICE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += SLICE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + SLICE));
  }
  return btoa(binary);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A segment's words, each with the space before it that Whisper writes. All or none: a gap would lose text. */
function parseWords(raw: unknown): TimedWord[] {
  if (!Array.isArray(raw)) return [];
  const words: TimedWord[] = [];
  for (const item of raw) {
    const word = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const start = finite(word.start);
    if (start === null || typeof word.word !== "string") return [];
    const startMs = Math.max(0, Math.round(start * 1000));
    words.push({ startMs, endMs: Math.max(startMs, Math.round((finite(word.end) ?? start) * 1000)), text: word.word });
  }
  return words;
}

/** Whisper's answer, read defensively: anything unexpected is dropped, never thrown on. */
export function parseWhisperOutput(output: unknown): TranscriptionResult {
  const record = (output && typeof output === "object" ? output : {}) as Record<string, unknown>;
  const info = (record.transcription_info && typeof record.transcription_info === "object"
    ? record.transcription_info
    : {}) as Record<string, unknown>;
  const language = typeof info.language === "string" && info.language.length > 0 ? info.language : undefined;

  const segments: TranscribedSegment[] = [];
  if (Array.isArray(record.segments)) {
    for (const raw of record.segments) {
      if (!raw || typeof raw !== "object") continue;
      const segment = raw as Record<string, unknown>;
      const start = finite(segment.start);
      const end = finite(segment.end);
      const text = typeof segment.text === "string" ? segment.text.trim() : "";
      if (start === null || text.length === 0) continue;
      const startMs = Math.max(0, Math.round(start * 1000));
      const endMs = Math.max(startMs, Math.round((end ?? start) * 1000));
      const words = parseWords(segment.words);
      segments.push({ startMs, endMs, text, ...(words.length > 0 ? { words } : {}) });
    }
  }
  // No segments but a text: one segment over the whole chunk.
  if (segments.length === 0 && typeof record.text === "string" && record.text.trim().length > 0) {
    const duration = finite(info.duration);
    segments.push({ startMs: 0, endMs: duration !== null ? Math.round(duration * 1000) : 0, text: record.text.trim() });
  }
  return language ? { segments, language } : { segments };
}

/**
 * The most of Whisper's prompt the terms take. The model keeps 224 tokens of
 * it, the last ones; at some three characters a token for names, this fits.
 */
export const WHISPER_PROMPT_MAX = 600;

/** The terms as Whisper's prompt: as many as fit, the member's own first. Null for none. */
export function whisperPrompt(keyterms: readonly string[] = []): string | null {
  let list = "";
  for (const term of keyterms) {
    const next = list ? `${list}, ${term}` : term;
    if (next.length > WHISPER_PROMPT_MAX) break;
    list = next;
  }
  return list ? `${list}.` : null;
}

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Whisper, given a prompt, may write it out where nobody speaks: a segment that is only a run of the terms. */
function echoesPrompt(text: string, prompt: string): boolean {
  const said = bare(text);
  return said.split(" ").length >= 3 && ` ${bare(prompt)} `.includes(` ${said} `);
}

export function createWorkersAiTranscriber(ai: AiBinding): Transcriber {
  return {
    async transcribe(audio, opts) {
      const inputs: Record<string, unknown> = { audio: toBase64(new Uint8Array(audio)), task: "transcribe" };
      // Whisper takes an ISO 639-1 code; a BCP 47 tag's primary subtag is one.
      const primary = opts.language?.split("-")[0]?.toLowerCase();
      if (primary && /^[a-z]{2,3}$/.test(primary)) inputs.language = primary;
      const prompt = whisperPrompt(opts.keyterms);
      if (prompt) inputs.initial_prompt = prompt;
      const result = parseWhisperOutput(await ai.run(WHISPER_MODEL, inputs));
      return prompt ? { ...result, segments: result.segments.filter((segment) => !echoesPrompt(segment.text, prompt)) } : result;
    },
  };
}
