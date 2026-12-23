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
 * How much louder than the call the microphone must be to count while there
 * is anything on the call. Without headphones the microphone hears the call
 * from the speakers, and may hear it louder than it was sent; a wrong Me is
 * worse than no label, so the microphone must be clearly louder.
 */
export const ACTIVITY_MIC_OVER_CALL = 4;

/**
 * A call this loud can be heard from the speakers, even if it is too quiet
 * to be called speech itself: about −54 dBFS.
 */
export const ACTIVITY_CALL_FLOOR = 0.002;

/** The echo of the call outlasts it: the microphone is held against the loudest call frame of this long ago. */
export const ACTIVITY_ECHO_MS = 300;

/** A label needs this share of the active time; between two sources that both fall short there is none. */
export const SPEAKER_SHARE = 0.65;

/** …and at least this much active time (or this share of a shorter stretch): a key press names no one. */
export const SPEAKER_MIN_ACTIVE_MS = 300;
export const SPEAKER_MIN_ACTIVE_SHARE = 0.3;

/** Pauses of one source up to this long are not worth an interval of their own. */
const JOIN_GAP_MS = 200;

/** Runs of words shorter than this do not make a segment of their own. */
export const SPEAKER_RUN_MIN_MS = 500;

/**
 * One frame's source from its two levels. `recentCall` is the loudest call
 * frame of the last ACTIVITY_ECHO_MS, this one included.
 */
export function frameSource(mic: number, call: number, recentCall: number): AudioSource | null {
  if (mic >= ACTIVITY_MIN_RMS && (recentCall < ACTIVITY_CALL_FLOOR || mic > recentCall * ACTIVITY_MIC_OVER_CALL)) return "mic";
  return call >= ACTIVITY_MIN_RMS ? "call" : null;
}

/** `m0-1200,c1300-2500`: compact, and safe in a URL as it is. */
export function encodeActivity(activity: readonly AudioActivity[]): string {
  let out = "";
  const joined: AudioActivity[] = [];
  for (const interval of activity) {
    const last = joined[joined.length - 1];
    if (last && last.source === interval.source && interval.fromMs - last.toMs <= JOIN_GAP_MS) last.toMs = Math.max(last.toMs, interval.toMs);
    else joined.push({ ...interval });
  }
  for (const { fromMs, toMs, source } of joined) {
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
  if (active === 0 || active < Math.min(SPEAKER_MIN_ACTIVE_MS, (toMs - fromMs) * SPEAKER_MIN_ACTIVE_SHARE)) return null;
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
    const texts = textsOf(segment.text, runs);
    if (!texts) return whole();
    return runs.map((run, i) => {
      const startMs = run[0]!.startMs;
      const endMs = run[run.length - 1]!.endMs;
      return { startMs, endMs, text: texts[i]!, speaker: speakerOf(activity, startMs, endMs) };
    });
  });
}

/**
 * The segment's own text, cut where each run starts, so nothing is lost or
 * spaced differently (a language written without spaces has none between its
 * words). Null when the words are not the text's: it then stays whole.
 */
function textsOf(text: string, runs: readonly (readonly TimedWord[])[]): string[] | null {
  const starts: number[] = [];
  let at = 0;
  for (const run of runs) {
    for (const [i, word] of run.entries()) {
      const written = word.text.trim();
      const found = text.indexOf(written, at);
      // More than spaces skipped: the words do not cover the text.
      if (found < 0 || text.slice(at, found).trim() !== "") return null;
      if (i === 0) starts.push(found);
      at = found + written.length;
    }
  }
  if (text.slice(at).trim() !== "") return null;
  return starts.map((start, i) => text.slice(start, starts[i + 1]).trim());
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

/** How a speaker key is written for people: its name, when it has one (KV-4); else `me` → `Me`, `s1` → `Speaker 1`. */
export function speakerLabel(speaker: string, names: readonly { key: string; name: string }[] = []): string {
  const named = names.find((n) => n.key === speaker);
  if (named) return named.name;
  if (speaker === SPEAKER_ME) return "Me";
  if (speaker === SPEAKER_THEM) return "Them";
  const voice = /^s(\d+)$/.exec(speaker);
  if (voice) return `Speaker ${voice[1]}`;
  return speaker;
}
