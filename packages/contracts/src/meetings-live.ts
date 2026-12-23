// The live transcript (keeper-meetings KG-6, design §3): one WebSocket per
// device on `GET /v1/organizations/{org}/meetings/{id}/live`, held by the
// meeting's `MeetingSession` Durable Object in meetings-worker.
//
// Authentication. A browser WebSocket cannot set `Authorization`, so the
// client offers two subprotocols: `keeper.v1` and `bearer.<token>`. The edge
// resolves the actor from the token exactly as it does from the header,
// strips it before forwarding, and the accepted protocol it answers with is
// `keeper.v1` alone — the token is never echoed. A client that can set
// headers may send `Authorization: Bearer <token>` instead.
//
// Roles. `?role=viewer` asks for a read-only socket (`meeting.read`); without
// it the socket asks to be the writer (`meeting.write`, and the meeting must be
// `idle` or `recording`; an `idle` one moves to `recording`). A meeting has at
// most one writer: a second writer request is attached read-only, and `ready`
// says which role the socket got.
//
// The audio clock. Offsets are milliseconds on the meeting's audio clock: 0 at
// the first audio of the meeting, advancing by the duration of the audio the
// writer sends (samples / 16 kHz), cumulative across sessions. That is the
// clock the batch path uses (a chunk starts at the sum of the durations of the
// chunks before it), so a live segment and an uploaded chunk that cover the
// same speech cover the same range. A writer that reconnects after a gap
// sends `resume` with its recording clock before its first frame, so the live
// clock skips the gap instead of sliding back.

import type { AudioSource } from "./meetings-activity.js";

/** The only subprotocol the server accepts. */
export const MEETING_LIVE_PROTOCOL = "keeper.v1";

/** The prefix of the subprotocol that carries the bearer token. Never echoed. */
export const MEETING_LIVE_BEARER_PROTOCOL_PREFIX = "bearer.";

/** Audio frames: signed 16-bit little-endian PCM, one channel, at this rate. */
export const MEETING_LIVE_SAMPLE_RATE = 16_000;

/** The largest binary frame accepted (2 s of audio); the app sends 250 ms frames. */
export const MEETING_LIVE_MAX_FRAME_BYTES = 64_000;

/** A session is closed after this long, whatever happens. */
export const MEETING_LIVE_MAX_SESSION_MS = 4 * 60 * 60 * 1000;

/** A session that has had no audio for this long is closed. */
export const MEETING_LIVE_IDLE_MS = 2 * 60 * 1000;

export type MeetingLiveRole = "writer" | "viewer";

// ── Client → server ──────────────────────────────────────────
// Binary frames: PCM16LE mono 16 kHz audio (writer only).

/** End the session: the last audio is transcribed, then every socket closes with `stopped`. */
export interface MeetingLiveStopMessage {
  type: "stop";
}

/**
 * Before the first frame of a reconnected writer: the recording clock where
 * this audio starts. Moves the live clock forward (never back) over audio the
 * live session did not hear; the batch chunks cover that gap.
 */
export interface MeetingLiveResumeMessage {
  type: "resume";
  offsetMs: number;
}

/**
 * KV-2: which source the audio that follows comes from, for a recording of
 * the microphone and a call: sent when it changes, and before the first frame
 * of a connection. `null`: neither is active. A recording of one source never
 * sends it, and its segments have no speaker.
 */
export interface MeetingLiveSourceMessage {
  type: "source";
  source: AudioSource | null;
}

export type MeetingLiveClientMessage = MeetingLiveStopMessage | MeetingLiveResumeMessage | MeetingLiveSourceMessage;

// ── Server → client ──────────────────────────────────────────

export interface MeetingLiveReadyMessage {
  type: "ready";
  role: MeetingLiveRole;
  /** Where the live clock stands: the offset the next audio frame starts at. */
  clockMs: number;
}

/**
 * Text that may still change (streaming providers only). Never stored; the
 * `segment` for the same range replaces it.
 */
export interface MeetingLiveInterimMessage {
  type: "interim";
  startMs: number;
  endMs: number;
  text: string;
}

/**
 * A final segment, stored in the transcript with `source = live`. One with a
 * `seq` that came before says that line again: its text was put right (KW-5).
 */
export interface MeetingLiveSegmentMessage {
  type: "segment";
  seq: number;
  startMs: number;
  endMs: number;
  text: string;
  /** KV-2: `me`, `them` or null; absent from an older server. */
  speaker?: string | null;
  source: "live";
}

export const MEETING_LIVE_ERROR_CODES = [
  /** A viewer sent audio or `stop`. */
  "read_only",
  /** A frame that is not whole 16-bit samples, or larger than the cap. */
  "bad_frame",
  /** A text message that is not one of the client messages. */
  "bad_message",
  /** `resume` after audio, or an offset that is not a number. */
  "bad_resume",
  /** Speech-to-text failed for a stretch; the batch chunks will cover it. */
  "transcription_failed",
  /** Transcription fell behind and dropped audio; the batch chunks will cover it. */
  "behind",
] as const;

export type MeetingLiveErrorCode = (typeof MEETING_LIVE_ERROR_CODES)[number];

export interface MeetingLiveErrorMessage {
  type: "error";
  code: MeetingLiveErrorCode;
  /** KG-7: why a streaming provider stopped (its close code, reason or error), when known. No user data. */
  detail?: string;
}

export const MEETING_LIVE_CLOSE_REASONS = [
  /** The writer sent `stop`, or the meeting was stopped. */
  "stopped",
  /** No audio for MEETING_LIVE_IDLE_MS. */
  "idle",
  /** The session reached MEETING_LIVE_MAX_SESSION_MS. */
  "max_duration",
  /** The edge found the token no longer valid. */
  "token_revoked",
  /** KW-2: someone in the meeting stopped the recording. It cannot be resumed. */
  "participant_stopped",
  /** KW-3: a rule of the workspace does not let this meeting be recorded, or asks for a confirmation first. */
  "recording_refused",
  /** KW-4: the workspace keeps the transcript to who made or recorded the meeting, and this is not them. */
  "transcript_private",
] as const;

export type MeetingLiveCloseReason = (typeof MEETING_LIVE_CLOSE_REASONS)[number];

/** Sent just before the server closes a socket; the close frame carries the same reason. */
export interface MeetingLiveClosedMessage {
  type: "closed";
  reason: MeetingLiveCloseReason;
}

export type MeetingLiveServerMessage =
  | MeetingLiveReadyMessage
  | MeetingLiveInterimMessage
  | MeetingLiveSegmentMessage
  | MeetingLiveErrorMessage
  | MeetingLiveClosedMessage;

/** WebSocket close codes the server uses (4000–4999 is the application range). */
export const MEETING_LIVE_CLOSE_CODES: Record<MeetingLiveCloseReason, number> = {
  stopped: 4000,
  idle: 4001,
  max_duration: 4002,
  token_revoked: 4401,
  participant_stopped: 4003,
  recording_refused: 4005,
  // Not allowed, as the edge says it: clients stop there already.
  transcript_private: 4403,
};
