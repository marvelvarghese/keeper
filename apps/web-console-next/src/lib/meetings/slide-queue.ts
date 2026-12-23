/**
 * Slides on their way to the server (KY-1): one at a time, in order. One that
 * a lost network kept back waits in memory and goes when the next is due or
 * the browser is back online; one the server refuses is gone. Pure TypeScript.
 */

import { SNAPSHOTS_MAX_PER_MEETING } from "@saas/contracts/meetings";

/** After a failure that may pass, unless something asks for it earlier. */
const RETRY_AFTER_MS = 15_000;

export interface Slide {
  picture: Blob;
  atMs: number;
  hash: string;
}

/** Why nothing more is taken; null: only this one was refused. */
export type SlideRefusal = "workspace" | "full" | "over" | null;

/** What a failed upload means. `retry`: it may yet go through. */
export function slideRefusal(err: unknown): SlideRefusal | "retry" {
  const { status, code } = (err ?? {}) as { status?: number; code?: string };
  if (typeof status !== "number" || status === 0 || status === 401 || status === 408 || status === 429 || status >= 500) return "retry";
  if (code === "turned_off_by_workspace") return "workspace";
  if (code === "snapshot_limit_reached") return "full";
  // Stopped, blocked by a rule, or the page is gone: the recording's own calls say which.
  if (status === 409 || status === 403 || status === 404) return "over";
  return null;
}

export class SlideQueue {
  private waiting: Slide[] = [];
  private sending: Promise<void> | null = null;
  private closed = false;
  kept = 0;
  private again: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (slide: Slide) => Promise<void>,
    private readonly on: { kept: (count: number) => void; refused: (why: Exclude<SlideRefusal, null>) => void },
    /** Whether it is worth trying now. */
    private readonly ready: () => boolean = () => true,
  ) {}

  get size(): number {
    return this.waiting.length;
  }

  add(slide: Slide): void {
    // More than a meeting keeps would only fill the memory.
    if (this.closed || this.waiting.length + this.kept >= SNAPSHOTS_MAX_PER_MEETING) return;
    this.waiting.push(slide);
    void this.flush();
  }

  /** Send what waits, until something keeps it back. */
  flush(): Promise<void> {
    this.sending ??= this.run().finally(() => {
      this.sending = null;
    });
    return this.sending;
  }

  /** Before Stop, after which the server takes none: wait this long for what is left, then let it go. Answers how many did not make it. */
  async finish(withinMs: number): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.flush(), new Promise<void>((resolve) => (timer = setTimeout(resolve, withinMs)))]);
    clearTimeout(timer);
    const left = this.waiting.length;
    this.dispose();
    return left;
  }

  dispose(): void {
    this.closed = true;
    if (this.again) clearTimeout(this.again);
    this.again = null;
    this.waiting = [];
  }

  private async run(): Promise<void> {
    while (this.waiting.length > 0 && this.ready()) {
      const slide = this.waiting[0]!;
      try {
        await this.send(slide);
        if (this.waiting[0] === slide) this.waiting.shift();
        this.kept += 1;
        if (this.closed) continue;
        this.on.kept(this.kept);
        if (this.kept >= SNAPSHOTS_MAX_PER_MEETING) {
          this.dispose();
          this.on.refused("full");
        }
      } catch (err) {
        const why = slideRefusal(err);
        if (why === "retry" && !this.closed) this.again ??= setTimeout(() => {
          this.again = null;
          void this.flush();
        }, RETRY_AFTER_MS);
        if (why === "retry" || this.closed) return;
        this.waiting.shift();
        if (why) {
          this.dispose();
          this.on.refused(why);
          return;
        }
      }
    }
  }
}
