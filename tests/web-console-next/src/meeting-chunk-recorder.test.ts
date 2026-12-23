import {
  ChunkRecorder,
  type Chunk,
  type RecorderClock,
  type RecorderLike,
} from "@web-console-next/lib/meetings/chunk-recorder";

// --- fakes ----------------------------------------------------------------------

class FakeClock implements RecorderClock {
  t = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  get pending(): number {
    return this.timers.size;
  }
  advance(ms: number): void {
    const until = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = until;
  }
}

/**
 * A MediaRecorder stand-in: `stop()` hands over its data and then fires
 * `onstop` on a later microtask, as browsers do. Each one writes a header
 * byte first, so a chunk is "decodable" only if it begins with it.
 */
class FakeRecorder implements RecorderLike {
  static all: FakeRecorder[] = [];
  state: "inactive" | "recording" | "paused" = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly id = FakeRecorder.all.length;
  constructor() {
    FakeRecorder.all.push(this);
  }
  start(): void {
    this.state = "recording";
  }
  stop(): void {
    this.state = "inactive";
    void Promise.resolve().then(() => {
      this.ondataavailable?.({ data: new Blob([`H${this.id}`, "audio"]) });
      this.onstop?.();
    });
  }
}

function setup(chunkMs = 30_000) {
  FakeRecorder.all = [];
  const clock = new FakeClock();
  const chunks: Chunk[] = [];
  const rec = new ChunkRecorder({
    createRecorder: () => new FakeRecorder(),
    contentType: "audio/webm;codecs=opus",
    chunkMs,
    clock,
    onChunk: (c) => chunks.push(c),
  });
  return { clock, chunks, rec };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

// --- tests ----------------------------------------------------------------------

describe("ChunkRecorder", () => {
  it("rotates to a new recorder every 30 s, so every chunk is a whole file", async () => {
    const { clock, chunks, rec } = setup();
    rec.start();
    expect(FakeRecorder.all).toHaveLength(1);
    clock.advance(30_000);
    expect(FakeRecorder.all).toHaveLength(2);
    clock.advance(30_000);
    expect(FakeRecorder.all).toHaveLength(3);
    await flush();
    expect(chunks.map((c) => c.index)).toEqual([0, 1]);
    for (const c of chunks) {
      expect((await c.body.text()).startsWith(`H${c.index}`)).toBe(true);
      expect(c.contentType).toBe("audio/webm;codecs=opus");
      expect(c.body.type).toBe("audio/webm;codecs=opus");
    }
    // The new recorder starts before the old one stops: nothing between them.
    expect(FakeRecorder.all[1]!.state).toBe("inactive");
    expect(FakeRecorder.all[2]!.state).toBe("recording");
  });

  it("measures each chunk from the clock", async () => {
    const { clock, chunks, rec } = setup();
    rec.start();
    clock.advance(30_000);
    clock.advance(12_345);
    const stopped = rec.stop();
    await stopped;
    expect(chunks.map((c) => c.durationMs)).toEqual([30_000, 12_345]);
  });

  it("stop hands over the last chunk before it resolves, and stops the timer", async () => {
    const { clock, chunks, rec } = setup();
    rec.start();
    clock.advance(5_000);
    await rec.stop();
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ index: 0, durationMs: 5_000 });
    expect(clock.pending).toBe(0);
    expect(rec.recording).toBe(false);
    // A second stop is harmless.
    await rec.stop();
    expect(chunks).toHaveLength(1);
  });

  it("caps a chunk's length at 60 s (a throttled timer cannot make it refused)", async () => {
    const { clock, chunks, rec } = setup(90_000);
    rec.start();
    clock.advance(75_000);
    await rec.stop();
    expect(chunks[0]!.durationMs).toBe(60_000);
  });

  it("numbers chunks by recorder, whatever order their stops arrive in", async () => {
    FakeRecorder.all = [];
    const clock = new FakeClock();
    const chunks: Chunk[] = [];
    const later: Array<() => void> = [];
    class SlowFirst extends FakeRecorder {
      override stop(): void {
        this.state = "inactive";
        const fire = () => {
          this.ondataavailable?.({ data: new Blob([`H${this.id}`]) });
          this.onstop?.();
        };
        if (this.id === 0) later.push(fire);
        else void Promise.resolve().then(fire);
      }
    }
    const rec = new ChunkRecorder({
      createRecorder: () => new SlowFirst(),
      contentType: "audio/webm",
      clock,
      onChunk: (c) => chunks.push(c),
    });
    rec.start();
    clock.advance(30_000);
    const stopped = rec.stop();
    await flush();
    later.forEach((f) => f());
    await stopped;
    expect(chunks.map((c) => c.index)).toEqual([1, 0]);
  });

  it("skips a chunk with no audio", async () => {
    FakeRecorder.all = [];
    const chunks: Chunk[] = [];
    class Silent extends FakeRecorder {
      override stop(): void {
        this.state = "inactive";
        void Promise.resolve().then(() => this.onstop?.());
      }
    }
    const rec = new ChunkRecorder({
      createRecorder: () => new Silent(),
      contentType: "audio/webm",
      clock: new FakeClock(),
      onChunk: (c) => chunks.push(c),
    });
    rec.start();
    await rec.stop();
    expect(chunks).toEqual([]);
  });

  it("does not hang on a recorder that stopped by itself", async () => {
    const { chunks, rec } = setup();
    rec.start();
    const first = FakeRecorder.all[0]!;
    first.state = "inactive"; // it ended on its own (the track went away) and never fires again
    await rec.stop();
    expect(chunks).toEqual([]);
  });
});
