"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { useToast } from "@/components/ui/toast";
import { captureErrorText, CaptureError, createMediaRecorder, recordingSupport, startCapture, type Capture } from "@/lib/meetings/capture";
import { ChunkRecorder } from "@/lib/meetings/chunk-recorder";
import { LiveSocket, liveSocketUrl } from "@/lib/meetings/live-socket";
import { liveToSegment, type LiveTranscriptStore } from "@/lib/meetings/live-transcript";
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
import { UploadQueue, type ChunkView } from "@/lib/meetings/upload-queue";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { browserSocket } from "./use-live-transcript";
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
 *
 * Leaving the page while recording asks first (beforeunload); unmounting the
 * screen (in-app navigation) finishes the recording in the background and
 * releases the microphone.
 */

interface Session {
  capture: Capture;
  recorder: ChunkRecorder;
  queue: UploadQueue;
  startedAt: number;
  liveSocket: LiveSocket | null;
  stopTap: (() => Promise<void>) | null;
}

/** Stop the PCM tap (its last frame goes out), then the live socket. */
async function endLive(s: Session): Promise<void> {
  try {
    await s.stopTap?.();
  } catch {
    // The context may already be closed.
  }
  await s.liveSocket?.stop();
}

export interface MeetingRecording {
  phase: MeetingPhase;
  /** What this browser can do. */
  support: { contentType: string | null; tabAudio: boolean };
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
  start(opts: { shareTab: boolean }): Promise<void>;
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
  const meetingId = meeting.id;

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

  const [support] = React.useState(() => recordingSupport());
  const [elapsedMs, setElapsed] = React.useState(0);
  const [level, setLevel] = React.useState(0);
  const [chunks, setChunks] = React.useState<ChunkView[]>([]);
  const [hasTabAudio, setHasTabAudio] = React.useState(false);
  const [starting, setStarting] = React.useState(false);
  const [stopBlocked, setStopBlocked] = React.useState(false);
  const session = React.useRef<Session | null>(null);
  const stoppedAt = React.useRef<number>(0);

  // --- Start ---------------------------------------------------------------

