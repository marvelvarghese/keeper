/**
 * Transcribe on this device (keeper-meetings KG-12, design §8): the desktop
 * app can transcribe a meeting itself, with whisper.cpp and a model the
 * member downloads, so a meeting recorded offline gets its transcript at
 * once, and its audio never leaves the computer.
 *
 *   Settings     "Transcribe on this device" (inside the desktop app only):
 *                download the model (whisper.cpp `ggml-base`, multilingual,
 *                148 MB, from the official Hugging Face repository; the shell
 *                fixes the URL and checks its SHA-256), turn it on or off,
 *                remove it. Nothing is downloaded otherwise.
 *   recording    with the model ready and the switch on, `audio_start` asks
 *                the shell to transcribe each chunk (native-capture.ts); its
 *                segments show in the transcript panel as they are made
 *                (`deviceToSegments`), and are sent instead of the audio
 *                (`PUT …/transcript/device/{seq}`, or a `transcript.device`
 *                op in the outbox while offline, `deviceTranscriptOp`).
 *   the server   stores them with `source: "device"`, counts the chunk as
 *                received and transcribed (no audio, not metered), and the
 *                meeting is `ready` on Stop as usual.
 *
 * The switch is this device's, kept in localStorage (local-state.ts). The
 * shell is reached through the bridge of native-capture.ts; everything here
 * is plain TypeScript, tested with a fake bridge.
 */

import { speakerOf, type AudioActivity } from "@saas/contracts/meetings-activity";
import type {
  DeviceTranscriptSegment,
  PutDeviceTranscriptRequest,
  TranscriptSegment,
} from "@saas/contracts/meetings";
import type { MeetingOutboxOp } from "../outbox";
import {
  MODEL_PROGRESS_EVENT,
  type DeviceChunkTranscript,
  type NativeBridge,
  type NativeStatus,
} from "./native-capture";

/** Where the model stands on this computer. */
export type ModelState = "absent" | "partial" | "ready";

/** `whisper_model_status` (and the answer of download and remove). */
export interface ModelStatus {
  name: string;
  state: ModelState;
  bytesDone: number;
  bytesTotal: number;
  url: string;
  sha256: string;
  downloading: boolean;
}

/** Segment seq = chunk seq × this + index, as the server numbers them. */
export const SEGMENTS_PER_CHUNK = 1000;

/**
 * The model's status, or null when there is no shell or it does not grant
 * the command (a browser, or a desktop build before KG-12): the section is
 * then not shown.
 */
export async function modelStatus(bridge: NativeBridge | null): Promise<ModelStatus | null> {
  if (!bridge) return null;
  try {
    return await bridge.invoke<ModelStatus>("whisper_model_status");
  } catch {
    return null;
  }
}

/**
 * Download the model (the shell resumes a stopped download and checks the
 * file's SHA-256 before keeping it). `onProgress(done, total)` as it goes.
 * Rejects with the shell's reason.
 */
export async function downloadModel(
  bridge: NativeBridge,
  onProgress: (done: number, total: number) => void,
): Promise<ModelStatus> {
  const stop = await bridge
    .listen<{ bytesDone: number; bytesTotal: number }>(MODEL_PROGRESS_EVENT, (p) => onProgress(p.bytesDone, p.bytesTotal))
    .catch(() => null);
  try {
    return await bridge.invoke<ModelStatus>("whisper_model_download");
  } finally {
    await stop?.().catch(() => undefined);
  }
}

/** Delete the model (stopping a download). */
export function removeModel(bridge: NativeBridge): Promise<ModelStatus> {
  return bridge.invoke<ModelStatus>("whisper_model_remove");
}

/** Bytes as the member reads them: "148 MB", "37.5 MB", "820 KB". */
export function formatBytes(n: number): string {
  if (n >= 100e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e6) return `${(Math.round(n / 1e5) / 10).toString()} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${Math.max(0, Math.round(n))} bytes`;
}

