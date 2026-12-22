// A transcript made elsewhere, read into segments (keeper-transcripts KV-7,
// design §7).
//
// Captions (.vtt, .srt) are told from plain text by their `-->` lines, never
// by the file's name. Plain text is read as people paste it: `Name: words`,
// `[12:05] Name: words` (what Keeper's own Copy gives), or a line that is a
// name, a time or both, above what was said. Nothing is guessed: a line whose
// speaker or time the text does not give has none.

import { DEVICE_TRANSCRIPT_MAX_TEXT, SPEAKER_NAME_MAX_LENGTH } from "@saas/contracts/meetings";
import { SPEAKER_ME, SPEAKER_THEM } from "@saas/contracts/meetings-activity";
import { cleanLine } from "../text.js";

/** More lines than this is not a meeting's transcript. */
export const IMPORT_MAX_SEGMENTS = 50_000;
/** Offsets past this are not a recording's. */
const MAX_MS = 100 * 3_600_000;
/** `s1` to `s999` (SPEAKER_KEY_PATTERN). */
const MAX_SPEAKERS = 999;

export interface ImportedSegment {
  startMs: number;
  endMs: number;
  /** `me`, `them`, `s1`…, or null when the file does not say. */
  speaker: string | null;
  text: string;
}

export interface ImportedTranscript {
  /** In time order. All at 0 when the text has no times. */
  segments: ImportedSegment[];
  speakers: Array<{ key: string; name: string }>;
}

export type ParseResult = { ok: true; value: ImportedTranscript } | { ok: false; reason: string };

/** A line before its speaker has a key. */
interface Line {
  startMs: number | null;
  endMs: number | null;
  /** Given by the format itself, so certain. */
  voice: string | null;
  text: string;
}

const refuse = (reason: string): ParseResult => ({ ok: false, reason });

export function parseTranscript(raw: string): ParseResult {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (text.trim().length === 0) return refuse("There is no text in it");
  const head = text.trimStart().slice(0, 200);
  if (/^%PDF-/.test(head)) return refuse("This is a PDF. Copy its text and paste it instead");
  if (/^\{\\rtf/.test(head)) return refuse("This is a rich text file. Copy its text and paste it instead");
  if (/^<(!doctype|html|\?xml)\b/i.test(head)) return refuse("This is a web page or XML, not a transcript. Copy its text and paste it instead");
  if (looksBinary(text)) return refuse("This is not a text file");

  const captions = /^WEBVTT(?=\s|$)/.test(text) || ARROW_RE.test(text);
  const lines = captions ? captionLines(text) : plainLines(text);
  if (captions && lines.length === 0) return refuse("No captions were found in it");
  return assemble(lines);
}

/** Control characters no text has, or many bytes that were not text. */
function looksBinary(text: string): boolean {
  let odd = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0) return true;
    if (code === 0xfffd || (code < 32 && code !== 9 && code !== 10 && code !== 12)) odd += 1;
  }
  return odd > 10 && odd > text.length / 100;
}

// ── Captions ─────────────────────────────────────────────────

const CLOCK = String.raw`(?:\d{1,4}:)?\d{1,2}:\d{2}[.,]\d{1,3}`;
const ARROW_RE = new RegExp(String.raw`^[ \t]*${CLOCK}[ \t]*-->[ \t]*${CLOCK}`, "m");
const CUE_RE = new RegExp(String.raw`^\s*(${CLOCK})\s*-->\s*(${CLOCK})`);

/** `[h:]mm:ss[.mmm]` in milliseconds. */
function clockMs(clock: string): number {
  const [whole = "", fraction = ""] = clock.split(/[.,]/);
  const seconds = whole.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return Math.min(MAX_MS, seconds * 1000 + (fraction ? Number(fraction.padEnd(3, "0")) : 0));
}

/**
 * A cue is its `-->` line and the lines under it up to a blank one. What is
 * outside a cue (the header, numbers, NOTE, STYLE) is not said by anyone.
 */
function captionLines(text: string): Line[] {
  const lines: Line[] = [];
  let cue: { startMs: number; endMs: number; text: string[] } | null = null;
  const finish = () => {
    if (!cue) return;
    for (const { voice, text } of voices(cue.text.join("\n"))) lines.push({ startMs: cue.startMs, endMs: cue.endMs, voice, text });
    cue = null;
  };
  for (const line of text.split("\n")) {
    const time = CUE_RE.exec(line);
    if (time) {
      // No blank line between two cues: the number above this one is its own.
      const open = cue as { text: string[] } | null;
      if (open && /^\s*\d+\s*$/.test(open.text.at(-1) ?? "")) open.text.pop();
      finish();
      const startMs = clockMs(time[1]!);
      cue = { startMs, endMs: Math.max(startMs, clockMs(time[2]!)), text: [] };
    } else if (line.trim() === "") finish();
    else (cue as { text: string[] } | null)?.text.push(line);
  }
  finish();
  return lines;
}

