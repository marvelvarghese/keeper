/**
 * Cuts one audio stream into self-contained chunks (KG-5).
 *
 * A MediaRecorder started with a `timeslice` hands out fragments of ONE file:
 * only the first carries the WebM header, so the others cannot be decoded on
 * their own. The server transcribes every chunk on its own, so each must be a
 * whole file. Instead of a timeslice this rotates recorders: every `chunkMs`
 * a new MediaRecorder starts on the same stream and the old one is stopped,
 * so each recorder's output is one complete file. The new one starts before
 * the old one stops, so nothing is lost between them (at most a few
 * milliseconds are in both).
 *
 * Each recorder is numbered when it starts, so chunks keep their order even
 * if two `stop` events arrive out of order. A chunk's length is measured from
 * the clock, start to stop.
 *
 * Pure TypeScript: the recorder factory and the clock are passed in, so tests
 * drive it with fakes. No DOM.
 */

/** The slice of MediaRecorder this uses. */
export interface RecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  start(): void;
  stop(): void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface RecorderClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface Chunk {
  /** 0 for the first recorder, then 1, 2 … */
  index: number;
  body: Blob;
  durationMs: number;
  contentType: string;
  /** When its recorder started and stopped, on the recorder's clock (KV-2: to ask what was loud then). */
  startedAt: number;
  stoppedAt: number;
}

export interface ChunkRecorderOptions {
  createRecorder: () => RecorderLike;
  /** The media type the recorders write (`audio/webm;codecs=opus` …). */
  contentType: string;
  /** How long each chunk runs. */
  chunkMs?: number;
  /** The longest a chunk may say it is (the server refuses more than 60 s). */
  maxChunkMs?: number;
  clock?: RecorderClock;
  onChunk: (chunk: Chunk) => void;
  /** A recorder failed; recording goes on with the next one where it can. */
  onError?: (error: unknown) => void;
}

const realClock: RecorderClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
};

interface Running {
  index: number;
  recorder: RecorderLike;
  startedAt: number;
  stoppedAt: number | null;
  parts: Blob[];
  settle: () => void;
}

export class ChunkRecorder {
  private readonly clock: RecorderClock;
  private readonly chunkMs: number;
  private readonly maxChunkMs: number;
  private current: Running | null = null;
  private readonly pending = new Set<Promise<void>>();
  private timer: unknown = null;
  private next = 0;
  private stopped = false;

  constructor(private readonly options: ChunkRecorderOptions) {
    this.clock = options.clock ?? realClock;
    this.chunkMs = options.chunkMs ?? 30_000;
    this.maxChunkMs = options.maxChunkMs ?? 60_000;
  }

  /** How many recorders have started (the next chunk's index). */
  get started(): number {
    return this.next;
  }

  get recording(): boolean {
    return this.current !== null && !this.stopped;
  }

  start(): void {
    if (this.current || this.stopped) return;
    this.current = this.launch();
    this.schedule();
  }

  /** End the current chunk now and begin the next one. */
  rotate(): void {
    if (!this.current || this.stopped) return;
    const old = this.current;
    this.current = this.launch();
    this.finish(old);
    this.schedule();
  }

  /** Stop recording; resolves once the last chunk has been handed over. */
  async stop(): Promise<void> {
    if (this.stopped) {
      await Promise.all([...this.pending]);
      return;
    }
    this.stopped = true;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    const last = this.current;
    this.current = null;
    if (last) this.finish(last);
    await Promise.all([...this.pending]);
  }

  // --- internals --------------------------------------------------------------

  private schedule(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.rotate();
    }, this.chunkMs);
  }

  private launch(): Running {
    const recorder = this.options.createRecorder();
    const index = this.next++;
    let resolve!: () => void;
    const done = new Promise<void>((r) => (resolve = r));
    const run: Running = { index, recorder, startedAt: this.clock.now(), stoppedAt: null, parts: [], settle: resolve };
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) run.parts.push(event.data);
    };
    recorder.onerror = (event) => this.options.onError?.(event);
    recorder.onstop = () => {
      this.emit(run);
      resolve();
    };
    this.pending.add(done);
    void done.then(() => this.pending.delete(done));
    try {
      recorder.start();
    } catch (err) {
      this.options.onError?.(err);
      resolve();
    }
    return run;
  }

  private finish(run: Running): void {
    run.stoppedAt = this.clock.now();
    try {
      if (run.recorder.state !== "inactive") run.recorder.stop();
      else {
        // onstop will not come again for a recorder that already stopped.
        run.recorder.onstop = null;
        this.emit(run);
        run.settle();
      }
    } catch (err) {
      this.options.onError?.(err);
      this.emit(run);
      run.settle();
    }
  }

  private emitted = new Set<number>();

  private emit(run: Running): void {
    if (this.emitted.has(run.index)) return;
    this.emitted.add(run.index);
    const end = run.stoppedAt ?? this.clock.now();
    const durationMs = Math.min(this.maxChunkMs, Math.max(1, Math.round(end - run.startedAt)));
    const body = new Blob(run.parts, { type: this.options.contentType });
    if (body.size === 0) return;
    this.options.onChunk({ index: run.index, body, durationMs, contentType: this.options.contentType, startedAt: run.startedAt, stoppedAt: end });
  }
}