/** "37.5 MB of 148 MB (25%)". */
export function progressText(done: number, total: number): string {
  const pct = total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : 0;
  return `${formatBytes(done)} of ${formatBytes(total)} (${pct}%)`;
}

/** What the Settings section shows and offers. */
export interface ModelView {
  /** The line under the heading. */
  line: string;
  /** The main button, or null. */
  action: { label: string; kind: "download" | "resume" } | null;
  /** Remove is offered (a model, or part of one, is on disk). */
  canRemove: boolean;
  /** The on/off switch can be used (the model is ready). */
  canToggle: boolean;
}

export function modelView(
  status: ModelStatus,
  progress: { done: number; total: number } | null,
  error: string | null,
): ModelView {
  const size = formatBytes(status.bytesTotal);
  if (status.downloading || progress) {
    const p = progress ?? { done: status.bytesDone, total: status.bytesTotal };
    return { line: `Downloading the speech model: ${progressText(p.done, p.total)}`, action: null, canRemove: true, canToggle: false };
  }
  const failed = error ? ` The last download failed: ${error}.` : "";
  switch (status.state) {
    case "ready":
      return {
        line: `The speech model (${size}) is on this computer.`,
        action: null,
        canRemove: true,
        canToggle: true,
      };
    case "partial":
      return {
        line: `${progressText(status.bytesDone, status.bytesTotal)} of the speech model downloaded.${failed}`,
        action: { label: "Resume download", kind: "resume" },
        canRemove: true,
        canToggle: false,
      };
    case "absent":
      return {
        line: `Needs a one-time download of the speech model (${size}).${failed}`,
        action: { label: `Download (${size})`, kind: "download" },
        canRemove: false,
        canToggle: false,
      };
  }
}

/** Whether a recording starting now is transcribed here. */
export function shouldTranscribeOnDevice(status: Pick<NativeStatus, "deviceTranscription"> | null, enabled: boolean): boolean {
  return enabled && status?.deviceTranscription === true;
}

/** The shell's segments as the transcript panel's: on the meeting's clock, numbered as the server will. */
export function deviceToSegments(t: Pick<DeviceChunkTranscript, "seq" | "offsetMs" | "segments" | "activity">): TranscriptSegment[] {
  return t.segments
    .filter((s) => s.text.trim().length > 0)
    .slice(0, SEGMENTS_PER_CHUNK)
    .map((s, i) => ({
      seq: t.seq * SEGMENTS_PER_CHUNK + i,
      startMs: t.offsetMs + s.startMs,
      endMs: t.offsetMs + Math.max(s.startMs, s.endMs),
      speaker: t.activity ? speakerOf(t.activity, s.startMs, Math.max(s.startMs, s.endMs)) : null,
      text: s.text.trim(),
      source: "device" as const,
    }));
}

/** A chunk's device transcript as the request body. */
export function deviceTranscriptBody(
  durationMs: number,
  segments: readonly DeviceTranscriptSegment[],
  activity?: readonly AudioActivity[],
): PutDeviceTranscriptRequest {
  return {
    durationMs: Math.max(1, Math.round(durationMs)),
    segments: segments.map((s) => ({ startMs: s.startMs, endMs: s.endMs, text: s.text })),
    ...(activity ? { activity: [...activity] } : {}),
  };
}

/** The outbox op that sends it later (KG-10's queue, KG-12's op). */
export function deviceTranscriptOp(
  meetingId: string,
  pageId: string,
  seq: number,
  durationMs: number,
  segments: readonly DeviceTranscriptSegment[],
  activity?: readonly AudioActivity[],
): Extract<MeetingOutboxOp, { kind: "transcript.device" }> {
  return { kind: "transcript.device", id: meetingId, pageId, seq, ...deviceTranscriptBody(durationMs, segments, activity) };
}

/** The Idempotency-Key of a chunk's device transcript: one per recording and chunk, the same on every retry. */
export function deviceTranscriptKey(meetingId: string, nonce: string, seq: number): string {
  return `device-${meetingId}-${nonce}-${seq}`;
}
