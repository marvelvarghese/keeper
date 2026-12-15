import type { AudioStore } from "./audio/store.js";
import type { AiBinding, Transcriber } from "./stt/transcriber.js";

export interface Env {
  PLATFORM_DB?: D1Database;
  PAGES_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  /**
   * The files bucket pages-worker uses (KG-3): audio chunks live under
   * `meetings/<org>/<meeting>/`, never longer than it takes to transcribe them.
   */
  AUDIO?: R2Bucket;
  /** Workers AI (KG-3): speech-to-text with Whisper. */
  AI?: AiBinding;
  /** `workers-ai` (default) or `fake` (never in stage or prod). */
  MEETINGS_STT_PROVIDER?: string;
  ENVIRONMENT: string;
  /** Test seam: replaces the R2-backed store built from `AUDIO`. */
  AUDIO_STORE?: AudioStore;
  /** Test seam: replaces the transcriber `MEETINGS_STT_PROVIDER` selects. */
  TRANSCRIBER?: Transcriber;
}
