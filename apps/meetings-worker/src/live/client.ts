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
export async function stopLiveSession(env: Env, meetingId: Uuid, budgetMs: number): Promise<void> {
  const sessions = env.MEETING_SESSION;
  if (!sessions) return;
  const stub = sessions.get(sessions.idFromName(meetingId));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stub.fetch(new Request(`${LIVE_SESSION_HOST}/stop`, { method: "POST" })).then((res) => res.body?.cancel()),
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
