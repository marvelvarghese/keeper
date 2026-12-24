import type { AudioStore } from "./audio/store.js";
import type { LiveRuntime } from "./live/session.js";
import type { ChatModel } from "./chat/model.js";
import type { NotesModel } from "./llm/model.js";
import type { AiBinding, Transcriber } from "./stt/transcriber.js";

export interface Env {
  PLATFORM_DB?: D1Database;
  PAGES_WORKER?: Fetcher;
  MEMBERSHIP_WORKER?: Fetcher;
  POLICY_WORKER?: Fetcher;
  /** KX-3: sends a follow-up from the member's own mail. */
  INTEGRATIONS_WORKER?: Fetcher;
  /**
   * The files bucket pages-worker uses (KG-3): audio chunks live under
   * `meetings/<org>/<meeting>/`, never longer than it takes to transcribe them.
   */
  AUDIO?: R2Bucket;
  /** Workers AI (KG-3): speech-to-text with Whisper. */
  AI?: AiBinding;
  /** `workers-ai` (Whisper, default), `nova-3` (KV-1) or `fake` (never in stage or prod). */
  MEETINGS_STT_PROVIDER?: string;
  /**
   * KV-9: `meet` takes the names Google Meet shows, from the member's browser
   * extension. Anything else: they are not asked for, and dropped if sent.
   */
  MEETINGS_NAMES?: string;
  /**
   * KV-8: `nova-3` tells the speakers of a one-source recording apart after
   * Stop, and keeps its audio until then. Anything else: no pass, and audio
   * is deleted as it is transcribed.
   */
  MEETINGS_SPEAKER_PASS?: string;
  /** `anthropic` (default) or `fake` (never in stage or prod). KG-4. */
  MEETINGS_LLM_PROVIDER?: string;
  /** The model Enhance asks for; default `claude-opus-5-5`. */
  MEETINGS_LLM_MODEL?: string;
  /** KH-7: the chat's models for Fast and Deep; MEETINGS_LLM_MODEL for one that is not set. */
  MEETINGS_CHAT_FAST_MODEL?: string;
  MEETINGS_CHAT_DEEP_MODEL?: string;
  /**
   * The LLM provider's API key: a runtime secret the owner sets with
   * `orun secrets set MEETINGS_LLM_API_KEY`. Read by name only, never logged.
   * Absent → Enhance answers 503 `llm_not_configured`.
   */
  MEETINGS_LLM_API_KEY?: string;
  /** `on` puts the people of recorded meetings in their member's People and Companies (KE-2). Off in prod until the privacy page says so. */
  KNOWLEDGE_FILL?: string;
  ENVIRONMENT: string;
  /**
   * KG-6: the live transcript. `MeetingSession` Durable Objects, one per
   * meeting (`idFromName(meetingId)`), and which live provider they use:
   * `whisper-window` (default) or `workers-ai-stream` (src/stt/stream.ts).
   */
  MEETING_SESSION?: DurableObjectNamespace;
  MEETINGS_LIVE_PROVIDER?: string;
  /** KH-1: the chat. `Conversation` Durable Objects, one per conversation (`idFromName(conversationId)`). */
  CONVERSATION?: DurableObjectNamespace;
  /** Test seam: replaces the chat's model. */
  CHAT_MODEL?: ChatModel;
  /** Test seam: WebSocketPair, the 101 response, the clock and timers (src/live/session.ts). */
  LIVE_RUNTIME?: LiveRuntime;
  /** Test seam: replaces the R2-backed store built from `AUDIO`. */
  AUDIO_STORE?: AudioStore;
  /** Test seam: replaces the transcriber `MEETINGS_STT_PROVIDER` selects. */
  TRANSCRIBER?: Transcriber;
  /** Test seam: replaces the notes model `MEETINGS_LLM_PROVIDER` selects. */
  NOTES_MODEL?: NotesModel;
}
