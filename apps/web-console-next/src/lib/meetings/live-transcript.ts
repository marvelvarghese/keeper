/**
 * What the transcript panel shows while a meeting records (KG-7): the live
 * segments as they arrive, beside the stored transcript, and a status line.
 *
 * `LiveTranscriptStore` is one meeting's live state on this page: the
 * recording hook (the writer) and the panel (a viewer, when another tab or
 * device records) both put segments into it, and the panel reads it with
 * `useSyncExternalStore`. `mergeTranscript` joins it to what `getTranscript`
 * answered: one entry per seq (the stored one wins), empty-text coverage
 * markers left out, in time order.
 *
 * Pure TypeScript, no DOM: tested in tests/web-console-next.
 */

import { SPEAKER_ME, speakerLabel } from "@saas/contracts/meetings-activity";
import type { TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import type { MeetingLiveRole, MeetingLiveSegmentMessage } from "@saas/contracts/meetings-live";
import type { MeetNamesStatus } from "./meet-names";
import type { LiveOfflineReason, LiveSocketState } from "./live-socket";

export interface LiveSnapshot {
  /** The socket's state; null when there is none. */
  status: LiveSocketState | null;
  offlineReason: LiveOfflineReason | null;
  /** Which kind of socket feeds it. */
  role: MeetingLiveRole | null;
  /** True while this tab records (the panel then opens no viewer). */
  recordingHere: boolean;
  /** Final live segments, by seq, in arrival order. */
  segments: readonly TranscriptSegment[];
  /** KV-9: how the names from Google Meet do; null when nothing reads them. */
  meetNames: MeetNamesStatus | null;
}

const EMPTY: LiveSnapshot = { status: null, offlineReason: null, role: null, recordingHere: false, segments: [], meetNames: null };

/** A live `segment` message as a transcript segment. */
export function liveToSegment(m: MeetingLiveSegmentMessage): TranscriptSegment {
  return { seq: m.seq, startMs: m.startMs, endMs: m.endMs, speaker: m.speaker ?? null, text: m.text, source: "live" };
}

export class LiveTranscriptStore {
  private snapshot: LiveSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private readonly seqs = new Set<number>();

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = (): LiveSnapshot => this.snapshot;

  setRecordingHere(on: boolean): void {
    if (this.snapshot.recordingHere === on) return;
    this.update({ recordingHere: on });
  }

  setMeetNames(state: MeetNamesStatus | null): void {
    if (this.snapshot.meetNames !== state) this.update({ meetNames: state });
  }

  /** A socket's state; `role` null when the socket is gone. */
  setConnection(role: MeetingLiveRole | null, status: LiveSocketState | null, reason: LiveOfflineReason | null): void {
    const s = this.snapshot;
    if (s.role === role && s.status === status && s.offlineReason === reason) return;
    this.update({ role, status, offlineReason: reason });
  }

  /** A final segment; one already held (same seq) is ignored. Returns true when added. */
  addSegment(segment: TranscriptSegment): boolean {
    if (this.seqs.has(segment.seq)) {
      // KW-5: the server says a line again once it knows whether it held a number.
      const said = this.snapshot.segments.find((s) => s.seq === segment.seq);
      if (segment.source !== "live" || !said || said.text === segment.text) return false;
      this.update({ segments: this.snapshot.segments.map((s) => (s === said ? segment : s)) });
      return true;
    }
    this.seqs.add(segment.seq);
    this.update({ segments: [...this.snapshot.segments, segment] });
    return true;
  }

  /** Forget the live segments (the stored transcript has them now). */
  clearSegments(): void {
    if (this.snapshot.segments.length === 0) return;
    this.seqs.clear();
    this.update({ segments: [] });
  }

  private update(patch: Partial<LiveSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of [...this.listeners]) fn();
  }
}

/**
 * KW-5: whether `a` is the later text of a line than `b`. The server says a
 * line again when it knows whether it held a number, and either copy may have
 * missed that. From "…" it goes to what was said, or to a label; never back.
 */
