"use client";

import { MEET_NAMES_ASK_MS } from "@saas/contracts/meetings-names";
import { MeetNamesReader } from "@/lib/meetings/meet-names";
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@saas/contracts/auth";
import type { PublicMeeting, RecordingVerdict } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { AudioStoreFullError, audioStoreFor, hasRoomFor, keepChunk } from "@/lib/meetings/audio-store";
import { captureErrorText, CaptureError, createMediaRecorder, recordingSupport, startCapture, type Capture } from "@/lib/meetings/capture";
import { ChunkRecorder } from "@/lib/meetings/chunk-recorder";
import { LiveSocket, liveSocketUrl } from "@/lib/meetings/live-socket";
import { liveToSegment, type LiveTranscriptStore } from "@/lib/meetings/live-transcript";
import {
  ackNativeChunk,
  nativeAudioStatus,
  nativeStartErrorText,
  offersCallAudio,
  startNativeSession,
  systemAudioNote,
  tauriBridge,
  type NativeSession,
  type NativeStatus,
} from "@/lib/meetings/native-capture";
import { isDesktopApp } from "@/lib/desktop";
import { readDeviceTranscription } from "@/lib/local-state";
import {
  deviceToSegments,
  deviceTranscriptBody,
  deviceTranscriptKey,
  deviceTranscriptOp,
  shouldTranscribeOnDevice,
} from "@/lib/meetings/device-transcription";
import {
  CHUNK_MS,
  isCapturing,
  nextPhase,
  phaseFromServer,
  pollDelayMs,
  resumeSeq,
  type MeetingEvent,
  type MeetingPhase,
} from "@/lib/meetings/meeting-flow";
import { recordingRefusal, type RecordingRefusal } from "@/lib/meetings/rules";
import { deferRecording, isNetworkError, onRecordingRefused, maxPendingSeq, overlayMeeting } from "@/lib/meetings/offline-meeting";
import { SlideQueue } from "@/lib/meetings/slide-queue";
import { nativeSlides } from "@/lib/meetings/native-slides";
import type { SlideCapture } from "@/lib/meetings/slide-capture";
import type { SlidesState } from "@/lib/meetings/slides";
import { UploadQueue, type ChunkView, type RecordedChunk } from "@/lib/meetings/upload-queue";
import { audioStoreOf, outboxFor } from "@/lib/outbox-runtime";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { localDay } from "@/lib/todos";
import { browserSocket } from "./use-live-transcript";
import { useMeetingPrefs } from "./use-meeting-prefs";
import { useSetMeeting } from "./use-meetings";

/**
 * One meeting's recording on this page (KG-5): capture, chunking, uploads,
 * Stop, and the wait for the transcript. The rules are in lib/meetings
 * (tested without a DOM); this hook wires them to the browser and the API.
 *
 *   start   consent is the caller's; open the mic (and a tab), rotate a
 *           recorder every 30 s, queue each chunk for upload
 *   stop    end the last chunk, wait for every upload, then POST …/stop;
 *           failed chunks hold Stop until they are retried or let go
 *   after   poll the meeting (3 s, then 15 s after 2 min) until ready/failed
 *   live    (KG-7) beside the chunks, a PCM tap on the mix feeds the live
 *           socket (lib/meetings/live-socket.ts) as the writer; its segments
 *           go into the page's LiveTranscriptStore, which the panel shows.
 *           Without a token, an AudioWorklet or a connection, recording goes
 *           on with the chunks alone.
 *   offline (KG-10, design §10) online, chunks go straight up as above. A
 *           chunk recorded while the device is offline, or whose upload
 *           fails for want of a network, is kept in the audio store
 *           (`keeper:<usr>:<org>:audio`) with an `audio.upload` op in the
 *           workspace's outbox, under the key it was (or would have been)
 *           sent with; from then on every chunk of this recording does the
 *           same, and Stop is a `meeting.stop` op after them, so the server
 *           hears Stop only after the last chunk. A meeting made on this
 *           device whose create has not landed records that way from the
 *           start. The live socket is not tried while offline (no reconnect
 *           storm); it tries again when the browser says `online`.
 *   native  (KG-11) inside the desktop app, the shell captures the mic and
 *           the call's audio and makes the chunks (lib/meetings/native-capture.ts);
 *           they take exactly the path above (straight up online, the audio
 *           store and the outbox otherwise), and each is acknowledged to the
 *           shell — deleted from its disk — only once it is safe: uploaded
 *           (2xx) or kept in the audio store with its `audio.upload` op.
 *           `shareTab` means "the call's audio" there. Elsewhere, the browser
 *           path.
 *   slides  (KY-1) with a tab or window shared and the member's word, a
 *           picture of each slide goes up beside the chunks (slide-capture.ts,
 *           slide-queue.ts). They wait in memory for the network, not on the
 *           device, and what has not gone up when the recording stops is let go.
 *   device  (KG-12) inside the desktop app with the speech model downloaded
 *           and "Transcribe on this device" on, the shell transcribes each
 *           chunk (whisper.cpp). Its segments show in the panel as they are
 *           made, offline too, and go up INSTEAD of the audio: online
 *           `PUT …/transcript/device/{seq}`, otherwise a `transcript.device`
 *           op in the outbox (segments in the op; no audio is kept for it).
 *           The audio is then deleted from the disk without ever being
 *           sent. A chunk the shell could not transcribe takes the audio
 *           path. No live socket is opened for such a recording (it would
 *           stream the audio to the server), and the sends go one at a time
 *           in seq order, so the server's offsets are those of the chunks
 *           before. Not metered.
 *
 * Leaving the page while recording asks first (beforeunload); unmounting the
 * screen (in-app navigation) finishes the recording in the background and
 * releases the microphone.
 */

