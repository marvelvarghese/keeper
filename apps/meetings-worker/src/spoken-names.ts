// The call's lines given to the people the call showed speaking
// (keeper-transcripts KV-9, design §6).
//
// Names come with the chunks (`x-meeting-names`, handlers/audio.ts) and are
// used once: when every chunk is transcribed and before the meeting is ready,
// so that notes and readers see them from the start. Each person gets a
// speaker key (`s1`…) with their name, source `app`, which a member can
// change. A line where nobody is clearly shown stays `them`, and so does all
// of it when the names stop: nothing here may fail a meeting.

import { nameOfLine, type SpokenName } from "@saas/contracts/meetings-names";
import type { Uuid } from "@saas/db/ids";
import type { MeetingsRepository } from "@saas/db/meetings";
import type { Env } from "./env.js";

const MAX_SPEAKERS = 999;

/** `MEETINGS_NAMES=meet`: names from Google Meet are taken. */
export function meetNamesOn(env: Env): boolean {
  return env.MEETINGS_NAMES === "meet";
}

export async function useSpokenNames(repo: MeetingsRepository, orgId: Uuid, meetingId: Uuid, at: Date): Promise<void> {
  const read = await repo.readSpokenNames(orgId, meetingId);
  if (!read.ok || !read.value) return;
  const { chunks, lines, keys } = read.value;
  const spoken: SpokenName[] = [];
  let offsetMs = 0;
  for (const chunk of chunks) {
    for (const { name, fromMs, toMs } of chunk.spoken) spoken.push({ name, fromMs: offsetMs + fromMs, toMs: offsetMs + toMs });
    offsetMs += chunk.durationMs;
  }

  const taken = new Set(keys);
  const speakers = new Map<string, { key: string; name: string; seqs: number[] }>();
  let next = 1;
  for (const line of lines) {
    const name = nameOfLine(spoken, line.startMs, line.endMs);
    if (name === null) continue;
    let speaker = speakers.get(name);
    if (!speaker) {
      while (taken.has(`s${next}`)) next += 1;
      if (next > MAX_SPEAKERS) continue;
      speaker = { key: `s${next++}`, name, seqs: [] };
      speakers.set(name, speaker);
    }
    speaker.seqs.push(line.seq);
  }
  await repo.nameLines(orgId, meetingId, [...speakers.values()], at);
}
