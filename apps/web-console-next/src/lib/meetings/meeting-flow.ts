/**
 * The meeting screen's rules (KG-5), as plain functions: where the panel is
 * (its phase), how often to ask the server after Stop, when Enhance may run
 * and what its errors mean, how times are written, and what this browser can
 * record. Dependency-free, no DOM: tested in tests/web-console-next.
 */

import type { MeetingState } from "@saas/contracts/meetings";
import { AI_NOTES_OFF, TRANSCRIPT_PRIVATE } from "./workspace-choices";

// --- The phase ----------------------------------------------------------------
//
//   idle ──start──▶ recording ──stop──▶ stopping ──stopped──▶ transcribing ──polled──▶ ready
//    ▲                  │                                          │                    failed
//    └──start-failed────┘ (no mic, refused)                        └──polled(failed)──▶
//
// `interrupted` is a meeting the server says is recording while this tab is
// not (the page was reloaded or closed mid-recording): Record resumes, Stop
// finishes it.

export type MeetingPhase = "idle" | "recording" | "interrupted" | "stopping" | "transcribing" | "ready" | "failed";

export type MeetingEvent =
  | { type: "start" }
  | { type: "start-failed" }
  | { type: "stop" }
  | { type: "stopped"; state: MeetingState }
  | { type: "stop-failed" }
  /** KW-2: someone in the meeting stopped it: the recording here is over, whatever it was doing. */
  | { type: "halted"; state: MeetingState }
  | { type: "polled"; state: MeetingState }
  /** The server's state arrived from elsewhere (a refetch, another tab). */
  | { type: "server"; state: MeetingState };

/** Where the panel opens for a meeting the server describes, with nothing recording here. */
export function phaseFromServer(state: MeetingState): MeetingPhase {
  switch (state) {
    case "idle":
      return "idle";
    case "recording":
      return "interrupted";
    case "transcribing":
      return "transcribing";
    case "ready":
      return "ready";
    case "failed":
      return "failed";
  }
}

export function nextPhase(phase: MeetingPhase, event: MeetingEvent): MeetingPhase {
  switch (event.type) {
    case "start":
      return phase === "idle" || phase === "interrupted" ? "recording" : phase;
    case "start-failed":
      return phase === "recording" ? "idle" : phase;
    case "stop":
      return phase === "recording" || phase === "interrupted" ? "stopping" : phase;
    case "stop-failed":
      // The recording is over here; the server still says recording.
      return phase === "stopping" ? "interrupted" : phase;
    case "stopped":
      if (phase !== "stopping") return phase;
      return afterStop(event.state);
    case "halted":
      return phase === "recording" || phase === "stopping" || phase === "interrupted" ? afterStop(event.state) : phase;
    case "polled":
      if (phase !== "transcribing") return phase;
      return event.state === "ready" ? "ready" : event.state === "failed" ? "failed" : "transcribing";
    case "server":
      // What this tab is doing with the microphone wins over what it last heard.
      if (phase === "recording" || phase === "stopping") return phase;
      return phaseFromServer(event.state);
  }
}

function afterStop(state: MeetingState): MeetingPhase {
  if (state === "ready") return "ready";
  if (state === "failed") return "failed";
  return "transcribing";
}

/** Is the panel holding the microphone, so leaving the page loses audio? */
export function isCapturing(phase: MeetingPhase): boolean {
  return phase === "recording" || phase === "stopping";
}

// --- Polling after Stop -------------------------------------------------------

/** Every 3 s for the first 2 minutes after Stop, then every 15 s. */
export function pollDelayMs(sinceStopMs: number): number {
  return sinceStopMs < 120_000 ? 3_000 : 15_000;
}

// --- Enhance ------------------------------------------------------------------

/**
 * Enhance may run once the transcript is ready, or on a meeting with no
 * recording (or a failed one) when the page has notes of its own.
 */
export function canEnhance(state: MeetingState, hasNotes: boolean, stopQueued = false): boolean {
  if (state === "ready") return true;
  if (state === "idle" || state === "failed") return hasNotes;
  // KG-10: Stop waits on this device; an Enhance queued behind it runs once
  // the transcript is ready.
  if (state === "transcribing" && stopQueued) return true;
  return false;
}

export type EnhanceOutcome =
  /** The member edited the last Enhanced notes: ask, then send `confirm: true`. */
  | { kind: "confirm" }
  | { kind: "message"; text: string; retry: boolean };