/** What a session uses of its capture: the browser's (capture.ts) or the shell's (native-capture.ts). */
type SessionCapture = Pick<Capture, "level" | "tapPcm" | "release">;

interface Session {
  meetNames: MeetNamesReader | null;
  /** KY-1. */
  slides: { capture: SlideCapture; queue: SlideQueue } | null;
  capture: SessionCapture;
  recorder: Pick<ChunkRecorder, "stop">;
  queue: UploadQueue;
  startedAt: number;
  liveSocket: LiveSocket | null;
  stopTap: (() => Promise<void>) | null;
  flags: RecordingFlags;
  /** KW-2: forget a chunk the server will not take: the shell's copy of it too. */
  discard: (seq: number) => Promise<void>;
  /** Removes the `online` listener. */
  offOnline: () => void;
}

interface RecordingFlags {
  /** KG-10: this recording's chunks go to the device and the outbox. */
  deferred: boolean;
  /** KG-10: the member was told the device is full. */
  toldFull: boolean;
  /** KW-2: someone in the meeting stopped it: nothing more is sent or kept. */
  halted: boolean;
}

/** Stop the PCM tap (its last frame goes out), then the live socket. */
async function endLive(s: Session): Promise<void> {
  s.offOnline();
  try {
    await s.stopTap?.();
  } catch {
    // The context may already be closed.
  }
  await s.liveSocket?.stop();
}

function browserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** A meeting just made here waits this long for its create to land before recording goes to the device. */
const CREATE_WAIT_MS = 5_000;

/** KW-2: how often a recording without a live socket asks whether it was stopped. */
const STOPPED_POLL_MS = 10_000;

/** KY-1: how long Stop waits for slides still on their way. */
const SLIDES_FINISH_MS = 5_000;

/** Whether the meeting's create, or (KW-3) what its member confirmed, still waits here: the recording follows it. */
function mustGoFirst(outbox: ReturnType<typeof outboxFor>, meetingId: string): boolean {
  if (!outbox) return false;
  return outbox.isPendingCreate(meetingId) || outbox.waiting.some((e) => e.op.kind === "meeting.confirm" && e.op.id === meetingId);
}

export interface MeetingRecording {
  phase: MeetingPhase;
  /**
   * What this browser can do. Inside the desktop app with native recording
   * (KG-11), `native` is the shell's status and `tabAudio` means the call's
   * audio.
   */
  support: { contentType: string | null; tabAudio: boolean; native: NativeStatus | null };
  elapsedMs: number;
  /** Input level, 0..1, while recording. */
  level: number;
  chunks: ChunkView[];
  /** The tab's audio is in the mix. */
  hasTabAudio: boolean;
  /** True while the microphone is being opened. */
  starting: boolean;
  /** Stop is waiting on chunks that failed to upload. */
  stopBlocked: boolean;
  /** KG-10: this recording's chunks are kept on the device until the network is back. */
  deferred: boolean;
  /** KW-3: the rule that ended this recording, until it has been read. */
  refusedBy: RecordingVerdict | null;
  readRefusal(): void;
  /** KY-1: whether slides are kept, and why not. */
  slides: SlidesState;
  start(opts: { shareTab: boolean; slides?: boolean }): Promise<void>;
  /** KY-1: keep no more slides of this recording. */
  stopSlides(): void;
  stop(): Promise<void>;
  retryChunk(seq: number): void;
  /** Stop is blocked: send the failed chunks again. */
  retryFailed(): Promise<void>;
  /** Stop is blocked: finish without the failed chunks. */
  finishAnyway(): Promise<void>;
}

