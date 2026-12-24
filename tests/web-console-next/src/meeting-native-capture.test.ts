import {
  CHUNK_EVENT,
  DEVICE_SEGMENT_EVENT,
  MODEL_PROGRESS_EVENT,
  NATIVE_COMMANDS,
  SLIDE_EVENT,
  SLIDES_WINDOW_EVENT,
  deviceOf,
  type DeviceChunkTranscript,
  PCM_EVENT,
  SCREEN_RECORDING_EXPLAINER,
  ackNativeChunk,
  base64ToBytes,
  isPhonePlatform,
  offersCallAudio,
  nativeAudioStatus,
  nativeStartErrorText,
  needsScreenRecordingExplainer,
  pcmLevel,
  startNativeSession,
  systemAudioNote,
  tauriBridge,
  wipeNativeAudio,
  type NativeBridge,
  type NativeCaptureReport,
  type NativeChunk,
  type NativeStatus,
  type PendingNativeChunk,
} from "@web-console-next/lib/meetings/native-capture";
import { readFileSync } from "node:fs";

const MTG = "mtg_0123456789abcdef0123456789abcdef";
const OTHER = "mtg_ffffffffffffffffffffffffffffffff";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A fake shell: an outbox in memory, the commands, and events the test fires. */
class FakeShell implements NativeBridge {
  calls: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];
  disk = new Map<string, { chunk: PendingNativeChunk; bytes: Uint8Array }>();
  listeners = new Map<string, Set<(payload: unknown) => void>>();
  startReport: NativeCaptureReport = { mic: true, system: true, micError: null, systemUnavailable: null };
  startError: Error | null = null;
  recording = false;
  /** Called inside audio_stop, before it answers (the last chunk). */
  onStop: (() => void) | null = null;
  bytesAsArray = false;

  key(meetingId: string, seq: number) {
    return `${meetingId}/${seq}`;
  }

  /** The shell keeps a chunk; with `announce`, the page hears about it. */
  keep(meetingId: string, seq: number, durationMs = 30_000, announce = true): PendingNativeChunk {
    const chunk: PendingNativeChunk = {
      meetingId,
      seq,
      durationMs,
      contentType: "audio/webm",
      bytes: 4,
      createdAtMs: 1,
    };
    this.disk.set(this.key(meetingId, seq), { chunk, bytes: new Uint8Array([0x1a, 0x45, 0xdf, seq]) });
    if (announce) this.emit(CHUNK_EVENT, chunk);
    return chunk;
  }

  emit(event: string, payload: unknown) {
    for (const fn of this.listeners.get(event) ?? []) fn(payload);
  }

  async invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    this.calls.push({ cmd, args });
    switch (cmd) {
      case "audio_status":
        return { recording: this.recording, platform: "macos", screenPermission: "not-granted" } as T;
      case "audio_start":
        if (this.startError) throw this.startError;
        this.recording = true;
        return this.startReport as T;
      case "audio_stop":
        this.onStop?.();
        this.recording = false;
        return { stopped: true } as T;
      case "audio_pending_chunks":
        return [...this.disk.values()].map((v) => v.chunk) as T;
      case "audio_chunk_bytes": {
        const hit = this.disk.get(this.key(args!.meetingId as string, args!.seq as number));
        if (!hit) throw new Error("not found");
        return (this.bytesAsArray ? Array.from(hit.bytes) : hit.bytes.slice().buffer) as T;
      }
      case "audio_chunk_done":
        return this.disk.delete(this.key(args!.meetingId as string, args!.seq as number)) as T;
      case "audio_wipe":
        this.disk.clear();
        return undefined as T;
      default:
        throw new Error(`not allowed: ${cmd}`);
    }
  }

  async listen<T>(event: string, handler: (payload: T) => void) {
    const set = this.listeners.get(event) ?? new Set();
    const fn = handler as (payload: unknown) => void;
    set.add(fn);
    this.listeners.set(event, set);
    return async () => {
      set.delete(fn);
    };
  }
}

async function bytesOf(chunk: NativeChunk): Promise<number[]> {
  return Array.from(new Uint8Array(await chunk.body.arrayBuffer()));
}

