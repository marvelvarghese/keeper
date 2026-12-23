/**
 * Names from Google Meet (KV-9): while a call is recorded, the browser
 * extension is asked once a second who Meet's page shows speaking, and each
 * chunk takes what came. Without the extension nothing answers, and nothing
 * is shown. The page is passed in: tested in tests/web-console-next.
 */

import { isMeetNames, MEET_NAMES_ANSWER, MEET_NAMES_ASK, MEET_NAMES_ASK_MS, type MeetNamesState, type SpokenName } from "@saas/contracts/meetings-names";

/** `silent`: a call is read and heard, and no name comes. */
export type MeetNamesStatus = MeetNamesState | "silent";

/** This much of the call heard with nobody named: Meet's page has changed. */
const SILENT_AFTER_ASKS = 30;
/** An extension that has answered and is silent for this many asks is gone. */
const GONE_AFTER_ASKS = 5;
/** How long Stop waits for the last names. */
const FINISH_MS = 400;
/** Pauses up to this long are not worth an interval of their own. */
const JOIN_MS = 500;

type Page = Pick<Window, "postMessage" | "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval" | "setTimeout"> & { location: { origin: string } };

export class MeetNamesReader {
  private spoken: SpokenName[] = [];
  private timer: number | null = null;
  private unnamed = 0;
  private unanswered = 0;
  /** A call was read in this recording. */
  private seen = false;
  private answered: (() => void) | null = null;

  constructor(
    private readonly page: Page,
    private readonly onStatus: (status: MeetNamesStatus | null) => void,
    /** Whether the call was heard since the last ask. */
    private readonly callHeard: () => boolean,
  ) {}

  start(): void {
    this.page.addEventListener("message", this.onMessage);
    this.timer = this.page.setInterval(this.ask, MEET_NAMES_ASK_MS);
    this.ask();
  }

  stop(): void {
    if (this.timer !== null) this.page.clearInterval(this.timer);
    this.timer = null;
    this.page.removeEventListener("message", this.onMessage);
    this.onStatus(null);
  }

  /** Ask once more, wait a moment for the answer, and stop. */
  async finish(): Promise<void> {
    if (this.timer === null) return;
    await new Promise<void>((resolve) => {
      this.answered = resolve;
      this.page.setTimeout(resolve, FINISH_MS);
      this.ask();
    });
    this.stop();
  }

  /** What came since the last chunk, from the start of this one; the end of the last chunk's names come out negative. */
  take(startedAt: number): { names?: SpokenName[] } {
    const names = this.spoken.map(({ name, fromMs, toMs }) => ({ name, fromMs: Math.round(fromMs - startedAt), toMs: Math.round(toMs - startedAt) }));
    this.spoken = [];
    return names.length > 0 ? { names } : {};
  }

  private readonly ask = () => {
    this.unanswered += 1;
    if (this.seen && this.unanswered > GONE_AFTER_ASKS) this.onStatus("lost");
    this.page.postMessage({ type: MEET_NAMES_ASK }, this.page.location.origin);
  };

  private readonly onMessage = (event: MessageEvent) => {
    if (event.source !== (this.page as unknown) || event.origin !== this.page.location.origin) return;
    const data = event.data as { type?: unknown; answer?: unknown } | null;
    if (typeof data !== "object" || data === null || data.type !== MEET_NAMES_ANSWER || !isMeetNames(data.answer)) return;
    const { state, spoken } = data.answer;
    this.unanswered = 0;
    this.seen ||= state === "meet";
    for (const interval of spoken) {
      const last = [...this.spoken].reverse().find((other) => other.name === interval.name);
      if (last && interval.fromMs - last.toMs <= JOIN_MS && interval.fromMs >= last.fromMs) last.toMs = Math.max(last.toMs, interval.toMs);
      else this.spoken.push({ ...interval });
    }
    if (spoken.length > 0) this.unnamed = 0;
    else if (state === "meet" && this.callHeard()) this.unnamed += 1;
    if (state === "meet") this.onStatus(this.unnamed >= SILENT_AFTER_ASKS ? "silent" : "meet");
    // A call that was read and is not there any more has no names to give.
    else this.onStatus(state === "none" && this.seen ? "lost" : state);
    this.answered?.();
  };
}

export function meetNamesLine(status: MeetNamesStatus | null): string | null {
  switch (status) {
    case "meet":
      return "Names come from Google Meet when the recording ends.";
    case "several":
      return "More than one Google Meet call is open, so lines say Me and Them.";
    case "lost":
    case "silent":
      return "Names from Google Meet stopped coming. Lines without one say Me and Them.";
    default:
      return null;
  }
}
