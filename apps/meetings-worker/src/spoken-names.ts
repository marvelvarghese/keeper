// The call's lines given to the people the call showed speaking
// (keeper-transcripts KV-9, design §6).
//
// Names come with the chunks (`x-meeting-names`, handlers/audio.ts) and are
// used once: when every chunk is transcribed and before the meeting is ready,
// so that notes and readers see them from the start. Each person gets a
// speaker key (`s1`…) with their name, source `app`, which a member can
// change. A line where nobody is clearly shown stays `them`, and so does all
// of it when the names stop: nothing here may fail a meeting. Two people who
// show the same name are one speaker.

import { namesOfLines, type SpokenName } from "@saas/contracts/meetings-names";
import type { Uuid } from "@saas/db/ids";
import type { MeetingsRepository } from "@saas/db/meetings";
import type { Env } from "./env.js";

/** More people than this are not told apart. */
const MAX_SPEAKERS = 50;

/** `MEETINGS_NAMES=meet`: names from Google Meet are taken. */
export function meetNamesOn(env: Env): boolean {
  return env.MEETINGS_NAMES === "meet";
}

/** `on` false: names held from before the flag was turned off are dropped. */
export async function useSpokenNames(repo: MeetingsRepository, orgId: Uuid, meetingId: Uuid, on: boolean, at: Date): Promise<void> {
  const taken = await repo.takeSpokenNames(orgId, meetingId);
  if (!on || !taken.ok || !taken.value) return;
  const { chunks, lines, keys } = taken.value;
  const spoken: SpokenName[] = [];
  let offsetMs = 0;
  // Names are placed as batch lines are, by the chunks before them. The live
  // clock also counts sound whose chunk never came (one that failed, or was cut
  // off by a crash), and a missing seq is the sign of it: past one, a live
  // line may be anyone's.
  let liveUntilMs = Infinity;
  for (const [i, chunk] of chunks.entries()) {
    if (chunk.seq !== i) liveUntilMs = Math.min(liveUntilMs, offsetMs);
    for (const { name, fromMs, toMs } of chunk.spoken) spoken.push({ name, fromMs: offsetMs + fromMs, toMs: offsetMs + toMs });
    offsetMs += chunk.durationMs;
  }

  const sure = lines.filter((line) => !line.live || line.endMs <= liveUntilMs);
  const used = new Set(keys);
  const speakers = new Map<string, { key: string; name: string; seqs: number[] }>();
  let next = 1;
  for (const [i, name] of namesOfLines(spoken, sure).entries()) {
    if (name === null) continue;
    let speaker = speakers.get(name);
    if (!speaker) {
      if (speakers.size === MAX_SPEAKERS) continue;
      while (used.has(`s${next}`)) next += 1;
      speaker = { key: `s${next++}`, name, seqs: [] };
      speakers.set(name, speaker);
    }
    speaker.seqs.push(sure[i]!.seq);
  }
  await repo.nameLines(orgId, meetingId, [...speakers.values()], at);
}