describe("tauriBridge", () => {
  test("is null outside the desktop app", () => {
    expect(tauriBridge(null)).toBeNull();
    expect(tauriBridge({})).toBeNull();
    expect(tauriBridge({ __KEEPER_DESKTOP__: {} })).toBeNull();
    expect(tauriBridge({ __TAURI_INTERNALS__: { invoke: () => undefined } })).toBeNull();
  });

  test("invokes through __TAURI_INTERNALS__ and listens as the event plugin does", async () => {
    const invoked: Array<[string, unknown]> = [];
    const callbacks = new Map<number, (m: unknown) => void>();
    const unregistered: Array<[string, number]> = [];
    const globals = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args?: unknown) => {
          invoked.push([cmd, args]);
          return cmd === "plugin:event|listen" ? 41 : "ok";
        },
        transformCallback: (cb: (m: unknown) => void) => {
          callbacks.set(7, cb);
          return 7;
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener: (event: string, id: number) => unregistered.push([event, id]),
      },
    };
    const bridge = tauriBridge(globals)!;
    expect(await bridge.invoke("audio_status")).toBe("ok");

    const seen: unknown[] = [];
    const unlisten = await bridge.listen(CHUNK_EVENT, (p) => seen.push(p));
    expect(invoked[1]).toEqual(["plugin:event|listen", { event: CHUNK_EVENT, target: { kind: "Any" }, handler: 7 }]);
    // Tauri calls the handler with the event; the bridge hands over its payload.
    callbacks.get(7)!({ event: CHUNK_EVENT, id: 41, payload: { seq: 3 } });
    expect(seen).toEqual([{ seq: 3 }]);

    await unlisten();
    expect(unregistered).toEqual([[CHUNK_EVENT, 41]]);
    expect(invoked[2]).toEqual(["plugin:event|unlisten", { event: CHUNK_EVENT, eventId: 41 }]);
  });

  test("the page's commands are the shell's (apps/desktop/src-tauri/src/audio.rs)", () => {
    const rust = readFileSync(new URL("../../../apps/desktop/src-tauri/src/audio.rs", import.meta.url), "utf8");
    const block = /pub const COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(rust)![1]!;
    const rustCommands = [...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(rustCommands).toEqual([...NATIVE_COMMANDS]);
    expect(rust).toContain(`pub const CHUNK_EVENT: &str = "${CHUNK_EVENT}"`);
    expect(rust).toContain(`pub const PCM_EVENT: &str = "${PCM_EVENT}"`);
    expect(rust).toContain(`pub const DEVICE_SEGMENT_EVENT: &str = "${DEVICE_SEGMENT_EVENT}"`);
    const slides = readFileSync(new URL("../../../apps/desktop/src-tauri/src/slides.rs", import.meta.url), "utf8");
    expect(slides).toContain(`pub const SLIDE_EVENT: &str = "${SLIDE_EVENT}"`);
    expect(slides).toContain(`pub const WINDOW_EVENT: &str = "${SLIDES_WINDOW_EVENT}"`);
    const whisper = readFileSync(new URL("../../../apps/desktop/src-tauri/src/whisper.rs", import.meta.url), "utf8");
    expect(whisper).toContain(`pub const PROGRESS_EVENT: &str = "${MODEL_PROGRESS_EVENT}"`);
  });
});

describe("nativeAudioStatus", () => {
  test("null without a shell or when the shell refuses", async () => {
    expect(await nativeAudioStatus(null)).toBeNull();
    const refusing: NativeBridge = {
      invoke: async () => {
        throw new Error("Command audio_status not allowed by ACL");
      },
      listen: async () => async () => undefined,
    };
    expect(await nativeAudioStatus(refusing)).toBeNull();
    const shell = new FakeShell();
    expect((await nativeAudioStatus(shell))?.platform).toBe("macos");
  });
});

