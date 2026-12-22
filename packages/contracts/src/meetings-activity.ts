// Me and Them (keeper-transcripts KV-2, design §1): which source was loud,
// and when, measured on the device before the microphone and the call are
// mixed. The device sends intervals; the server (and the device, for the text
// it makes itself) gives each stretch of transcript the source that was active
// for most of it. No model and no voice recognition is involved.
//
//   mic  → `me`      the member who records, and anyone in the room with them
//   call → `them`    everyone on the other end
//
// A recording of one source sends no activity at all, and gets no labels. An
// empty activity is a different thing: two sources, both quiet.

export const AUDIO_SOURCES = ["mic", "call"] as const;
export type AudioSource = (typeof AUDIO_SOURCES)[number];

/** A stretch in which one source was active, in milliseconds from the start of the audio it came with. */
export interface AudioActivity {
  fromMs: number;
  toMs: number;
  source: AudioSource;
}

/** The speaker keys activity gives (`TranscriptSegment.speaker`). */
export const SPEAKER_ME = "me";
export const SPEAKER_THEM = "them";

/** The query parameter of `PUT …/audio/{seq}` that carries a chunk's activity (`encodeActivity`). */
export const AUDIO_ACTIVITY_PARAM = "activity";

/** The longest encoded activity accepted: what an object's metadata holds beside its audio. */
export const AUDIO_ACTIVITY_MAX_LENGTH = 1800;

/** Loudness is measured in frames of this length. */
export const ACTIVITY_FRAME_MS = 100;

/** A source quieter than this (RMS, full scale 1) says nothing: about −40 dBFS. */
export const ACTIVITY_MIN_RMS = 0.01;

/**
 * How much louder than the call the microphone must be to count while the
 * call is heard. Without headphones the microphone hears the call from the
 * speakers; a wrong Me is worse than no label, so the call wins unless the
 * microphone is clearly louder.
 */
export const ACTIVITY_MIC_OVER_CALL = 2.5;

/** The echo of the call outlasts it: the microphone is held against the loudest call frame of this long ago. */
export const ACTIVITY_ECHO_MS = 300;

/** A label needs this share of the active time; between two sources that both fall short there is none. */
export const SPEAKER_SHARE = 0.65;

/** Runs of words shorter than this do not make a segment of their own. */
export const SPEAKER_RUN_MIN_MS = 500;

/**
 * One frame's source from its two levels. `recentCall` is the loudest call
 * frame of the last ACTIVITY_ECHO_MS, this one included.
 */
export function frameSource(mic: number, call: number, recentCall: number): AudioSource | null {
  if (mic >= ACTIVITY_MIN_RMS && (recentCall < ACTIVITY_MIN_RMS || mic > recentCall * ACTIVITY_MIC_OVER_CALL)) return "mic";
  return call >= ACTIVITY_MIN_RMS ? "call" : null;
}

/** `m0-1200,c1300-2500`: compact, and safe in a URL as it is. */
export function encodeActivity(activity: readonly AudioActivity[]): string {
  let out = "";
  for (const { fromMs, toMs, source } of activity) {
    const part = `${out ? "," : ""}${source === "mic" ? "m" : "c"}${Math.round(fromMs)}-${Math.round(toMs)}`;
    // What does not fit is not sent: that stretch goes unlabelled.
    if (out.length + part.length > AUDIO_ACTIVITY_MAX_LENGTH) break;
    out += part;
  }
  return out;
}

const INTERVAL_RE = /^([mc])(\d{1,6})-(\d{1,6})$/;

/** The intervals of an encoded activity, clipped to the audio's length; null when it is not one. */
export function parseActivity(raw: string, durationMs: number): AudioActivity[] | null {
  if (raw.length > AUDIO_ACTIVITY_MAX_LENGTH) return null;
  if (raw === "") return [];
  const out: AudioActivity[] = [];
  for (const part of raw.split(",")) {
    const match = INTERVAL_RE.exec(part);
    if (!match) return null;
    const fromMs = Number(match[2]);
    const toMs = Math.min(Number(match[3]), durationMs);
    if (Number(match[3]) < fromMs) return null;
    if (toMs > fromMs) out.push({ fromMs, toMs, source: match[1] === "m" ? "mic" : "call" });
  }
  return out;
}

/**
 * Who spoke in `[fromMs, toMs)`: the source active for most of the active
 * time, or null when both were or neither was.
 */
