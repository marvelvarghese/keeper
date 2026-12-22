// Deepgram Nova-3 on the Workers AI binding (KV-1, design §2): behind
// `MEETINGS_STT_PROVIDER=nova-3`, off by default. About ten times Whisper's
// price ($0.0052 a minute over HTTP), so it is used where it earns it.
//
// What it takes and what it answers beyond Cloudflare's published schema
// (which omits `speaker`, `punctuated_word` and `detected_language`) is what
// the stage probe recorded: specs/epics/keeper-transcripts/IMPLEMENTATION-STATUS.md.
//
// Speaker numbers are the model's own, from 0, and restart with every
// request: `s1` in one chunk is not `s1` in the next. So `diarize` is only
// sent when asked for, by a caller whose one request is the whole recording.

import type { AiBinding, TranscribedSegment, TranscribeOptions, Transcriber, TranscriptionResult } from "./transcriber.js";
import { createWorkersAiTranscriber } from "./workers-ai.js";

export const NOVA_MODEL = "@cf/deepgram/nova-3";

/** A silence this long between two words starts a new segment. */
const SPLIT_GAP_S = 0.8;
/** Past this, a segment ends at the next sentence end. */
const SENTENCE_SPLIT_S = 6;
/** Past this, a segment ends wherever it is. */
const MAX_SEGMENT_S = 30;

