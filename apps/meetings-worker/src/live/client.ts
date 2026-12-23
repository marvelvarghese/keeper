// The worker's side of the MeetingSession Durable Object (KG-6), for routes
// other than the socket itself.

import type { Uuid } from "@saas/db/ids";
import type { Env } from "../env.js";
import { LIVE_SESSION_HOST } from "./session.js";

/** How long Stop waits for the live session to transcribe its last audio and close. */
export const LIVE_STOP_BUDGET_MS = 10_000;

/**
 * Stop (src/handlers/audio.ts) ends the meeting's live session: its last
 * audio is transcribed and every socket closes with `stopped`, before the
 * batch pass looks at what the live segments cover. Bounded: a session that
 * does not answer in time is closed by its own idle check.
 */
export function stopLiveSession(env: Env, meetingId: Uuid, budgetMs: number): Promise<void> {
  return tellSession(env, meetingId, "/stop", budgetMs);
}

/** How long a participant's stop waits for the recorder's sockets to close. */
export const LIVE_HALT_BUDGET_MS = 3_000;

/** KW-2: close the live session at once, for good, transcribing nothing more. */
export function haltLiveSession(env: Env, meetingId: Uuid, budgetMs: number): Promise<void> {
  return tellSession(env, meetingId, "/halt", budgetMs);
}

async function tellSession(env: Env, meetingId: Uuid, path: "/stop" | "/halt", budgetMs: number): Promise<void> {
  const sessions = env.MEETING_SESSION;
  if (!sessions) return;
  const stub = sessions.get(sessions.idFromName(meetingId));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stub.fetch(new Request(`${LIVE_SESSION_HOST}${path}`, { method: "POST" })).then((res) => res.body?.cancel()),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, budgetMs);
      }),
    ]);
  } catch {
    // The session is gone or failing; the batch pass covers its audio.
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
