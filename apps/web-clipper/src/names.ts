// Names from Google Meet, in the background worker: asking the call's tab
// when the app asks. Off until the member turns them on (meet-access.ts).

import type { MeetNames } from "@saas/contracts/meetings-names";
import { MEET_ORIGINS } from "./config.js";
import { isOn } from "./meet-access.js";
import type { MeetTabAnswer, MeetTabCall, MeetTabRequest } from "./messages.js";

const ask = <T>(tab: chrome.tabs.Tab, request: MeetTabRequest): Promise<T | undefined> =>
  tab.id === undefined ? Promise.resolve(undefined) : (chrome.tabs.sendMessage(tab.id, request) as Promise<T | undefined>).catch(() => undefined);

/** What the call's tab heard since it was last asked. Only a call that is the only one is read. */
export async function meetNames(): Promise<MeetNames> {
  const nothing = (state: MeetNames["state"]): MeetNames => ({ state, spoken: [] });
  if (!(await isOn("names"))) return nothing("none");
  const tabs = await Promise.all((await chrome.tabs.query({ url: MEET_ORIGINS[0]! })).map(async (tab) => ({ tab, is: await ask<MeetTabCall>(tab, { type: "meet-call" }) })));
  // A call's address stays when the call is left: what shows people is a call.
  const calls = tabs.filter(({ is }) => is?.call && is.people);
  // Which of them is recorded cannot be told: a wrong name is worse than none.
  if (calls.length > 1) return nothing("several");
  if (calls.length === 0) return nothing(tabs.some(({ tab, is }) => is?.call && tab.audible) ? "lost" : "none");
  const answer = await ask<MeetTabAnswer>(calls[0]!.tab, { type: "meet-names" });
  return answer ? { state: answer.lost ? "lost" : "meet", spoken: answer.spoken } : nothing("none");
}