export function useMeetingRecording(orgId: string, meeting: PublicMeeting, live: LiveTranscriptStore): MeetingRecording {
  const { client, target, token } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const setMeeting = useSetMeeting(orgId);
  // KV-3: the language a recording made on this device is transcribed in.
  const prefs = useMeetingPrefs(orgId);
  const meetingId = meeting.id;
  const pageId = meeting.pageId;
  const title = meeting.title;

  const [phase, setPhase] = React.useState<MeetingPhase>(() => phaseFromServer(meeting.state));
  const phaseRef = React.useRef(phase);
  const dispatch = React.useCallback((event: MeetingEvent) => {
    const next = nextPhase(phaseRef.current, event);
    phaseRef.current = next;
    setPhase(next);
  }, []);

  // The server's state, when it changes from elsewhere.
  React.useEffect(() => {
    dispatch({ type: "server", state: meeting.state });
  }, [meeting.state, dispatch]);

  const [browserSupport] = React.useState(() => recordingSupport());
  // Inside the desktop app: the shell's native recording, when it grants it (KG-11).
  const [nativeStatus, setNativeStatus] = React.useState<NativeStatus | null>(null);
  React.useEffect(() => {
    if (!isDesktopApp()) return;
    let alive = true;
    void nativeAudioStatus().then((status) => {
      if (alive) setNativeStatus(status);
    });
    return () => {
      alive = false;
    };
  }, []);
  const support = React.useMemo(
    () =>
      nativeStatus
        ? // The phone app (KG-13) records the microphone only: no call-audio switch.
          { contentType: nativeStatus.contentType, tabAudio: offersCallAudio(nativeStatus), native: nativeStatus }
        : { ...browserSupport, native: null },
    [browserSupport, nativeStatus],
  );
  const [elapsedMs, setElapsed] = React.useState(0);
  const [level, setLevel] = React.useState(0);
  const [chunks, setChunks] = React.useState<ChunkView[]>([]);
  const [hasTabAudio, setHasTabAudio] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [stopBlocked, setStopBlocked] = React.useState(false);
  const [deferred, setDeferred] = React.useState(false);
  const [slides, setSlides] = React.useState<SlidesState>({ kind: "off" });
  const meetNamesTaken = prefs.data?.meetNames ?? false;
  const session = React.useRef<Session | null>(null);
  const stoppedAt = React.useRef<number>(0);

  const userId = () => qc.getQueryData<AuthUser>(qk.profile())?.id ?? null;

  /** The meeting with the ops still waiting on this device laid over it (KG-10). */
  const showMeeting = React.useCallback(
    (m: PublicMeeting) => {
      const waiting = outboxFor(orgId)?.waiting ?? [];
      setMeeting(overlayMeeting(m, waiting, m.pageId) ?? m);
    },
    [orgId, setMeeting],
  );

  /** Keep a chunk on the device and queue its upload behind the meeting's other ops (KG-10). */
  const spill = React.useCallback(
    async (s: RecordingFlags, seq: number, chunk: RecordedChunk, key: string): Promise<"saved"> => {
      const outbox = outboxFor(orgId);
      if (!outbox) throw Object.assign(new Error("No outbox"), { code: "device_unavailable" });
      try {
        await keepChunk(audioStoreOf(orgId) ?? audioStoreFor(userId(), orgId), {
          meetingId,
          seq,
          bytes: await chunk.body.arrayBuffer(),
          durationMs: chunk.durationMs,
          contentType: chunk.contentType,
          createdAt: Date.now(),
        });
      } catch (err) {
        if (err instanceof AudioStoreFullError) {
          if (!s.toldFull) toast("This device is holding all the recording it can (6 hours or 500 MB). Reconnect to keep recording.");
          s.toldFull = true;
          throw err;
        }
        throw Object.assign(new Error("The device would not keep the recording"), { code: "device_unavailable" });
      }
      await outbox.enqueue(
        {
          kind: "audio.upload",
          id: meetingId,
          pageId,
          seq,
          durationMs: chunk.durationMs,
          contentType: chunk.contentType,
          ...(chunk.activity ? { activity: chunk.activity } : {}),
          ...(chunk.oneSource ? { oneSource: true as const } : {}),
          ...(chunk.names ? { names: chunk.names } : {}),
        },
        { label: title },
        { idempotencyKey: key },
      );
      return "saved";
    },
    // userId() reads the cache when called.
    [meetingId, orgId, pageId, title, toast],
  );

  // False once the screen is gone: a microphone opened after that is nobody's.
  const here = React.useRef(true);
  React.useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // --- Refused by the server: stopped by someone in the meeting (KW-2), or by a rule (KW-3) ---

  const stopOnServerRef = React.useRef<(viaOutbox: boolean) => Promise<PublicMeeting | null>>(async () => null);
  const [refusedBy, setRefusedBy] = React.useState<RecordingVerdict | null>(null);

  /**
   * Let go of the microphone at once, and of everything not yet sent: the
   * server takes none of it. Then show what the server says of the meeting.
   */
  const halt = React.useCallback(async (refusal: RecordingRefusal) => {
    const s = session.current;
    if (!s || s.flags.halted) return;
    s.flags.halted = true;
    session.current = null;
    s.slides?.capture.stop();
    s.slides?.queue.dispose();
    const unsent = s.queue.chunks.filter((c) => c.status !== "uploaded" && c.status !== "saved").map((c) => c.seq);
    s.queue.dispose();
    // Stop first, and only then let go: the desktop's shell stops capturing on
    // the first and says what is left on disk before the second. Not awaited:
    // it may first finish writing down a chunk.
    void Promise.resolve(s.recorder.stop())
      .catch(() => undefined)
      .finally(() => s.capture.release());
    setChunks([]);
    setLevel(0);
    setStopBlocked(false);
    live.setConnection(null, null, null);
    // Said at once; the server's own word follows.
    stoppedAt.current = Date.now();
    dispatch({ type: "halted", state: "transcribing" });
    const current = qc.getQueryData<PublicMeeting | null>(qk.meetingByPage(orgId, pageId));
    if (refusal.by === "rule") setRefusedBy(refusal.rule);
    else if (current) setMeeting({ ...current, state: "transcribing", stoppedByParticipant: true });
    await Promise.all([endLive(s), ...unsent.map((seq) => s.discard(seq).catch(() => undefined))]);
    live.setRecordingHere(false);
    let fresh: PublicMeeting | null = null;
    for (let tries = 0; !fresh && tries < 3; tries += 1) {
      if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 2_000 * tries));
      fresh = await client.meetings.get(orgId, meetingId).then((r) => r.meeting, () => null);
    }
    // A rule ends no meeting: what was taken before it is finished here. One
    // with nothing taken stays as it was, for when the rule is gone.
    if (refusal.by === "rule" && fresh?.state === "recording") fresh = (await stopOnServerRef.current(false)) ?? fresh;
    if (fresh) showMeeting(fresh);
    // Not reached: back to where Record and Stop are offered.
    const state = fresh?.state ?? (refusal.by === "rule" ? (current?.state ?? "recording") : null);
    if (state) dispatch({ type: "server", state });
  }, [client, dispatch, live, meetingId, orgId, pageId, qc, setMeeting, showMeeting]);
  const haltRef = React.useRef(halt);
  haltRef.current = halt;

  // KW-3: a chunk that went through the outbox is refused there.
  React.useEffect(() => onRecordingRefused((e) => (e.meetingId === meetingId ? void haltRef.current(e.refusal) : undefined)), [meetingId]);

  // However the app hears of it: a chunk that went through the outbox is
  // refused there, and the meeting read again says it was stopped.
  const stoppedForUs = meeting.stoppedByParticipant ?? false;
  React.useEffect(() => {
    if (stoppedForUs && phase === "recording") void haltRef.current({ by: "participant" });
  }, [stoppedForUs, phase]);

  // The live socket says it at once. Without one (offline before, transcribed
  // on this device), ask.
  React.useEffect(() => {
    if (phase !== "recording") return;
    let asking = false;
    const id = window.setInterval(() => {
      if (asking || !browserOnline() || session.current?.liveSocket?.state === "live" || outboxFor(orgId)?.isPendingCreate(meetingId)) return;
      asking = true;
      void client.meetings
        .get(orgId, meetingId)
        .then((r) => (r.meeting.stoppedByParticipant ? haltRef.current({ by: "participant" }) : undefined), () => undefined)
        .finally(() => {
          asking = false;
        });
    }, STOPPED_POLL_MS);
    return () => window.clearInterval(id);
  }, [phase, client, orgId, meetingId]);

  // --- Start ---------------------------------------------------------------

  const start = React.useCallback(
    async ({ shareTab, slides: keepSlides = false }: { shareTab: boolean; slides?: boolean }) => {
      if (session.current || starting || !here.current) return;
      if (phaseRef.current !== "idle" && phaseRef.current !== "interrupted") return;
      setStarting(true);

      // KG-10: a meeting made here a moment ago: give its create a few seconds
      // to land, so an online recording goes straight up (and live).
      const outbox = outboxFor(orgId);
      if (outbox?.isPendingCreate(meetingId) && browserOnline()) {
        await Promise.race([
          outbox.whenCreated(meetingId, { failOffline: true }).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, CREATE_WAIT_MS)),
        ]);
      }
      const meetingPending = mustGoFirst(outbox, meetingId);
      const startDeferred = deferRecording({ online: browserOnline(), meetingPending, latched: false });
      if (startDeferred) {
        const usage = await (audioStoreOf(orgId) ?? audioStoreFor(userId(), orgId))
          .usage()
          .catch(() => null);
        if (usage && !hasRoomFor(usage, { bytes: 0, durationMs: CHUNK_MS })) {
          setStarting(false);
          toast("This device is holding all the recording it can (6 hours or 500 MB). Reconnect to record more.");
          return;
        }
      }

      // A meeting that already has chunks (it was interrupted) goes on past
      // them — past those still waiting on this device too (KG-10).
      const fromServer = meeting.state === "recording" ? resumeSeq(meeting.startedAt, Date.now(), CHUNK_MS) : 0;
      const firstSeq = Math.max(fromServer, maxPendingSeq(outbox?.waiting ?? [], meetingId) + 1);
      const nonce = Date.now().toString(36);
      const state: RecordingFlags = { deferred: startDeferred, toldFull: false, halted: false };
      // Inside the desktop app with native recording (KG-11): the shell's status and bridge.
      const nativeNow = isDesktopApp() ? (nativeStatus ?? (await nativeAudioStatus())) : null;
      const bridge = nativeNow ? tauriBridge() : null;
      /** KG-11: the chunk is safe (uploaded, or kept with its op): the shell may delete its copy. */
      const handedOff = async (seq: number) => {
        if (bridge) await ackNativeChunk(bridge, meetingId, seq);
      };
      /** KW-2: the meeting takes no more: the chunk goes, here too, and the recording ends. */
      const refusedForGood = async (seq: number, refusal: RecordingRefusal) => {
        await handedOff(seq).catch(() => undefined);
        await haltRef.current(refusal);
      };
      /** KW-2: an upload lost to the network while the recording was being stopped is not kept for later. */
      const dropHalted = async (seq: number): Promise<never> => {
        await handedOff(seq).catch(() => undefined);
        throw Object.assign(new Error("The recording was stopped"), { code: "recording_stopped", status: 409 });
      };
      // KG-12: transcribe this recording on the device (the model is there and the switch on).
      const onDevice = bridge !== null && shouldTranscribeOnDevice(nativeNow, readDeviceTranscription());
      /** KG-12: a chunk's device transcript, straight up or (offline) into the outbox. */
      const sendDevice = async (
        seq: number,
        chunk: RecordedChunk & { device: NonNullable<RecordedChunk["device"]> },
      ): Promise<void | "saved"> => {
        const key = deviceTranscriptKey(meetingId, nonce, seq);
        const pending = mustGoFirst(outboxFor(orgId), meetingId);
        if (!deferRecording({ online: browserOnline(), meetingPending: pending, latched: state.deferred })) {
          try {
            const res = await client.meetings.putDeviceTranscript(
              orgId,
              meetingId,
              seq,
              deviceTranscriptBody(chunk.durationMs, chunk.device.segments, chunk.activity),
              { idempotencyKey: key },
            );
            showMeeting(res.meeting);
            await handedOff(seq);
            return;
          } catch (err) {
            const refusal = recordingRefusal(err);
            if (refusal) void refusedForGood(seq, refusal);
            if (!isNetworkError(err)) throw err;
          }
        }
        if (!state.deferred) {
          state.deferred = true;
          setDeferred(true);
        }
        if (state.halted) return dropHalted(seq);
        const outbox = outboxFor(orgId);
        if (!outbox) throw Object.assign(new Error("No outbox"), { code: "device_unavailable" });
        await outbox.enqueue(
          deviceTranscriptOp(meetingId, pageId, seq, chunk.durationMs, chunk.device.segments, chunk.activity),
          { label: title },
          { idempotencyKey: key },
        );
        // Queued with its text: the audio is not needed, here or anywhere.
        await handedOff(seq);
        return "saved";
      };
      // KG-12: one send at a time, in seq order, so each chunk's offset on the
      // server counts every chunk before it.
      let inOrder: Promise<unknown> = Promise.resolve();
      const serial = <T,>(send: () => Promise<T>): Promise<T> => {
        const next = inOrder.then(send, send);
        inOrder = next.catch(() => undefined);
        return next;
      };
      const queue = new UploadQueue(
        async (seq, chunk) => {
          if (onDevice) {
            const { device } = chunk;
            if (device) return serial(() => sendDevice(seq, { ...chunk, device }));
            return serial(() => sendAudio(seq, chunk));
          }
          return sendAudio(seq, chunk);
        },
        { onChange: setChunks },
      );
      /** A chunk's audio, straight up or (offline) into the audio store and the outbox (KG-5, KG-10). */
      async function sendAudio(seq: number, chunk: RecordedChunk): Promise<void | "saved"> {
        {
          // (A block of its own: this was the queue's upload before KG-12.)
          const key = `audio-${meetingId}-${nonce}-${seq}`;
          const pending = mustGoFirst(outboxFor(orgId), meetingId);
          if (!deferRecording({ online: browserOnline(), meetingPending: pending, latched: state.deferred })) {
            try {
              const res = await client.meetings.uploadAudio(
                orgId,
                meetingId,
                seq,
                chunk.body,
                { durationMs: chunk.durationMs, contentType: chunk.contentType, ...(chunk.activity ? { activity: chunk.activity } : {}), ...(chunk.oneSource ? { oneSource: true } : {}), ...(chunk.names ? { names: chunk.names } : {}) },
                { idempotencyKey: key },
              );
              showMeeting(res.meeting);
              await handedOff(seq);
              return;
            } catch (err) {
              const refusal = recordingRefusal(err);
            if (refusal) void refusedForGood(seq, refusal);
              // The server's answer stands; only a lost network sends it to the device.
              if (!isNetworkError(err)) throw err;
            }
          }
          if (!state.deferred) {
            state.deferred = true;
            setDeferred(true);
          }
          if (state.halted) return dropHalted(seq);
          // Throws unless the chunk and its op are both kept: only then is it safe.
          const saved = await spill(state, seq, chunk, key);
          await handedOff(seq);
          return saved;
        }
      }
      setChunks([]);
      setSlides({ kind: "off" });

      let capture: SessionCapture;
      let slideCapture: SlideCapture | null = null;
      let slideQueue: SlideQueue | null = null;
      let recorder: Pick<ChunkRecorder, "start" | "stop">;
      let tabAudio = false;
      // KV-8: said only once it is known that no call is in the recording.
      let oneSource = false;
      // KV-9: who Google Meet shows speaking, where the extension is there to say.
      let meetNames: MeetNamesReader | null = null;
      /** KY-1: where slides go, and what is said when none are kept any more. */
      const openSlides = () => {
        const none = (why: Extract<SlidesState, { kind: "none" }>["why"]) => {
          slideCapture?.stop();
          setSlides({ kind: "none", why, kept: slideQueue?.kept ?? 0 });
        };
        const sending = new SlideQueue(
          async (slide) => {
            await client.meetings.addSnapshot(orgId, meetingId, slide.picture, { atMs: slide.atMs, hash: slide.hash }, { idempotencyKey: `slide-${meetingId}-${nonce}-${slide.atMs}` });
          },
          {
            kept: (kept) => {
              setSlides((now) => (now.kind === "off" ? now : { ...now, kept }));
              void qc.invalidateQueries({ queryKey: qk.snapshots(orgId, meetingId) });
            },
            refused: (why) => none(why === "over" ? "refused" : why),
          },
          () => browserOnline() && !mustGoFirst(outboxFor(orgId), meetingId),
        );
        return { queue: sending, none };
      };
      const sources = () => (oneSource ? { oneSource: true as const } : {});
      if (nativeNow && bridge) {
        // Native (KG-11): the shell captures and chunks; its chunks join the queue.
        let started: NativeSession;
        try {
          started = await startNativeSession({
            bridge,
            meetingId,
            firstSeq,
            mic: true,
            system: shareTab,
            onChunk: (c) => {
              // KW-2: the last chunk of a recording that was stopped: not even kept.
              if (state.halted) return void handedOff(c.seq).catch(() => undefined);
              queue.add(c.seq, {
                body: c.body,
                durationMs: c.durationMs,
                contentType: c.contentType,
                ...(c.device ? { device: c.device } : {}),
                ...(c.activity ? { activity: c.activity } : {}),
                ...sources(),
              });
            },
            onError: () => toast("A part of the recording couldn't be read. It stays on this computer."),
            // KG-12: the shell transcribes each chunk; its segments show at once.
            transcribe: onDevice,
            language: meeting.language ?? prefs.data?.prefs.language ?? null,
            offsetMs: firstSeq * CHUNK_MS,
            onDeviceSegments: (t) => {
              if (!state.halted) for (const segment of deviceToSegments(t)) live.addSegment(segment);
            },
          });
        } catch (err) {
          queue.dispose();
          setStarting(false);
          toast(nativeStartErrorText(err));
          return;
        }
        const note = systemAudioNote(started.report, nativeNow.platform, shareTab);
        if (note) toast(note);
        capture = started;
        recorder = { start: () => undefined, stop: () => started.stop() };
        tabAudio = started.hasSystemAudio;
        oneSource = !tabAudio;
        // KY-3: of the call's window, where the shell offers it.
        if (shareTab && keepSlides && nativeNow.slides) {
          const { queue: sending, none } = openSlides();
          slideQueue = sending;
          slideCapture = nativeSlides(bridge, meetingId, {
            slide: (slide) => sending.add(slide),
            window: (there) => setSlides((now) => (now.kind === "on" ? { kind: "on", kept: now.kept, looking: !there } : now)),
            over: none,
          });
          setSlides({ kind: "on", kept: 0, looking: true });
        }
        // Screen Recording may have been granted (or refused) just now.
        void nativeAudioStatus(bridge).then((fresh) => {
          if (fresh) setNativeStatus(fresh);
        });
      } else {
        let browserCapture: Capture;
        try {
          browserCapture = await startCapture({ shareTab, slides: shareTab && keepSlides });
        } catch (err) {
          queue.dispose();
          setStarting(false);
          toast(captureErrorText(err instanceof CaptureError ? err.code : "failed"));
          return;
        }
        if (shareTab && !browserCapture.hasTabAudio) toast("No tab audio shared. Recording the microphone.");
        capture = browserCapture;
        recorder = new ChunkRecorder({
          createRecorder: () => createMediaRecorder(browserCapture.stream, browserCapture.contentType),
          contentType: browserCapture.contentType,
          chunkMs: CHUNK_MS,
          onChunk: (c) =>
            queue.add(firstSeq + c.index, {
              body: c.body,
              durationMs: c.durationMs,
              contentType: c.contentType,
              // KV-2: who was loud while this chunk ran.
              ...(browserCapture.activity ? { activity: browserCapture.activity.between(c.startedAt, c.startedAt + c.durationMs) } : {}),
              ...sources(),
              ...(meetNames ? meetNames.take(c.startedAt) : {}),
            }),
          onError: () => toast("A part of the recording failed. Recording goes on."),
        });
        if (shareTab && keepSlides) {
          const { queue: sending, none } = openSlides();
          slideQueue = sending;
          // What has gone up may still be told apart from what is shared now.
          slideCapture = browserCapture.slides({ slide: (slide) => sending.add(slide), over: none });
          if (slideCapture) setSlides({ kind: "on", kept: 0 });
          else none("not_shared");
        }
        browserCapture.onTabEnded(() => toast("Tab audio stopped. Recording the microphone."));
        tabAudio = browserCapture.hasTabAudio;
        oneSource = !tabAudio;
        if (tabAudio && browserCapture.activity && meetNamesTaken) {
          meetNames = new MeetNamesReader(window, (state) => live.setMeetNames(state), () => browserCapture.activity!.lately(MEET_NAMES_ASK_MS) === "call");
          meetNames.start();
        }
      }

      /** The member left while it opened: nothing is recorded. */
      const letGo = () => {
        state.halted = true;
        queue.dispose();
        slideCapture?.stop();
        void Promise.resolve(recorder.stop())
          .catch(() => undefined)
          .finally(() => capture.release());
      };
      if (!here.current) return letGo();

      // The live transcript (KG-7): this tab is the writer. Its segments go
      // to the store; the panel shows them. Not for a meeting the server does
      // not have yet (KG-10): there is no session to join.
      live.setRecordingHere(true);
      live.clearSegments();
      let liveSocket: LiveSocket | null = null;
      let stopTap: (() => Promise<void>) | null = null;
      // KG-12: a recording transcribed on the device streams nothing to the
      // server: its transcript comes from the device, a chunk at a time.
      if (token && !meetingPending && !onDevice) {
        const socket = new LiveSocket({
          url: liveSocketUrl(target.url, orgId, meetingId, "writer"),
          token,
          role: "writer",
          createSocket: browserSocket,
          online: browserOnline,
          onState: (state, reason) => {
            live.setConnection("writer", state, reason);
            if (reason === "participant_stopped") void haltRef.current({ by: "participant" });
            // The socket does not say which rule: ask.
            if (reason === "recording_refused") {
              void client.meetings.checkRecording(orgId, meetingId).then(
                ({ rule }) => (rule && rule.action !== "warn" ? haltRef.current({ by: "rule", rule }) : undefined),
                () => undefined,
              );
            }
          },
          onSegment: (m) => live.addSegment(liveToSegment(m)),
        });
        stopTap = await capture.tapPcm((bytes, source) => socket.send(bytes, source)).catch(() => null);
        if (!here.current) {
          await stopTap?.().catch(() => undefined);
          live.setRecordingHere(false);
          return letGo();
        }
        if (stopTap) {
          liveSocket = socket;
          live.setConnection("writer", "connecting", null);
          socket.open();
        }
      }
      if (!liveSocket) {
        const reason = onDevice ? "on_device" : meetingPending || !browserOnline() ? "no_network" : "unavailable";
        live.setConnection("writer", "offline", reason);
      }
      const onOnline = () => {
        liveSocket?.wake();
        void slideQueue?.flush();
      };
      window.addEventListener("online", onOnline);
      setStarting(false);

      setDeferred(startDeferred);
      const s: Session = {
        capture,
        recorder,
        queue,
        startedAt: Date.now(),
        liveSocket,
        stopTap,
        meetNames,
        slides: slideCapture && slideQueue ? { capture: slideCapture, queue: slideQueue } : null,
        flags: state,
        discard: handedOff,
        offOnline: () => window.removeEventListener("online", onOnline),
      };
      session.current = s;
      setElapsed(0);
      setHasTabAudio(tabAudio);
      setStopBlocked(false);
      recorder.start();
      dispatch({ type: "start" });
      // Last, and on its own: a recording must show whatever becomes of its slides.
      s.slides?.capture.start(s.startedAt, firstSeq * CHUNK_MS);
    },
    [
      client,
      dispatch,
      live,
      meeting.language,
      prefs.data?.prefs.language,
      meetNamesTaken,
      meeting.startedAt,
      meeting.state,
      meetingId,
      nativeStatus,
      orgId,
      showMeeting,
      spill,
      starting,
      target.url,
      toast,
      token,
    ],
  );

  // The clock and the meter, while recording.
  React.useEffect(() => {
    if (phase !== "recording") return;
    const tick = () => {
      const s = session.current;
      if (!s) return;
      setElapsed(Date.now() - s.startedAt);
      setLevel(s.capture.level());
    };
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [phase]);

  // --- Stop ----------------------------------------------------------------

  /**
   * Tell the server the recording is over: straight away, or (KG-10) as a
   * `meeting.stop` op behind the chunks still waiting on this device. Returns
   * the meeting as it is now, or null when it could not be done.
   */
  const stopOnServer = React.useCallback(
    async (viaOutbox: boolean): Promise<PublicMeeting | null> => {
      const outbox = outboxFor(orgId);
      // KV-5: for the notes that write themselves: whose to-dos, for which day.
      const displayName = qc.getQueryData<AuthUser>(qk.profile())?.displayName;
      const about = { day: localDay(new Date()), ...(displayName ? { names: [displayName] } : {}) };
      const queue = async () => {
        if (!outbox) return null;
        await outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId, ...about }, { label: title });
        const current = qc.getQueryData<PublicMeeting | null>(qk.meetingByPage(orgId, pageId)) ?? meeting;
        return overlayMeeting(current, outbox.waiting, pageId) ?? current;
      };
      const queued = viaOutbox || !browserOnline() || (outbox?.hasPendingMeetingOps(meetingId) ?? false);
      try {
        if (queued) return await queue();
        try {
          return (await client.meetings.stop(orgId, meetingId, {}, about)).meeting;
        } catch (err) {
          if (!isNetworkError(err)) return null;
          return await queue();
        }
      } catch {
        return null;
      }
    },
    [client, meeting, meetingId, orgId, pageId, qc, title],
  );

  const finish = React.useCallback(async () => {
    setStopBlocked(false);
    // After the answer below: until then the meeting still reads `recording`,
    // and a panel would open a viewer on it.
    const handBack = () => live.setRecordingHere(false);
    const viaOutbox = session.current?.flags.deferred ?? false;
    const stopped = await stopOnServer(viaOutbox);
    session.current?.queue.dispose();
    session.current = null;
    handBack();
    if (stopped) {
      setMeeting(stopped);
      stoppedAt.current = Date.now();
      dispatch({ type: "stopped", state: stopped.state });
    } else {
      toast("Couldn't stop the meeting. Try again.");
      dispatch({ type: "stop-failed" });
    }
  }, [dispatch, live, setMeeting, stopOnServer, toast]);

  const drainThenFinish = React.useCallback(async () => {
    const s = session.current;
    if (s) {
      const result = await s.queue.drain();
      // KW-2: it was stopped for us meanwhile: nothing left to finish.
      if (s.flags.halted) return;
      if (result.failed > 0) {
        setStopBlocked(true);
        return;
      }
    }
    await finish();
  }, [finish]);

  const stop = React.useCallback(async () => {
    const p = phaseRef.current;
    if (p !== "recording" && p !== "interrupted") return;
    dispatch({ type: "stop" });
    const s = session.current;
    if (s) {
      // KV-9: what was said last is asked for before the last chunk goes.
      await s.meetNames?.finish();
      s.slides?.capture.stop();
      // Not after Stop: the server takes none then.
      const slidesSent = s.slides?.queue.finish(SLIDES_FINISH_MS);
      await s.recorder.stop();
      // The live session transcribes its last audio and closes (up to 3 s);
      // the stored transcript replaces the live view once the meeting is ready.
      await endLive(s);
      s.capture.release();
      setLevel(0);
      const lost = (await slidesSent) ?? 0;
      if (lost > 0) toast(lost === 1 ? "1 slide didn't reach the server in time and may not be kept." : `${lost} slides didn't reach the server in time and may not be kept.`);
      if (s.slides) void qc.invalidateQueries({ queryKey: qk.snapshots(orgId, meetingId) });
    }
    live.setConnection(null, null, null);
    await drainThenFinish();
  }, [dispatch, drainThenFinish, live, meetingId, orgId, qc, toast]);

  const stopSlides = React.useCallback(() => {
    const s = session.current?.slides;
    if (!s) return;
    s.capture.stop();
    setSlides({ kind: "none", why: "turned_off", kept: s.queue.kept });
  }, []);

  const retryFailed = React.useCallback(async () => {
    session.current?.queue.retryFailed();
    await drainThenFinish();
  }, [drainThenFinish]);

  const retryChunk = React.useCallback((seq: number) => session.current?.queue.retry(seq), []);

  // --- After Stop: wait for the transcript ------------------------------------

  React.useEffect(() => {
    if (phase !== "transcribing") return;
    if (stoppedAt.current === 0) stoppedAt.current = Date.now();
    let alive = true;
    let timer: number | undefined;
    const poll = async () => {
      // KG-10: while this meeting's ops wait on the device the server's word
      // is behind ours (it would still say `recording`): the outbox's answers
      // bring the meeting in when they land.
      if (!browserOnline() || outboxFor(orgId)?.hasPendingMeetingOps(meetingId)) {
        schedule();
        return;
      }
      try {
        const { meeting: fresh } = await client.meetings.get(orgId, meetingId);
        if (!alive) return;
        showMeeting(fresh);
        dispatch({ type: "polled", state: fresh.state });
        if (fresh.state === "transcribing") schedule();
      } catch {
        if (alive) schedule();
      }
    };
    const schedule = () => {
      if (!alive) return;
      timer = window.setTimeout(() => void poll(), pollDelayMs(Date.now() - stoppedAt.current));
    };
    schedule();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [phase, client, orgId, meetingId, showMeeting, dispatch]);

  // The transcript is complete: show it. The stored one holds the live
  // segments (and the chunks that filled their gaps); the live copies go once
  // it has arrived.
  React.useEffect(() => {
    if (phase !== "ready") return;
    void qc
      .invalidateQueries({ queryKey: qk.transcript(orgId, meetingId) })
      .then(() => live.clearSegments(), () => undefined);
  }, [phase, qc, orgId, meetingId, live]);

  // --- Leaving --------------------------------------------------------------

  const capturing = isCapturing(phase);
  const uploading = chunks.some((c) => c.status !== "uploaded" && c.status !== "saved" && c.status !== "failed");
  React.useEffect(() => {
    if (!capturing && !uploading) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Older browsers show the prompt only when returnValue is set.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [capturing, uploading]);

  // Leaving the screen: finish the recording in the background, free the mic.
  stopOnServerRef.current = stopOnServer;
  React.useEffect(
    () => () => {
      const s = session.current;
      if (!s) return;
      session.current = null;
      live.setRecordingHere(false);
      live.setConnection(null, null, null);
      void (async () => {
        try {
          s.meetNames?.stop();
          s.slides?.capture.stop();
          const slidesSent = s.slides?.queue.finish(SLIDES_FINISH_MS);
          await s.recorder.stop();
          await endLive(s);
          await slidesSent;
        } finally {
          s.capture.release();
        }
        const result = await s.queue.drain();
        s.queue.dispose();
        if (result.failed === 0) {
          const stopped = await stopOnServerRef.current(s.flags.deferred);
          if (stopped) setMeeting(stopped);
        }
      })();
    },
    // Only on unmount: the session is read through its ref; the meeting and
    // client do not change while this screen is mounted (it is keyed by page).
    [],
  );

  return {
    phase,
    support,
    elapsedMs,
    level,
    chunks,
    hasTabAudio,
    starting,
    stopBlocked,
    deferred,
    slides,
    stopSlides,
    refusedBy,
    readRefusal: () => setRefusedBy(null),
    start,
    stop,
    retryChunk,
    retryFailed,
    finishAnyway: finish,
  };
}
