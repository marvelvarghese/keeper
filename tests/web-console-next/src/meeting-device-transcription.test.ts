import {
  SEGMENTS_PER_CHUNK,
  deviceToSegments,
  deviceTranscriptBody,
  deviceTranscriptKey,
  deviceTranscriptOp,
  downloadModel,
  formatBytes,
  modelStatus,
  modelView,
  progressText,
  removeModel,
  shouldTranscribeOnDevice,
  type ModelStatus,
} from "@web-console-next/lib/meetings/device-transcription";
import { MODEL_PROGRESS_EVENT, type NativeBridge } from "@web-console-next/lib/meetings/native-capture";
import { dependentsOf, isChunkOp, isMeetingOp, opPageId, type OutboxEntry } from "@web-console-next/lib/outbox";
import { readFileSync } from "node:fs";

// keeper-meetings KG-12: Settings → Transcribe on this device, and what the
// app does with a chunk the desktop app transcribed.

const MTG = "mtg_0123456789abcdef0123456789abcdef";
const PAGE = "pg_0123456789abcdef0123456789abcdef";
const SIZE = 147_951_465;

function status(patch: Partial<ModelStatus> = {}): ModelStatus {
  return {
    name: "base",
    state: "absent",
    bytesDone: 0,
    bytesTotal: SIZE,
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin",
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    downloading: false,
    ...patch,
  };
}

/** A shell with the model commands; the download sends progress, then answers. */
class FakeShell implements NativeBridge {
  calls: string[] = [];
  model = status();
  listeners = new Map<string, Set<(p: unknown) => void>>();
  failDownload: string | null = null;
  refuse = false;

  async invoke<T>(cmd: string): Promise<T> {
    this.calls.push(cmd);
    if (this.refuse) throw new Error(`Command ${cmd} not allowed by ACL`);
    switch (cmd) {
      case "whisper_model_status":
        return this.model as T;
      case "whisper_model_download":
        for (const done of [0, SIZE / 2, SIZE]) {
          for (const fn of this.listeners.get(MODEL_PROGRESS_EVENT) ?? []) fn({ bytesDone: done, bytesTotal: SIZE });
        }
        if (this.failDownload) throw this.failDownload;
        this.model = status({ state: "ready", bytesDone: SIZE });
        return this.model as T;
      case "whisper_model_remove":
        this.model = status();
        return this.model as T;
      default:
        throw new Error(`unexpected ${cmd}`);
    }
  }

  async listen<T>(event: string, handler: (payload: T) => void) {
    const set = this.listeners.get(event) ?? new Set();
    const fn = handler as (p: unknown) => void;
    set.add(fn);
    this.listeners.set(event, set);
    return async () => {
      set.delete(fn);
    };
  }
}

describe("the model commands", () => {
  test("status is null without a shell, or one that does not grant the command (an older desktop build)", async () => {
    expect(await modelStatus(null)).toBeNull();
    const shell = new FakeShell();
    shell.refuse = true;
    expect(await modelStatus(shell)).toBeNull();
    shell.refuse = false;
    expect(await modelStatus(shell)).toMatchObject({ state: "absent", bytesTotal: SIZE });
  });

  test("download reports progress, resolves ready, and stops listening", async () => {
    const shell = new FakeShell();
    const seen: Array<[number, number]> = [];
    const done = await downloadModel(shell, (d, t) => seen.push([d, t]));
    expect(done.state).toBe("ready");
    expect(seen).toEqual([
      [0, SIZE],
      [SIZE / 2, SIZE],
      [SIZE, SIZE],
    ]);
    expect(shell.listeners.get(MODEL_PROGRESS_EVENT)?.size).toBe(0);
    // Only the member's press downloads: nothing here calls it on its own.
    expect(shell.calls).toEqual(["whisper_model_download"]);
  });

  test("a failed download rejects with the shell's reason and stops listening", async () => {
    const shell = new FakeShell();
    shell.failDownload = "the download did not match its checksum (got 00ff)";
    await expect(downloadModel(shell, () => undefined)).rejects.toBe("the download did not match its checksum (got 00ff)");
    expect(shell.listeners.get(MODEL_PROGRESS_EVENT)?.size).toBe(0);
  });

  test("remove answers the model gone", async () => {
    const shell = new FakeShell();
    shell.model = status({ state: "ready", bytesDone: SIZE });
    expect((await removeModel(shell)).state).toBe("absent");
  });

  test("the page names no URL: the shell's is a constant in Rust, the official repository at a pinned revision", () => {
    const rust = readFileSync(
      new URL("../../../apps/desktop/src-tauri/keeper-whisper/src/model.rs", import.meta.url),
      "utf8",
    );
    expect(rust).toContain(`url: "${status().url}"`);
    expect(rust).toContain(`sha256: "${status().sha256}"`);
    expect(rust).toContain("bytes: 147_951_465");
    const page = readFileSync(
      new URL("../../../apps/web-console-next/src/lib/meetings/device-transcription.ts", import.meta.url),
      "utf8",
    );
    expect(page).not.toContain("huggingface.co");
  });
});

