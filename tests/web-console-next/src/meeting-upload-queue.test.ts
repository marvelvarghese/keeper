import {
  UploadQueue,
  classifyUploadError,
  uploadBackoffMs,
  type ChunkView,
  type QueueClock,
  type RecordedChunk,
} from "@web-console-next/lib/meetings/upload-queue";

// --- fakes ----------------------------------------------------------------------

class FakeClock implements QueueClock {
  now = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  get pending(): number {
    return this.timers.size;
  }
  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
      await flush();
    }
    this.now = until;
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

interface Call {
  seq: number;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/** An upload whose every call waits to be settled by the test. */
function controlledUpload() {
  const calls: Call[] = [];
  const upload = (seq: number) =>
    new Promise<void>((resolve, reject) => {
      calls.push({ seq, resolve, reject });
    });
  return { calls, upload };
}

function chunk(bytes = 10, durationMs = 30_000): RecordedChunk {
  return { body: new Blob([new Uint8Array(bytes)]), durationMs, contentType: "audio/webm;codecs=opus" };
}

const serverError = { code: "internal_error", status: 500 };

// --- tests ----------------------------------------------------------------------

describe("classifyUploadError", () => {
  it("retries what may pass: the network, 5xx, a timeout", () => {
    expect(classifyUploadError(new TypeError("Failed to fetch"))).toEqual({ kind: "retry" });
    expect(classifyUploadError(serverError)).toEqual({ kind: "retry" });
    expect(classifyUploadError({ status: 408 })).toEqual({ kind: "retry" });
    expect(classifyUploadError(undefined)).toEqual({ kind: "retry" });
  });

  it("waits out a 429 for its Retry-After, 5 s when it gives none", () => {
    expect(classifyUploadError({ code: "rate_limited", status: 429, retryAfterSeconds: 7 })).toEqual({
      kind: "wait",
      ms: 7000,
    });
    expect(classifyUploadError({ status: 429 })).toEqual({ kind: "wait", ms: 5000 });
  });

  it("gives up at once on a refusal a retry will not change", () => {
    for (const err of [
      { code: "validation_failed", status: 422 },
      { code: "conflict", status: 409 },
      { code: "not_found", status: 404 },
      { code: "unauthenticated", status: 401 },
      { code: "something_new", status: 415 },
    ]) {
      expect(classifyUploadError(err)).toEqual({ kind: "permanent" });
    }
  });
});

describe("uploadBackoffMs", () => {
  it("doubles from the base", () => {
    expect([1, 2, 3].map((n) => uploadBackoffMs(n))).toEqual([1000, 2000, 4000]);
    expect(uploadBackoffMs(2, 500)).toBe(1000);
  });
});

describe("UploadQueue", () => {
  it("sends in seq order, never more than two at once", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock() });
    for (const seq of [0, 1, 2, 3]) q.add(seq, chunk());
    expect(calls.map((c) => c.seq)).toEqual([0, 1]);
    expect(q.chunks.map((c) => c.status)).toEqual(["uploading", "uploading", "queued", "queued"]);

    calls[1]!.resolve();
    await flush();
    expect(calls.map((c) => c.seq)).toEqual([0, 1, 2]);
    calls[0]!.resolve();
    await flush();
    expect(calls.map((c) => c.seq)).toEqual([0, 1, 2, 3]);
    calls[2]!.resolve();
    calls[3]!.resolve();
    await expect(q.drain()).resolves.toEqual({ uploaded: 4, saved: 0, failed: 0 });
  });

  it("starts the lowest seq first even when chunks arrive out of order", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock(), maxInFlight: 1 });
    q.add(5, chunk());
    q.add(7, chunk());
    q.add(6, chunk());
    calls[0]!.resolve();
    await flush();
    calls[1]!.resolve();
    await flush();
    expect(calls.map((c) => c.seq)).toEqual([5, 6, 7]);
  });

  it("retries a failure that may pass after 1 s then 2 s, then marks it failed", async () => {
    const clock = new FakeClock();
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock });
    q.add(0, chunk());

    calls[0]!.reject(serverError);
    await flush();
    expect(q.chunks[0]).toMatchObject({ status: "retrying", attempts: 1, error: "internal_error" });
    await clock.advance(999);
    expect(calls).toHaveLength(1);
    await clock.advance(1);
    expect(calls).toHaveLength(2);

    calls[1]!.reject(serverError);
    await flush();
    await clock.advance(1999);
    expect(calls).toHaveLength(2);
    await clock.advance(1);
    expect(calls).toHaveLength(3);

    calls[2]!.reject(new TypeError("Failed to fetch"));
    await flush();
    expect(q.chunks[0]).toMatchObject({ status: "failed", attempts: 3, error: "network_error" });
    expect(clock.pending).toBe(0);
    await expect(q.drain()).resolves.toEqual({ uploaded: 0, saved: 0, failed: 1 });
  });

  it("fails a permanent refusal at once and lets the next chunk go", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock(), maxInFlight: 1 });
    q.add(0, chunk());
    q.add(1, chunk());
    calls[0]!.reject({ code: "validation_failed", status: 422 });
    await flush();
    expect(q.chunks[0]).toMatchObject({ status: "failed", attempts: 1 });
    expect(calls.map((c) => c.seq)).toEqual([0, 1]);
  });

  it("waits out a 429 without spending a try", async () => {
    const clock = new FakeClock();
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock, maxAttempts: 1 });
    q.add(0, chunk());
    calls[0]!.reject({ code: "rate_limited", status: 429, retryAfterSeconds: 3 });
    await flush();
    expect(q.chunks[0]!.status).toBe("retrying");
    await clock.advance(3000);
    expect(calls).toHaveLength(2);
    calls[1]!.resolve();
    await expect(q.drain()).resolves.toEqual({ uploaded: 1, saved: 0, failed: 0 });
  });

  it("counts a chunk waiting out its back-off against the two in flight", async () => {
    const clock = new FakeClock();
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock });
    q.add(0, chunk());
    q.add(1, chunk());
    q.add(2, chunk());
    calls[0]!.reject(serverError);
    await flush();
    // 0 is waiting, 1 is uploading: 2 stays queued.
    expect(calls.map((c) => c.seq)).toEqual([0, 1]);
    await clock.advance(1000);
    expect(calls.map((c) => c.seq)).toEqual([0, 1, 0]);
  });

  it("sends a failed chunk again on retry, with fresh tries", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock(), maxAttempts: 1 });
    q.add(0, chunk());
    calls[0]!.reject(serverError);
    await flush();
    expect(q.chunks[0]!.status).toBe("failed");

    q.retry(0);
    expect(q.chunks[0]).toMatchObject({ status: "uploading", attempts: 1, error: null });
    calls[1]!.resolve();
    await expect(q.drain()).resolves.toEqual({ uploaded: 1, saved: 0, failed: 0 });
  });

  it("retryFailed sends every failed chunk again", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock(), maxAttempts: 1 });
    q.add(0, chunk());
    q.add(1, chunk());
    calls[0]!.reject(serverError);
    calls[1]!.reject(serverError);
    await flush();
    q.retryFailed();
    expect(calls.map((c) => c.seq)).toEqual([0, 1, 0, 1]);
  });

  it("ignores a seq added twice while it is on its way", () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock() });
    q.add(0, chunk());
    q.add(0, chunk(99));
    expect(calls).toHaveLength(1);
    expect(q.chunks).toHaveLength(1);
    expect(q.chunks[0]!.bytes).toBe(10);
  });

  it("drains at once when empty, and waits for what is in flight", async () => {
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock() });
    await expect(q.drain()).resolves.toEqual({ uploaded: 0, saved: 0, failed: 0 });

    q.add(0, chunk());
    let settled = false;
    const drained = q.drain().then((r) => {
      settled = true;
      return r;
    });
    await flush();
    expect(settled).toBe(false);
    calls[0]!.resolve();
    await expect(drained).resolves.toEqual({ uploaded: 1, saved: 0, failed: 0 });
  });

  it("reports every change with the chunks in seq order", async () => {
    const seen: ChunkView[][] = [];
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock: new FakeClock(), onChange: (c) => seen.push(c) });
    q.add(1, chunk(5, 1000));
    q.add(0, chunk(7, 2000));
    calls[0]!.resolve();
    await flush();
    const last = seen[seen.length - 1]!;
    expect(last.map((c) => [c.seq, c.status, c.bytes, c.durationMs])).toEqual([
      [0, "uploading", 7, 2000],
      [1, "uploaded", 5, 1000],
    ]);
  });

  it("on dispose, fails what has not left and stops its timers", async () => {
    const clock = new FakeClock();
    const { calls, upload } = controlledUpload();
    const q = new UploadQueue(upload, { clock, maxInFlight: 1 });
    q.add(0, chunk());
    q.add(1, chunk());
    calls[0]!.reject(serverError);
    await flush();
    q.dispose();
    expect(clock.pending).toBe(0);
    expect(q.chunks.map((c) => c.status)).toEqual(["failed", "failed"]);
    q.add(2, chunk());
    expect(q.chunks).toHaveLength(2);
  });
});