describe("the Screen Recording explainer (risk KG-K)", () => {
  const mac = { platform: "macos", screenPermission: "not-granted" } as Pick<NativeStatus, "platform" | "screenPermission">;

  test("shows on macOS before the first call-audio recording without permission", () => {
    expect(needsScreenRecordingExplainer(mac, true, false)).toBe(true);
    expect(SCREEN_RECORDING_EXPLAINER).toBe(
      "Memorize needs Screen Recording permission to hear the call's audio. macOS will ask next.",
    );
  });

  test("not when explained, granted, mic only, elsewhere, or in a browser", () => {
    expect(needsScreenRecordingExplainer(mac, true, true)).toBe(false);
    expect(needsScreenRecordingExplainer({ ...mac, screenPermission: "granted" }, true, false)).toBe(false);
    expect(needsScreenRecordingExplainer(mac, false, false)).toBe(false);
    expect(
      needsScreenRecordingExplainer({ platform: "windows", screenPermission: "not-applicable" }, true, false),
    ).toBe(false);
    expect(needsScreenRecordingExplainer(null, true, false)).toBe(false);
  });
});

describe("notes and errors", () => {
  const report = (reason: "permission-denied" | "unsupported" | "no-device" | "failed"): NativeCaptureReport => ({
    mic: true,
    system: false,
    micError: null,
    systemUnavailable: { reason, detail: "x" },
  });

  test("a refused permission on macOS says where to allow it; recording goes on with the mic", () => {
    const note = systemAudioNote(report("permission-denied"), "macos", true)!;
    expect(note).toMatch(/Screen Recording/);
    expect(note).toMatch(/Recording the microphone\.$/);
    expect(systemAudioNote(report("unsupported"), "linux", true)).toMatch(/can't share the call's audio/);
    expect(systemAudioNote(report("no-device"), "windows", true)).toMatch(/No speakers/);
    expect(systemAudioNote(report("failed"), "windows", true)).toMatch(/Couldn't capture/);
  });

  test("the phone app (KG-13) records the microphone only and says so", () => {
    expect(isPhonePlatform("ios")).toBe(true);
    expect(isPhonePlatform("android")).toBe(true);
    for (const p of ["macos", "windows", "linux", "", null, undefined]) expect(isPhonePlatform(p)).toBe(false);
    expect(offersCallAudio({ platform: "ios" })).toBe(false);
    expect(offersCallAudio({ platform: "android" })).toBe(false);
    expect(offersCallAudio({ platform: "macos" })).toBe(true);
    expect(offersCallAudio({ platform: "windows" })).toBe(true);
    expect(systemAudioNote(report("unsupported"), "ios", true)).toBe(
      "A phone can't share another app's audio. Recording the microphone.",
    );
    // The microphone refused on a phone: the shell's start fails with
    // "capture: microphone: microphone permission denied".
    expect(nativeStartErrorText(new Error("capture: microphone: microphone permission denied"))).toMatch(
      /Allow Memorize to use it/,
    );
  });

  test("no note when the call's audio is in, or was not wanted", () => {
    expect(systemAudioNote({ mic: true, system: true, micError: null, systemUnavailable: null }, "macos", true)).toBeNull();
    expect(systemAudioNote(report("failed"), "macos", false)).toBeNull();
  });

  test("start errors", () => {
    expect(nativeStartErrorText(new Error("capture: microphone: no microphone"))).toMatch(/microphone/);
    expect(nativeStartErrorText("a recording is already running")).toMatch(/Another recording/);
    expect(nativeStartErrorText(null)).toBe("Couldn't start recording.");
  });
});

describe("PCM frames", () => {
  test("base64 PCM16LE decodes and gives the meter's level", () => {
    const samples = new Int16Array([16384, -16384, 16384, -16384]);
    const b64 = Buffer.from(samples.buffer).toString("base64");
    const bytes = base64ToBytes(b64);
    expect(bytes.byteLength).toBe(8);
    expect(new DataView(bytes).getInt16(2, true)).toBe(-16384);
    // RMS 0.5 × 4, capped at 1.
    expect(pcmLevel(bytes)).toBe(1);
    expect(pcmLevel(base64ToBytes(Buffer.from(new Int16Array([1024, -1024]).buffer).toString("base64")))).toBeCloseTo(
      0.125,
    );
    expect(pcmLevel(new ArrayBuffer(0))).toBe(0);
  });
});

describe("startNativeSession", () => {
  function start(shell: FakeShell, received: NativeChunk[], firstSeq = 0, system = true) {
    return startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq,
      mic: true,
      system,
      onChunk: (c) => received.push(c),
    });
  }

  test("listens before it starts, and starts with the meeting, the first seq and the sources", async () => {
    const shell = new FakeShell();
    const session = await start(shell, [], 4, false);
    const cmds = shell.calls.map((c) => c.cmd);
    expect(cmds).toEqual(["audio_pending_chunks", "audio_start"]);
    expect(shell.calls[1]!.args).toEqual({
      meetingId: MTG,
      firstSeq: 4,
      mic: true,
      system: false,
      // KG-12: off unless asked.
      transcribe: false,
      language: null,
      offsetMs: 0,
    });
    expect(shell.listeners.get(CHUNK_EVENT)?.size).toBe(1);
    expect(shell.listeners.get(PCM_EVENT)?.size).toBe(1);
    expect(session.hasSystemAudio).toBe(true);
    session.release();
    session.release();
    await flush();
    expect(shell.listeners.get(CHUNK_EVENT)?.size).toBe(0);
  });

  test("each announced chunk's bytes go to the upload path once, in order; other meetings' do not", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    await start(shell, received);
    shell.keep(MTG, 0);
    shell.keep(OTHER, 0);
    shell.keep(MTG, 1, 12_000);
    shell.emit(CHUNK_EVENT, shell.disk.get(`${MTG}/1`)!.chunk); // a repeated event
    await flush();
    await flush();
    expect(received.map((c) => c.seq)).toEqual([0, 1]);
    expect(received[1]!.durationMs).toBe(12_000);
    expect(received[1]!.contentType).toBe("audio/webm");
    expect(received[1]!.body.type).toBe("audio/webm");
    expect(await bytesOf(received[0]!)).toEqual([0x1a, 0x45, 0xdf, 0]);
  });

  test("bytes that arrive as an array of numbers are read too", async () => {
    const shell = new FakeShell();
    shell.bytesAsArray = true;
    const received: NativeChunk[] = [];
    await start(shell, received);
    shell.keep(MTG, 2);
    await flush();
    await flush();
    expect(await bytesOf(received[0]!)).toEqual([0x1a, 0x45, 0xdf, 2]);
  });

  test("chunks an earlier session left on disk for this meeting are handed over first", async () => {
    const shell = new FakeShell();
    shell.keep(MTG, 0, 30_000, false);
    shell.keep(MTG, 1, 8_000, false);
    shell.keep(OTHER, 5, 30_000, false);
    const received: NativeChunk[] = [];
    await start(shell, received, 3);
    expect(received.map((c) => c.seq)).toEqual([0, 1]);
    // The start comes after them.
    expect(shell.calls.map((c) => c.cmd).indexOf("audio_start")).toBeGreaterThan(
      shell.calls.map((c) => c.cmd).lastIndexOf("audio_chunk_bytes"),
    );
  });

  test("stop resolves once the last chunk is handed over, even if its event never arrives", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    const session = await start(shell, received);
    shell.keep(MTG, 0);
    // The last chunk is written while stopping, and its event is lost.
    shell.onStop = () => shell.keep(MTG, 1, 4_000, false);
    await session.stop();
    expect(received.map((c) => c.seq)).toEqual([0, 1]);
    expect(received[1]!.durationMs).toBe(4_000);
    // Twice is the same stop.
    await session.stop();
    expect(shell.calls.filter((c) => c.cmd === "audio_stop")).toHaveLength(1);
  });

  test("ack deletes the chunk from the shell's disk", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    const session = await start(shell, received);
    shell.keep(MTG, 0);
    await flush();
    await session.ack(0);
    expect(shell.disk.has(`${MTG}/0`)).toBe(false);
    // ackNativeChunk never rejects.
    const refusing: NativeBridge = {
      invoke: async () => {
        throw new Error("gone");
      },
      listen: async () => async () => undefined,
    };
    await expect(ackNativeChunk(refusing, MTG, 0)).resolves.toBeUndefined();
  });

  test("an unreadable chunk is reported and offered again by the sweep at stop", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    const errors: unknown[] = [];
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 0,
      mic: true,
      system: false,
      onChunk: (c) => received.push(c),
      onError: (e) => errors.push(e),
    });
    // Announced, but not on disk yet when read.
    shell.emit(CHUNK_EVENT, { meetingId: MTG, seq: 0, durationMs: 30_000, contentType: "audio/webm" });
    await flush();
    await flush();
    expect(errors).toHaveLength(1);
    expect(received).toHaveLength(0);
    shell.keep(MTG, 0, 30_000, false);
    await session.stop();
    expect(received.map((c) => c.seq)).toEqual([0]);
  });

  test("PCM frames feed the tap and the level; another meeting's do not", async () => {
    const shell = new FakeShell();
    const session = await start(shell, []);
    const frames: ArrayBuffer[] = [];
    const stopTap = (await session.tapPcm((b) => frames.push(b)))!;
    const data = Buffer.from(new Int16Array([8192, -8192]).buffer).toString("base64");
    shell.emit(PCM_EVENT, { meetingId: MTG, data });
    shell.emit(PCM_EVENT, { meetingId: OTHER, data });
    expect(frames).toHaveLength(1);
    expect(session.level()).toBeCloseTo(1);
    await stopTap();
    shell.emit(PCM_EVENT, { meetingId: MTG, data });
    expect(frames).toHaveLength(1);
    session.release();
    expect(session.level()).toBe(0);
    expect(await session.tapPcm(() => undefined)).toBeNull();
  });

  test("a start the shell refuses rejects and stops listening", async () => {
    const shell = new FakeShell();
    shell.startError = new Error("capture: microphone: no microphone");
    await expect(start(shell, [])).rejects.toThrow(/microphone/);
    await flush();
    expect(shell.listeners.get(CHUNK_EVENT)?.size).toBe(0);
    expect(shell.listeners.get(PCM_EVENT)?.size).toBe(0);
  });
});