describe("the Settings section", () => {
  test("sizes read as the member reads them", () => {
    expect(formatBytes(SIZE)).toBe("148 MB");
    expect(formatBytes(37_500_000)).toBe("37.5 MB");
    expect(formatBytes(820_000)).toBe("820 KB");
    expect(formatBytes(12)).toBe("12 bytes");
    expect(progressText(SIZE / 4, SIZE)).toBe("37 MB of 148 MB (25%)");
  });

  test("absent: one button, with the size; nothing to switch or remove", () => {
    const v = modelView(status(), null, null);
    expect(v.action).toEqual({ label: "Download (148 MB)", kind: "download" });
    expect(v.line).toBe("Needs a one-time download of the speech model (148 MB).");
    expect(v.canToggle).toBe(false);
    expect(v.canRemove).toBe(false);
  });

  test("downloading: progress, removable (cancels), not switchable", () => {
    const v = modelView(status({ downloading: true }), { done: SIZE / 2, total: SIZE }, null);
    expect(v.line).toBe("Downloading the speech model: 74 MB of 148 MB (50%)");
    expect(v.action).toBeNull();
    expect(v.canRemove).toBe(true);
    expect(v.canToggle).toBe(false);
  });

  test("partial: resume, with the last error", () => {
    const v = modelView(status({ state: "partial", bytesDone: 50_000_000 }), null, "network: timed out");
    expect(v.action).toEqual({ label: "Resume download", kind: "resume" });
    expect(v.line).toContain("The last download failed: network: timed out.");
    expect(v.canRemove).toBe(true);
  });

  test("ready: the switch and remove", () => {
    const v = modelView(status({ state: "ready", bytesDone: SIZE }), null, null);
    expect(v).toEqual({
      line: "The speech model (148 MB) is on this computer.",
      action: null,
      canRemove: true,
      canToggle: true,
    });
  });

  test("a recording is transcribed here only with the model on disk and the switch on", () => {
    expect(shouldTranscribeOnDevice({ deviceTranscription: true }, true)).toBe(true);
    expect(shouldTranscribeOnDevice({ deviceTranscription: true }, false)).toBe(false);
    expect(shouldTranscribeOnDevice({ deviceTranscription: false }, true)).toBe(false);
    // A desktop build before KG-12 says nothing about it.
    expect(shouldTranscribeOnDevice({}, true)).toBe(false);
    expect(shouldTranscribeOnDevice(null, true)).toBe(false);
  });
});

describe("a chunk transcribed on the device", () => {
  const segments = [
    { startMs: 0, endMs: 1_500, text: " Hello there. " },
    { startMs: 1_500, endMs: 1_400, text: "Backwards" },
    { startMs: 2_000, endMs: 2_500, text: "   " },
  ];

  test("shows in the panel on the meeting's clock, numbered as the server will store it", () => {
    expect(deviceToSegments({ seq: 3, offsetMs: 90_000, segments })).toEqual([
      { seq: 3000, startMs: 90_000, endMs: 91_500, speaker: null, text: "Hello there.", source: "device" },
      { seq: 3001, startMs: 91_500, endMs: 91_500, speaker: null, text: "Backwards", source: "device" },
    ]);
    const many = Array.from({ length: 1_200 }, (_, i) => ({ startMs: i, endMs: i, text: "x" }));
    expect(deviceToSegments({ seq: 0, offsetMs: 0, segments: many })).toHaveLength(SEGMENTS_PER_CHUNK);
  });

  test("goes up as its segments and duration; offline it is a transcript.device op with a fixed key", () => {
    expect(deviceTranscriptBody(30_000.4, segments.slice(0, 1))).toEqual({
      durationMs: 30_000,
      segments: [{ startMs: 0, endMs: 1_500, text: " Hello there. " }],
    });
    const op = deviceTranscriptOp(MTG, PAGE, 5, 12_345, segments.slice(0, 1));
    expect(op).toEqual({
      kind: "transcript.device",
      id: MTG,
      pageId: PAGE,
      seq: 5,
      durationMs: 12_345,
      segments: [{ startMs: 0, endMs: 1_500, text: " Hello there. " }],
    });
    expect(isMeetingOp(op)).toBe(true);
    expect(isChunkOp(op)).toBe(true);
    expect(opPageId(op)).toBe(PAGE);
    expect(deviceTranscriptKey(MTG, "abc", 5)).toBe(`device-${MTG}-abc-5`);
    expect(deviceTranscriptKey(MTG, "abc", 5)).toBe(deviceTranscriptKey(MTG, "abc", 5));
  });

  test("a refused meeting takes its waiting device transcripts with it", () => {
    const entry = (seq: number, op: OutboxEntry["op"]): OutboxEntry => ({
      seq,
      op,
      idempotencyKey: `k${seq}`,
      createdAt: 0,
      attempts: 0,
      lastError: null,
      context: {},
    });
    const create = entry(1, { kind: "meeting.create", id: MTG, pageId: PAGE });
    const later = [entry(2, deviceTranscriptOp(MTG, PAGE, 0, 30_000, [])), entry(3, { kind: "meeting.stop", id: MTG, pageId: PAGE })];
    expect(dependentsOf(create, later, 409).map((e) => e.seq)).toEqual([2, 3]);
  });
});