/** What to do about an error from Enhance. */
export function enhanceOutcome(err: unknown): EnhanceOutcome {
  const e = (err ?? {}) as { code?: unknown; status?: unknown; details?: unknown };
  switch (e.code) {
    case "enhanced_notes_edited":
      return { kind: "confirm" };
    case "transcript_deleted":
      return { kind: "message", text: "The transcript was deleted, so its notes are kept. Delete them from the page to enhance your own.", retry: false };
    case "llm_not_configured":
      return { kind: "message", text: "Enhance isn't set up for this workspace yet.", retry: false };
    case "turned_off_by_workspace":
      return {
        kind: "message",
        text: (e.details as { setting?: unknown } | undefined)?.setting === "transcriptSharing" ? TRANSCRIPT_PRIVATE : AI_NOTES_OFF,
        retry: false,
      };
    case "enhance_in_progress":
      return { kind: "message", text: "Enhance is already running for this meeting.", retry: false };
    case "nothing_to_enhance":
      return { kind: "message", text: "Write some notes or record the meeting first.", retry: false };
    case "rate_limited":
      return { kind: "message", text: "Too many requests. Try again in a moment.", retry: true };
    case "enhance_failed":
      return { kind: "message", text: "Enhance couldn't write the notes.", retry: true };
    case "unknown_template":
      // KG-8: the template was deleted since the picker loaded.
      return { kind: "message", text: "That template was deleted. Pick another one.", retry: false };
  }
  if (e.status === 502) return { kind: "message", text: "Enhance couldn't write the notes.", retry: true };
  return { kind: "message", text: "Couldn't enhance the notes.", retry: true };
}

// --- Times ----------------------------------------------------------------------

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** The recording's elapsed time: `0:07`, `12:03`, `1:02:03`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** A transcript segment's offset: `[03:12]`, `[1:02:03]`. */
export function formatStamp(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `[${h}:${pad(m)}:${pad(s)}]` : `[${pad(m)}:${pad(s)}]`;
}

// --- Chunks -------------------------------------------------------------------

/** The longest a chunk runs before the recorder rotates. */
export const CHUNK_MS = 30_000;

/**
 * The first seq to use when recording resumes on a meeting that already has
 * chunks (`startedAt` is when its first chunk arrived): past every seq the
 * time since could have used, so nothing already uploaded is replaced.
 * 0 for a meeting that has not started.
 */
export function resumeSeq(startedAt: string | null, nowMs: number, chunkMs = CHUNK_MS, maxSeq = 99_999): number {
  if (!startedAt) return 0;
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return 0;
  const elapsed = Math.max(0, nowMs - started);
  return Math.min(maxSeq, Math.ceil(elapsed / chunkMs) + 1);
}

/** Uploading, uploaded, kept-on-the-device (KG-10) and failed chunk counts, for the status line. */
export function chunkSummary(chunks: ReadonlyArray<{ status: string }>): {
  pending: number;
  uploaded: number;
  saved: number;
  failed: number;
} {
  let pending = 0;
  let uploaded = 0;
  let saved = 0;
  let failed = 0;
  for (const c of chunks) {
    if (c.status === "uploaded") uploaded += 1;
    else if (c.status === "saved") saved += 1;
    else if (c.status === "failed") failed += 1;
    else pending += 1;
  }
  return { pending, uploaded, saved, failed };
}

// --- What this browser can do -------------------------------------------------

/** The recording formats to try, best first: Opus in WebM, then Opus in Ogg. */
export const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus"] as const;

/** The first format this browser's MediaRecorder writes, or null: it cannot record. */
export function pickRecordingType(isTypeSupported: ((type: string) => boolean) | null | undefined): string | null {
  if (!isTypeSupported) return null;
  for (const type of RECORDING_TYPES) {
    try {
      if (isTypeSupported(type)) return type;
    } catch {
      /* a browser that throws on the question cannot record it */
    }
  }
  return null;
}

/**
 * Can this browser share a tab's audio? `getDisplayMedia` with audio gives
 * tab audio in desktop Chrome and Edge (Chromium); Safari and Firefox give
 * none, and phones have no getDisplayMedia.
 */
export function canShareTabAudio(env: { hasGetDisplayMedia: boolean; userAgent: string }): boolean {
  if (!env.hasGetDisplayMedia) return false;
  const ua = env.userAgent;
  if (/Android|iPhone|iPad|Mobile/i.test(ua)) return false;
  if (/Firefox\//.test(ua)) return false;
  return /(Chrome|Chromium|Edg)\//.test(ua);
}

// --- The page's notes -----------------------------------------------------------

interface LooseBlock {
  type?: unknown;
  content?: unknown;
  children?: unknown;
}

function inlineHasText(content: unknown): boolean {
  if (typeof content === "string") return content.trim().length > 0;
  if (!Array.isArray(content)) {
    // A table's content: { rows: [{ cells: [...] }] }
    const rows = (content as { rows?: unknown } | null)?.rows;
    if (Array.isArray(rows)) {
      return rows.some((r) => {
        const cells = (r as { cells?: unknown } | null)?.cells;
        return Array.isArray(cells) && cells.some((c) => inlineHasText((c as { content?: unknown })?.content ?? c));
      });
    }
    return false;
  }
  return content.some((item) => {
    if (typeof item === "string") return item.trim().length > 0;
    const i = item as { text?: unknown; content?: unknown; type?: unknown };
    if (typeof i.text === "string" && i.text.trim().length > 0) return true;
    if (i.type === "pageLink" || i.type === "mention") return true;
    return i.content !== undefined && inlineHasText(i.content);
  });
}

/** Does the page (BlockNote's document) hold any notes: text anywhere, in any block? */
export function blocksHaveText(blocks: ReadonlyArray<LooseBlock>): boolean {
  return blocks.some((b) => {
    if (inlineHasText(b.content)) return true;
    return Array.isArray(b.children) && blocksHaveText(b.children as LooseBlock[]);
  });
}