  const start = React.useCallback(
    async ({ shareTab }: { shareTab: boolean }) => {
      if (session.current || starting) return;
      if (phaseRef.current !== "idle" && phaseRef.current !== "interrupted") return;
      setStarting(true);
      let capture: Capture;
      try {
        capture = await startCapture({ shareTab });
      } catch (err) {
        setStarting(false);
        toast(captureErrorText(err instanceof CaptureError ? err.code : "failed"));
        return;
      }
      if (shareTab && !capture.hasTabAudio) toast("No tab audio shared. Recording the microphone.");

      // The live transcript (KG-7): this tab is the writer. Its segments go
      // to the store; the panel shows them.
      live.setRecordingHere(true);
      live.clearSegments();
      let liveSocket: LiveSocket | null = null;
      let stopTap: (() => Promise<void>) | null = null;
      if (token) {
        const socket = new LiveSocket({
          url: liveSocketUrl(target.url, orgId, meetingId, "writer"),
          token,
          role: "writer",
          createSocket: browserSocket,
          onState: (state, reason) => live.setConnection("writer", state, reason),
          onSegment: (m) => live.addSegment(liveToSegment(m)),
        });
        stopTap = await capture.tapPcm((bytes) => socket.send(bytes)).catch(() => null);
        if (stopTap) {
          liveSocket = socket;
          live.setConnection("writer", "connecting", null);
          socket.open();
        }
      }
      if (!liveSocket) live.setConnection("writer", "offline", "unavailable");
      setStarting(false);

      // A meeting that already has chunks (it was interrupted) goes on past them.
      const firstSeq = meeting.state === "recording" ? resumeSeq(meeting.startedAt, Date.now(), CHUNK_MS) : 0;
      const nonce = Date.now().toString(36);
      const queue = new UploadQueue(
        async (seq, chunk) => {
          const res = await client.meetings.uploadAudio(
            orgId,
            meetingId,
            seq,
            chunk.body,
            { durationMs: chunk.durationMs, contentType: chunk.contentType },
            { idempotencyKey: `audio-${meetingId}-${nonce}-${seq}` },
          );
          setMeeting(res.meeting);
        },
        { onChange: setChunks },
      );
      const recorder = new ChunkRecorder({
        createRecorder: () => createMediaRecorder(capture.stream, capture.contentType),
        contentType: capture.contentType,
        chunkMs: CHUNK_MS,
        onChunk: (c) =>
          queue.add(firstSeq + c.index, { body: c.body, durationMs: c.durationMs, contentType: c.contentType }),
        onError: () => toast("A part of the recording failed. Recording goes on."),
      });
      capture.onTabEnded(() => toast("Tab audio stopped. Recording the microphone."));
      session.current = { capture, recorder, queue, startedAt: Date.now(), liveSocket, stopTap };
      setChunks([]);
      setElapsed(0);
      setHasTabAudio(capture.hasTabAudio);
      setStopBlocked(false);
      recorder.start();
      dispatch({ type: "start" });
    },
    [client, dispatch, live, meeting.startedAt, meeting.state, meetingId, orgId, setMeeting, starting, target.url, toast, token],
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

  const finish = React.useCallback(async () => {
    setStopBlocked(false);
    // After the answer below: until then the meeting still reads `recording`,
    // and a panel would open a viewer on it.
    const handBack = () => live.setRecordingHere(false);
    try {
      const res = await client.meetings.stop(orgId, meetingId);
      setMeeting(res.meeting);
      stoppedAt.current = Date.now();
      session.current?.queue.dispose();
      session.current = null;
      handBack();
      dispatch({ type: "stopped", state: res.meeting.state });
    } catch {
      toast("Couldn't stop the meeting. Try again.");
      session.current?.queue.dispose();
      session.current = null;
      handBack();
      dispatch({ type: "stop-failed" });
    }
  }, [client, dispatch, live, meetingId, orgId, setMeeting, toast]);

  const drainThenFinish = React.useCallback(async () => {
    const s = session.current;
    if (s) {
      const result = await s.queue.drain();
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
      await s.recorder.stop();
      // The live session transcribes its last audio and closes (up to 3 s);
      // the stored transcript replaces the live view once the meeting is ready.
      await endLive(s);
      s.capture.release();
      setLevel(0);
    }
    live.setConnection(null, null, null);
    await drainThenFinish();
  }, [dispatch, drainThenFinish, live]);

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
      try {
        const { meeting: fresh } = await client.meetings.get(orgId, meetingId);
        if (!alive) return;
        setMeeting(fresh);
        dispatch({ type: "polled", state: fresh.state });
        if (fresh.state === "transcribing") schedule();
      } catch {
        if (alive) schedule();
      }
    };
    const schedule = () => {
      timer = window.setTimeout(() => void poll(), pollDelayMs(Date.now() - stoppedAt.current));
    };
    schedule();
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [phase, client, orgId, meetingId, setMeeting, dispatch]);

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
  const uploading = chunks.some((c) => c.status !== "uploaded" && c.status !== "failed");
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
  React.useEffect(
    () => () => {
      const s = session.current;
      if (!s) return;
      session.current = null;
      live.setRecordingHere(false);
      live.setConnection(null, null, null);
      void (async () => {
        try {
          await s.recorder.stop();
          await endLive(s);
        } finally {
          s.capture.release();
        }
        const result = await s.queue.drain();
        s.queue.dispose();
        if (result.failed === 0) {
          await client.meetings
            .stop(orgId, meetingId)
            .then((res) => setMeeting(res.meeting))
            .catch(() => undefined);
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
    start,
    stop,
    retryChunk,
    retryFailed,
    finishAnyway: finish,
  };
}