// Tags never reach over a `<`, so that a file of unclosed ones is read in one pass.
const VOICE_RE = /<v(?:\.[^\s<>]*)?[ \t]([^<>]*)>/i;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " ", quot: '"', apos: "'", "#39": "'", lrm: "", rlm: "" };

/** Tags and entities of caption text, gone or decoded. */
function captionText(text: string): string {
  return text
    .replace(/<\/?(?:v|c|i|b|u|s|ruby|rt|lang|font)(?:[.\s][^<>]*)?>|<[\d:.]+>|\{\\[^{}]*\}/gi, "")
    .replace(/&(#39|[a-z]+);/gi, (all, name: string) => ENTITIES[name.toLowerCase()] ?? all);
}

/** A cue's text by voice: `<v Priya>Hello</v><v Tom>Hi` is two. */
function voices(text: string): Array<{ voice: string | null; text: string }> {
  const parts = text.split(VOICE_RE);
  const said: Array<{ voice: string | null; text: string }> = [{ voice: null, text: parts[0]! }];
  for (let i = 1; i < parts.length; i += 2) said.push({ voice: cleanLine(captionText(parts[i]!)) || null, text: parts[i + 1] ?? "" });
  return said.map((part) => ({ ...part, text: cleanLine(captionText(part.text)) })).filter((part) => part.text !== "");
}

// ── Plain text ───────────────────────────────────────────────

const STAMP = String.raw`(?:\d{1,3}:)?\d{1,3}:[0-5]\d(?:[.,]\d{1,3})?`;
const LEADING_STAMP_RE = new RegExp(String.raw`^(?:\[(${STAMP})\]|\((${STAMP})\)|(${STAMP})(?=\s|$))\s*(?:[-–—]\s+)?`);
/** `Priya Shah  12:05`, `Priya (12:05):`, with nothing or the words after. */
const NAME_STAMP_RE = new RegExp(String.raw`^(\p{L}[^:\n]{0,79}?)\s*(?:\[(${STAMP})\]|\((${STAMP})\)|\s(${STAMP}))\s*(?::\s*(.*))?$`, "u");
const NAME_RE = /^(\p{L}[^:：\n]{0,79}?)\s*(?::(?=\s|$)|：)\s*(.*)$/u;

/** A name, by its look: a few words, and no sentence. */
function isName(text: string): boolean {
  return text.length <= SPEAKER_NAME_MAX_LENGTH && text.split(/\s+/).length <= 6 && !/[?!;"“”]|[.,]\s+\p{Ll}/u.test(text);
}

interface Draft {
  startMs: number | null;
  text: string;
  /** `Name:` in front of the words: a name only if the text uses it as one. */
  label: string | null;
  /** The line as it stands without its time, should the label not be a name. */
  whole: string;
  /** The time is the label's: "Priya 12:05". "We meet at 12:05" has none. */
  byLabel: boolean;
}

function readLine(line: string): Draft {
  const named = NAME_STAMP_RE.exec(line);
  if (named && isName(named[1]!)) {
    return { startMs: clockMs((named[2] ?? named[3] ?? named[4])!), label: named[1]!, text: named[5] ?? "", whole: line, byLabel: true };
  }
  const stamp = LEADING_STAMP_RE.exec(line);
  const startMs = stamp ? clockMs((stamp[1] ?? stamp[2] ?? stamp[3])!) : null;
  const rest = stamp ? line.slice(stamp[0].length) : line;
  const label = NAME_RE.exec(rest);
  if (label && isName(label[1]!)) return { startMs, label: label[1]!, text: label[2]!, whole: rest, byLabel: false };
  return { startMs, label: null, text: rest, whole: rest, byLabel: false };
}

/**
 * The labels that are speakers. "Agenda: the budget" looks like one too: a
 * label counts when it comes back, or when most lines have one.
 */
function trueLabels(drafts: readonly { label: string | null }[]): Set<string> {
  const counts = new Map<string, number>();
  let labelled = 0;
  for (const { label } of drafts) {
    if (label === null) continue;
    labelled += 1;
    counts.set(label.toLowerCase(), (counts.get(label.toLowerCase()) ?? 0) + 1);
  }
  const most = labelled * 2 >= drafts.length;
  return new Set([...counts].filter(([, count]) => most || count > 1).map(([label]) => label));
}

function plainLines(text: string): Line[] {
  // One entry a line; null for a blank one.
  const drafts = text.split("\n").map((line) => {
    const clean = cleanLine(line);
    return clean === "" ? null : readLine(clean);
  });
  const names = trueLabels(drafts.filter((draft) => draft !== null));
  const isSpeaker = (draft: Draft) => draft.label !== null && names.has(draft.label.toLowerCase());
  const timeOf = (draft: Draft) => (draft.byLabel && !isSpeaker(draft) ? null : draft.startMs);
  const structured = names.size > 0 || drafts.some((draft) => draft !== null && timeOf(draft) !== null);

  const lines: Line[] = [];
  let voice: string | null = null;
  let startMs: number | null = null;
  // Whether the line before was only a name, for what comes next.
  let named = false;
  // Whether the next words belong to the line before them.
  let joined = false;
  for (const draft of drafts) {
    if (!draft) {
      joined = false;
      continue;
    }
    const label = isSpeaker(draft) ? draft.label : null;
    const time = timeOf(draft);
    const words = label === null ? draft.whole : draft.text;
    if (time !== null) startMs = time;
    if (label !== null) voice = label;
    // A line with its own time and no name is by someone the text does not say.
    else if (time !== null && words !== "" && !named) voice = null;
    named = label !== null && words === "";
    if (label !== null || time !== null) joined = false;
    if (words === "") continue;
    const last = lines.at(-1);
    if (joined && structured && last) last.text += ` ${words}`;
    else lines.push({ startMs, endMs: null, voice, text: words });
    joined = true;
  }
  return lines;
}

// ── Segments ─────────────────────────────────────────────────

/** Cut at a sentence, else a space, else anywhere but inside a character. */
function pieces(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > DEVICE_TRANSCRIPT_MAX_TEXT) {
    const part = rest.slice(0, DEVICE_TRANSCRIPT_MAX_TEXT);
    const sentence = Math.max(part.lastIndexOf(". "), part.lastIndexOf("? "), part.lastIndexOf("! ")) + 1;
    let at = sentence > DEVICE_TRANSCRIPT_MAX_TEXT / 2 ? sentence : part.lastIndexOf(" ");
    if (at <= 0) at = /[\uD800-\uDBFF]$/.test(part) ? part.length - 1 : part.length;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest !== "") out.push(rest);
  return out;
}

/** Hands out `s1`, `s2`… in the order people speak. */
function speakerKeys() {
  const keys = new Map<string, string>();
  const names: Array<{ key: string; name: string }> = [];
  const taken = new Set<string>();
  let next = 1;
  return {
    names,
    /** "Speaker 2" keeps its number, so the app names it so by itself. */
    reserve(voice: string): void {
      const id = voice.toLowerCase();
      const number = /^speaker ([1-9]\d{0,2})$/.exec(id)?.[1];
      const key = id === SPEAKER_ME || id === SPEAKER_THEM ? id : number ? `s${number}` : null;
      if (!key) return;
      keys.set(id, key);
      taken.add(key);
    },
    keyOf(voice: string): string | null {
      const id = voice.toLowerCase();
      const known = keys.get(id);
      if (known) return known;
      while (taken.has(`s${next}`)) next += 1;
      if (next > MAX_SPEAKERS) return null;
      const key = `s${next}`;
      taken.add(key);
      keys.set(id, key);
      names.push({ key, name: [...voice].slice(0, SPEAKER_NAME_MAX_LENGTH).join("") });
      return key;
    },
  };
}

function assemble(read: Line[]): ParseResult {
  // Captions may carry `Name: words` as well (Zoom's do).
  const labels = read.map((line) => {
    const label = line.voice === null ? NAME_RE.exec(line.text) : null;
    return label && isName(label[1]!) && label[2] !== "" ? { label: label[1]!, text: label[2]! } : { label: null, text: line.text };
  });
  const names = read.some((line) => line.voice !== null) ? new Set<string>() : trueLabels(labels);
  const lines = read.map((line, i) => {
    const { label, text } = labels[i]!;
    return label !== null && names.has(label.toLowerCase()) ? { ...line, voice: label, text } : line;
  });

  const keys = speakerKeys();
  for (const { voice } of lines) if (voice !== null) keys.reserve(voice);

  // Lines above the first time are at the start.
  const placed = lines.map((line) => ({ ...line, startMs: line.startMs ?? 0 }));
  placed.sort((a, b) => a.startMs - b.startMs);
  const segments: ImportedSegment[] = [];
  for (const [i, line] of placed.entries()) {
    const speaker = line.voice === null ? null : keys.keyOf(line.voice);
    const text = line.voice !== null && speaker === null ? `${line.voice}: ${line.text}` : line.text;
    // Text says when a line starts; it lasts until the next one does.
    const endMs = line.endMs ?? placed[i + 1]?.startMs ?? line.startMs;
    for (const piece of pieces(text)) segments.push({ startMs: line.startMs, endMs, speaker, text: piece });
  }
  if (segments.length === 0) return refuse("Nothing said was found in it, only names or times");
  if (segments.length > IMPORT_MAX_SEGMENTS) return refuse(`It has more than ${IMPORT_MAX_SEGMENTS.toLocaleString("en-US")} lines`);
  return { ok: true, value: { segments, speakers: keys.names } };
}