interface Word {
  start: number;
  end: number;
  text: string;
  speaker: number | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseWord(raw: unknown): Word | null {
  const word = record(raw);
  if (!word) return null;
  const start = seconds(word.start);
  const written = typeof word.punctuated_word === "string" ? word.punctuated_word : word.word;
  const text = typeof written === "string" ? written.trim() : "";
  if (start === null || text.length === 0) return null;
  const speaker = word.speaker;
  return {
    start,
    end: Math.max(start, seconds(word.end) ?? start),
    text,
    speaker: typeof speaker === "number" && Number.isInteger(speaker) && speaker >= 0 ? speaker : null,
  };
}

/** The model's speaker number as a segment key: 0 → `s1`. */
export function speakerKey(speaker: number): string {
  return `s${speaker + 1}`;
}

const SENTENCE_END_RE = /[.?!。？！]["'”’)]*$/;
/** How far a change of speaker is moved to meet the end of a sentence. */
const TURN_SNAP_S = 1.5;

/**
 * Speakers change where a sentence ends. The multilingual model, used unless
 * the language is English, gives words times about 0.8 s late and its speakers
 * right ones, so the last words of a turn go to whoever speaks next
 * ("…the page for" | "Orunbase? Yes."). A change inside a sentence is moved to
 * the nearest sentence end close by, later before earlier; one with none
 * close by is an interruption, and stays. No turn is ever moved away whole.
 */
export function snapTurns<T extends { start: number; text: string; speaker: number | null }>(words: readonly T[]): T[] {
  const out = words.map((word) => ({ ...word }));
  const ends = (i: number) => SENTENCE_END_RE.test(out[i]!.text);
  for (let i = 1; i < out.length; i++) {
    const before = out[i - 1]!.speaker;
    const after = out[i]!.speaker;
    if (before === after || before === null || after === null || ends(i - 1)) continue;
    const at = out[i]!.start;
    let to = i;
    while (to < out.length && out[to]!.speaker === after && out[to]!.start - at <= TURN_SNAP_S && !ends(to)) to += 1;
    if (to + 1 < out.length && out[to]!.speaker === after && out[to + 1]!.speaker === after && ends(to) && out[to]!.start - at <= TURN_SNAP_S) {
      for (let k = i; k <= to; k++) out[k]!.speaker = before;
      i = to;
      continue;
    }
    let from = i - 1;
    while (from >= 0 && out[from]!.speaker === before && at - out[from]!.start <= TURN_SNAP_S && !ends(from)) from -= 1;
    if (from >= 0 && out[from]!.speaker === before && ends(from) && at - out[from]!.start <= TURN_SNAP_S) {
      for (let k = from + 1; k < i; k++) out[k]!.speaker = after;
    }
  }
  return out;
}

function toSegments(words: Word[]): TranscribedSegment[] {
  const groups: Word[][] = [];
  for (const word of words) {
    const group = groups[groups.length - 1];
    const last = group?.[group.length - 1];
    const length = group && last ? last.end - group[0]!.start : 0;
    const split =
      !group ||
      !last ||
      word.speaker !== last.speaker ||
      word.start - last.end >= SPLIT_GAP_S ||
      (length >= SENTENCE_SPLIT_S && /[.?!。？！]$/.test(last.text)) ||
      length >= MAX_SEGMENT_S;
    if (split) groups.push([word]);
    else group.push(word);
  }
  return groups.map((group) => {
    const { speaker } = group[0]!;
    return {
      startMs: Math.round(group[0]!.start * 1000),
      endMs: Math.round(group[group.length - 1]!.end * 1000),
      text: group.map((word) => word.text).join(" "),
      ...(speaker !== null ? { speaker: speakerKey(speaker) } : {}),
      words: group.map((word) => ({ startMs: Math.round(word.start * 1000), endMs: Math.round(word.end * 1000), text: word.text })),
    };
  });
}

/**
 * Nova's answer. Silence is an answer that says so: a transcript, empty, and
 * no words. Anything else that yields no text (no channel, no alternative, no
 * transcript, words that cannot be read) throws: taken as silence, it would
 * delete audio nobody transcribed.
 */
export function parseNovaOutput(output: unknown): TranscriptionResult {
  const root = record(output);
  const results = record(root?.results);
  const channels = results?.channels;
  const channel = Array.isArray(channels) ? record(channels[0]) : null;
  const alternative = Array.isArray(channel?.alternatives) ? record(channel.alternatives[0]) : null;
  if (!channel || !alternative || typeof alternative.transcript !== "string") throw new Error("Nova answered no transcript");

  const rawWords = Array.isArray(alternative.words) ? alternative.words : [];
  const segments = toSegments(snapTurns(rawWords.map(parseWord).filter((word): word is Word => word !== null)));
  const transcript = alternative.transcript.trim();
  if (segments.length === 0 && transcript.length === 0 && rawWords.length > 0) throw new Error("Nova answered no transcript it could place");
  if (segments.length === 0 && transcript.length > 0) {
    // A text without word times: one segment over what was sent.
    const duration = seconds(record(root?.metadata)?.duration);
    segments.push({ startMs: 0, endMs: duration !== null ? Math.round(duration * 1000) : 0, text: transcript });
  }
  const language = channel.detected_language;
  return typeof language === "string" && language.length > 0 ? { segments, language } : { segments };
}

/** The binding's inputs for one request, without the audio. */
export function novaOptions(opts: TranscribeOptions): Record<string, unknown> {
  const inputs: Record<string, unknown> = { smart_format: true, punctuate: true };
  // The primary subtag: Nova refuses the tags it does not list (`es-MX`).
  const primary = opts.language?.split("-")[0]?.toLowerCase();
  // English is the model's own default, whose word times are right; named or
  // detected, a language gets the multilingual one (snapTurns).
  if (primary === "en") return withOptions(inputs, opts);
  if (primary) inputs.language = primary;
  else inputs.detect_language = true;
  return withOptions(inputs, opts);
}

function withOptions(inputs: Record<string, unknown>, opts: TranscribeOptions): Record<string, unknown> {
  if (opts.keyterms && opts.keyterms.length > 0) inputs.keyterm = opts.keyterms;
  if (opts.diarize) inputs.diarize = true;
  return inputs;
}

export function runNova(
  ai: AiBinding,
  audio: ArrayBuffer | ReadableStream,
  contentType: string,
  inputs: Record<string, unknown>,
): Promise<unknown> {
  return ai.run(NOVA_MODEL, { ...inputs, audio: { body: audio instanceof ReadableStream ? audio : new Response(audio).body, contentType } });
}

/** Nova's refusal of a language it does not have: asking again cannot help. */
export function isUnknownLanguage(error: unknown): boolean {
  return error instanceof Error && error.message.includes("No such model/language");
}

/** Nova, and Whisper for the languages Nova does not have: refused chunk after chunk, a recording would be lost. */
export function createNovaTranscriber(ai: AiBinding): Transcriber {
  const whisper = createWorkersAiTranscriber(ai);
  return {
    async transcribe(audio, opts) {
      try {
        return parseNovaOutput(await runNova(ai, audio, opts.contentType, novaOptions(opts)));
      } catch (error) {
        if (!isUnknownLanguage(error)) throw error;
        return whisper.transcribe(audio, opts);
      }
    },
  };
}