function hidesMore(a: string, b: string): boolean {
  const steps = (text: string) => [text.includes("…") ? 1 : 0, text.match(/\d/g)?.length ?? 0, -(text.match(/\[[a-z ]+\]/gi)?.length ?? 0), text.length];
  const [x, y] = [steps(a), steps(b)];
  const differs = x.findIndex((step, n) => step !== y[n]);
  return differs >= 0 && x[differs]! < y[differs]!;
}

/**
 * The stored segments and the live ones as one list: one per seq (a live
 * segment the server has since listed is not shown twice; the listed one
 * stands, unless the live one hides a number it still has),
 * no empty text (a live window Whisper heard nothing in is stored as a
 * coverage marker; the server never lists it, the socket still sends it), in
 * order of `startMs`, then seq. A live seq and a batch seq never collide
 * (`… + 500 + n` against `… + index`), so overlapping speech from a chunk
 * that was transcribed whole stays as the server stored it.
 */
export function mergeTranscript(
  stored: readonly TranscriptSegment[],
  live: readonly TranscriptSegment[],
): TranscriptSegment[] {
  const bySeq = new Map<number, TranscriptSegment>();
  for (const s of stored) if (!bySeq.has(s.seq)) bySeq.set(s.seq, s);
  for (const s of live) {
    const listed = bySeq.get(s.seq);
    if (!listed) bySeq.set(s.seq, s);
    else if (s.source === "live" && hidesMore(s.text, listed.text)) bySeq.set(s.seq, { ...listed, text: s.text });
  }
  return [...bySeq.values()]
    .filter((s) => s.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs || a.seq - b.seq);
}

/**
 * How the panel writes a speaker (KV-2). `me` is the member who recorded: Me
 * to them, and to everyone else who can open the page, whoever recorded it.
 * A name a member gave (KV-4) is the same for everyone.
 */
export function transcriptSpeaker(speaker: string, recordedByReader: boolean, names: readonly TranscriptSpeaker[] = []): string {
  const named = names.some((n) => n.key === speaker);
  return speaker === SPEAKER_ME && !recordedByReader && !named ? "The recorder" : speakerLabel(speaker, names);
}

/** The panel's status line while a meeting records; null when there is nothing to say. */
export function liveStatusLine(snapshot: Pick<LiveSnapshot, "status" | "offlineReason" | "role">): {
  text: string;
  tone: "live" | "wait" | "off";
} | null {
  const { status, offlineReason, role } = snapshot;
  if (status === null || status === "ended") return null;
  if (status === "live") return { text: "Live", tone: "live" };
  if (status === "connecting") return { text: "Connecting…", tone: "wait" };
  if (status === "reconnecting") return { text: "Reconnecting…", tone: "wait" };
  // offline
  if (role === "viewer") return { text: "Not live — refreshing every few seconds", tone: "off" };
  if (offlineReason === "on_device") {
    // KG-12: the desktop app writes the transcript itself, every 30 seconds.
    return { text: "Transcribing on this computer — the text appears every 30 seconds", tone: "live" };
  }
  if (offlineReason === "no_network") {
    // KG-10: the device is offline; the chunks wait on it.
    return { text: "No connection — still recording; the transcript will be filled from the recording", tone: "off" };
  }
  if (offlineReason === "unavailable") {
    return { text: "Live transcript unavailable — the transcript will be written from the recording", tone: "off" };
  }
  return { text: "Offline — the transcript will be filled from the recording", tone: "off" };
}

/** Within this many pixels of the bottom counts as "at the bottom". */
export const STICK_TO_BOTTOM_PX = 48;

/** Should the panel follow new segments? Only when the reader has not scrolled up. */
export function isNearBottom(
  el: { scrollTop: number; scrollHeight: number; clientHeight: number },
  slack = STICK_TO_BOTTOM_PX,
): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slack;
}