describe("wipeNativeAudio (sign-out)", () => {
  test("deletes every chunk on the shell's disk; nothing to do outside the desktop app", async () => {
    const shell = new FakeShell();
    shell.keep(MTG, 0, 30_000, false);
    shell.keep(OTHER, 1, 30_000, false);
    await wipeNativeAudio(shell);
    expect(shell.disk.size).toBe(0);
    await expect(wipeNativeAudio(null)).resolves.toBeUndefined();
    const refusing: NativeBridge = {
      invoke: async () => {
        throw new Error("not allowed");
      },
      listen: async () => async () => undefined,
    };
    await expect(wipeNativeAudio(refusing)).resolves.toBeUndefined();
  });
});

// --- KG-12: transcribed on the device ----------------------------------------------

describe("on-device transcription (KG-12)", () => {
  const segments = [
    { startMs: 0, endMs: 1_200, text: "Hello" },
    { startMs: 1_200, endMs: 2_000, text: "there" },
  ];

  /** The shell keeps a chunk in the given transcript state. */
  function keepAs(shell: FakeShell, seq: number, transcript: NonNullable<PendingNativeChunk["transcript"]>, announce = false) {
    const chunk = shell.keep(MTG, seq, 30_000, false);
    chunk.transcript = transcript;
    chunk.offsetMs = seq * 30_000;
    if (transcript === "done") chunk.segments = segments;
    if (announce) shell.emit(CHUNK_EVENT, chunk);
    return chunk;
  }

  test("deviceOf: only a done chunk with its segments", () => {
    expect(deviceOf({ transcript: "done", segments, offsetMs: 60_000 })).toEqual({ segments, offsetMs: 60_000 });
    expect(deviceOf({ transcript: "done", segments: null })).toBeUndefined();
    expect(deviceOf({ transcript: "failed" })).toBeUndefined();
    expect(deviceOf({ transcript: "pending" })).toBeUndefined();
    expect(deviceOf({})).toBeUndefined();
  });

  test("asks the shell to transcribe, with the language and the offset; segments reach the page", async () => {
    const shell = new FakeShell();
    const heard: DeviceChunkTranscript[] = [];
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 2,
      mic: true,
      system: true,
      onChunk: () => undefined,
      transcribe: true,
      language: "de-DE",
      offsetMs: 60_000,
      onDeviceSegments: (t) => heard.push(t),
    });
    expect(shell.calls.find((c) => c.cmd === "audio_start")!.args).toMatchObject({
      transcribe: true,
      language: "de-DE",
      offsetMs: 60_000,
    });
    const t: DeviceChunkTranscript = { meetingId: MTG, seq: 2, offsetMs: 60_000, durationMs: 30_000, segments };
    shell.emit(DEVICE_SEGMENT_EVENT, t);
    shell.emit(DEVICE_SEGMENT_EVENT, { ...t, meetingId: OTHER });
    expect(heard).toEqual([t]);
    session.release();
    shell.emit(DEVICE_SEGMENT_EVENT, t);
    expect(heard).toHaveLength(1);
  });

  test("a transcribed chunk is handed over with its segments and without reading its audio", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 0,
      mic: true,
      system: true,
      onChunk: (c) => received.push(c),
      transcribe: true,
    });
    keepAs(shell, 0, "done", true);
    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]!.device).toEqual({ segments, offsetMs: 0 });
    expect(received[0]!.body.size).toBe(0);
    expect(shell.calls.some((c) => c.cmd === "audio_chunk_bytes")).toBe(false);

    // One the shell could not transcribe goes as audio.
    keepAs(shell, 1, "failed", true);
    await flush();
    await flush();
    expect(received[1]!.device).toBeUndefined();
    expect(await bytesOf(received[1]!)).toEqual([0x1a, 0x45, 0xdf, 1]);
    session.release();
  });

  test("a chunk still being transcribed is not handed over by a sweep", async () => {
    const shell = new FakeShell();
    keepAs(shell, 0, "pending");
    const received: NativeChunk[] = [];
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 1,
      mic: true,
      system: true,
      onChunk: (c) => received.push(c),
      transcribe: true,
    });
    expect(received).toEqual([]);
    // Then the shell finishes it and says so.
    const done = keepAs(shell, 0, "done");
    shell.emit(CHUNK_EVENT, done);
    await flush();
    expect(received.map((c) => [c.seq, c.device?.segments.length])).toEqual([[0, 2]]);
    session.release();
  });

  test("stop waits for the last chunk's transcription", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    let polls = 0;
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 0,
      mic: true,
      system: true,
      onChunk: (c) => received.push(c),
      transcribe: true,
      sleep: async () => {
        polls += 1;
        // The worker finishes during the second pause.
        if (polls === 2) keepAs(shell, 0, "done");
      },
    });
    shell.onStop = () => keepAs(shell, 0, "pending");
    await session.stop();
    expect(polls).toBe(2);
    expect(received.map((c) => c.seq)).toEqual([0]);
    expect(received[0]!.device?.segments).toEqual(segments);
  });

  test("past the wait, a chunk still pending goes as audio", async () => {
    const shell = new FakeShell();
    const received: NativeChunk[] = [];
    const session = await startNativeSession({
      bridge: shell,
      meetingId: MTG,
      firstSeq: 0,
      mic: true,
      system: true,
      onChunk: (c) => received.push(c),
      transcribe: true,
      transcribeWaitMs: 0,
      sleep: async () => undefined,
    });
    shell.onStop = () => keepAs(shell, 0, "pending");
    await session.stop();
    expect(received).toHaveLength(1);
    expect(received[0]!.device).toBeUndefined();
    expect(await bytesOf(received[0]!)).toEqual([0x1a, 0x45, 0xdf, 0]);
  });
});