export function speakerOf(activity: readonly AudioActivity[], fromMs: number, toMs: number): string | null {
  let mic = 0;
  let call = 0;
  for (const interval of activity) {
    const overlap = Math.min(toMs, interval.toMs) - Math.max(fromMs, interval.fromMs);
    if (overlap <= 0) continue;
    if (interval.source === "mic") mic += overlap;
    else call += overlap;
  }
  const active = mic + call;
  if (active === 0) return null;
  if (mic >= active * SPEAKER_SHARE) return SPEAKER_ME;
  if (call >= active * SPEAKER_SHARE) return SPEAKER_THEM;
  return null;
}

export interface TimedWord {
  startMs: number;
  endMs: number;
  text: string;
}

interface LabelledText {
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string | undefined;
  words?: readonly TimedWord[] | undefined;
}

export interface SpokenSegment {
  startMs: number;
  endMs: number;
  text: string;
  speaker: string | null;
}

/**
 * Segments with their speakers. A segment that has word times and in which
 * the speaker changes is cut there: a speech model ends a segment where a
 * sentence ends, not where the other person starts.
 */
export function labelSegments(segments: readonly LabelledText[], activity: readonly AudioActivity[]): SpokenSegment[] {
  return segments.flatMap((segment) => {
    const whole = (): SpokenSegment[] => [
      {
        startMs: segment.startMs,
        endMs: segment.endMs,
        text: segment.text,
        speaker: speakerOf(activity, segment.startMs, segment.endMs),
      },
    ];
    if (!segment.words || segment.words.length < 2) return whole();
    const runs = speakerRuns(segment.words, activity);
    if (runs.length < 2) return whole();
    return runs.map((run) => {
      const startMs = run[0]!.startMs;
      const endMs = run[run.length - 1]!.endMs;
      return { startMs, endMs, text: joinWords(run), speaker: speakerOf(activity, startMs, endMs) };
    });
  });
}

/** Whisper's words carry their own leading spaces; other models' do not. */
function joinWords(words: readonly TimedWord[]): string {
  const spaced = words.some((word) => /^\s/.test(word.text));
  return words.map((word) => word.text).join(spaced ? "" : " ").trim();
}

function speakerRuns(words: readonly TimedWord[], activity: readonly AudioActivity[]): TimedWord[][] {
  const runs: Array<{ speaker: string; words: TimedWord[] }> = [];
  for (const word of words) {
    const last = runs[runs.length - 1];
    // A word nobody was heard under (a pause, a boundary) stays where it is.
    const speaker = speakerOf(activity, word.startMs, Math.max(word.endMs, word.startMs + 1)) ?? last?.speaker ?? null;
    if (last && (speaker === null || speaker === last.speaker)) last.words.push(word);
    else if (speaker !== null) runs.push({ speaker, words: [...pendingOf(runs), word] });
    else runs.push({ speaker: "", words: [word] });
  }
  // A run too short to be a turn (a cough, a word on the boundary) joins the one before it.
  const kept: Array<{ speaker: string; words: TimedWord[] }> = [];
  const lengthOf = (run: { words: TimedWord[] }): number => run.words[run.words.length - 1]!.endMs - run.words[0]!.startMs;
  for (const run of runs) {
    const last = kept[kept.length - 1];
    if (last && (lengthOf(run) < SPEAKER_RUN_MIN_MS || last.speaker === run.speaker)) last.words.push(...run.words);
    else if (last && kept.length === 1 && lengthOf(last) < SPEAKER_RUN_MIN_MS) kept[0] = { speaker: run.speaker, words: [...last.words, ...run.words] };
    else kept.push({ speaker: run.speaker, words: [...run.words] });
  }
  return kept.map((run) => run.words);
}

/** The leading words no source was heard under, handed to the first run that has a speaker. */
function pendingOf(runs: Array<{ speaker: string; words: TimedWord[] }>): TimedWord[] {
  if (runs.length !== 1 || runs[0]!.speaker !== "") return [];
  return runs.pop()!.words;
}

/** How a speaker key is written for people: `me` → `Me`. Anything else is shown as it is. */
export function speakerLabel(speaker: string): string {
  if (speaker === SPEAKER_ME) return "Me";
  if (speaker === SPEAKER_THEM) return "Them";
  return speaker;
}
