// Workers AI Deepgram Flux as a live stream (KG-6) — OFF BY DEFAULT.
//
// What the installed @cloudflare/workers-types (4.20260702.1) declare, and
// all this relies on:
//   - `Ai.run(model, inputs, options: AiOptions & { websocket: true }):
//     Promise<Response>` — "Establish websocket connections, only works for
//     supported models".
//   - `"@cf/deepgram/flux"` takes `{ encoding: "linear16"; sample_rate:
//     string; eot_threshold?; eager_eot_threshold?; eot_timeout_ms?; keyterm?;
//     mip_opt_out?; tag? }`, and its output "will be returned as websocket
//     messages": `{ event?: "Update" | "StartOfTurn" | "EagerEndOfTurn" |
//     "TurnResumed" | "EndOfTurn"; turn_index?; audio_window_start?;
//     audio_window_end? (seconds); transcript?; words?; … }`.
// The public docs do not show the session from a Worker; how the stream is
// ended (here: a `{"type":"CloseStream"}` text message, as Deepgram's own API
// takes, then closing the socket) is a guess until it runs on stage. Flux is
// English only. Switch it on with `MEETINGS_LIVE_PROVIDER=workers-ai-stream`
// after a deploy test (see the runbook); a failed stream falls back to
// whisper-window for the rest of its session.

import type { StreamOptions, StreamSegment, TranscriberStream } from "./stream.js";
import type { AiBinding, Transcriber } from "./transcriber.js";
import { createWorkersAiTranscriber } from "./workers-ai.js";

export const FLUX_MODEL = "@cf/deepgram/flux";

/** How long `finish` waits for the last turn after the stream is told to end. */
export const FLUX_FINISH_WAIT_MS = 5_000;

interface FluxMessage {
  event?: string;
  turn_index?: number;
  audio_window_start?: number;
  audio_window_end?: number;
  transcript?: string;
}

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Turns Flux's messages into segments. A turn's start is the window start of
 * the first message of that turn; `EndOfTurn` is final, everything else with
 * text is an interim.
 */
export function createFluxReader(): (raw: unknown) => StreamSegment | null {
  const turnStarts = new Map<number, number>();
  return (raw) => {
    let message: FluxMessage;
    try {
      message = (typeof raw === "string" ? JSON.parse(raw) : raw) as FluxMessage;
    } catch {
      return null;
    }
    if (!message || typeof message !== "object") return null;
    const turn = typeof message.turn_index === "number" ? message.turn_index : -1;
    const start = seconds(message.audio_window_start);
    const end = seconds(message.audio_window_end);
    if (start !== null && !turnStarts.has(turn)) turnStarts.set(turn, start);
    const text = typeof message.transcript === "string" ? message.transcript.trim() : "";
    if (text.length === 0 || end === null) return null;
    const turnStart = turnStarts.get(turn) ?? start ?? end;
    const final = message.event === "EndOfTurn";
    if (final) turnStarts.delete(turn);
    return { startMs: Math.round(turnStart * 1000), endMs: Math.round(end * 1000), text, final };
  };
}

/** The slice of a Workers WebSocket this uses (the provider's, from the binding). */
interface ProviderSocket {
  accept(): void;
  send(data: ArrayBuffer | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close" | "error", listener: () => void): void;
}

/** Whisper for chunks, plus Flux for `stream()`. */
export function createWorkersAiStreamTranscriber(ai: AiBinding): Transcriber {
  const whisper = createWorkersAiTranscriber(ai);
  return {
    transcribe: (audio, opts) => whisper.transcribe(audio, opts),
    async stream(opts: StreamOptions): Promise<TranscriberStream> {
      const response = (await ai.run(
        FLUX_MODEL,
        { encoding: "linear16", sample_rate: String(opts.sampleRate) },
        { websocket: true },
      )) as { webSocket?: ProviderSocket | null } | null;
      const socket = response?.webSocket;
      if (!socket) throw new Error("Workers AI answered no WebSocket");
      socket.accept();

      const read = createFluxReader();
      let finished = false;
      let closed!: () => void;
      const whenClosed = new Promise<void>((resolve) => {
        closed = resolve;
      });
      socket.addEventListener("message", (event) => {
        const segment = read(event.data);
        if (segment) opts.onSegment(segment);
      });
      const onEnd = (): void => {
        closed();
        if (!finished) opts.onError();
        finished = true;
      };
      socket.addEventListener("close", onEnd);
      socket.addEventListener("error", onEnd);

      return {
        send(pcm) {
          if (!finished) socket.send(pcm);
        },
        async finish() {
          if (finished) return;
          finished = true;
          try {
            socket.send(JSON.stringify({ type: "CloseStream" }));
          } catch {
            // Already closing.
          }
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            whenClosed,
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, FLUX_FINISH_WAIT_MS);
            }),
          ]);
          if (timer !== undefined) clearTimeout(timer);
          try {
            socket.close(1000, "done");
          } catch {
            // Already closed.
          }
        },
      };
    },
  };
}