describe("who was loud (KV-2)", () => {
  const activity = [{ fromMs: 0, toMs: 900, source: "mic" as const }, { fromMs: 1000, toMs: 2000, source: "call" as const }];

  it("goes with each chunk and each live frame the shell measured, and is absent where it did not", async () => {
    const shell = new FakeShell();
    const chunks: NativeChunk[] = [];
    const heard: unknown[] = [];
    const session = await startNativeSession({ bridge: shell, meetingId: MTG, firstSeq: 0, mic: true, system: true, onChunk: (c) => chunks.push(c) });
    await session.tapPcm((_bytes, source) => heard.push(source));
    const kept = shell.keep(MTG, 0, 2_000, false);
    shell.emit(CHUNK_EVENT, { ...kept, activity });
    shell.emit(CHUNK_EVENT, { ...kept, seq: 1, transcript: "done", segments: [], activity });
    shell.keep(MTG, 2);
    await flush();
    await flush();
    expect(chunks.map((c) => [c.seq, c.activity])).toEqual([[0, activity], [1, activity], [2, undefined]]);
    for (const source of ["mic", null, undefined]) shell.emit(PCM_EVENT, { meetingId: MTG, data: "AAA=", ...(source === undefined ? {} : { source }) });
    expect(heard).toEqual(["mic", null, undefined]);
  });
});
