// Posting the recording notice in a Google Meet chat (keeper-consent KW-6),
// when the app hands it over. Off until someone turns it on (meet-access.ts).

import { isNoticeFor, type MeetNoticeOutcome } from "@saas/contracts/clipper";
import { MEET_ORIGINS } from "./config.js";
import { isOn } from "./meet-access.js";
import { inCall, postToChat } from "./post-notice.js";

const CALL_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** A meeting's notice is remembered longer than any recording runs. */
const REMEMBERED_MS = 2 * 24 * 60 * 60_000;

/** When each was tried, and whether it is known to be in the chat. */
type Posted = Record<string, { at: number; sure: boolean }>;
const readPosted = async () => ((await chrome.storage.local.get(["notices"])) as { notices?: Posted }).notices ?? {};

/** One after another, so two tabs with the same recording post once. */
let last: Promise<unknown> = Promise.resolve();

export function postNotice(raw: { meetingId?: unknown; text?: unknown }): Promise<MeetNoticeOutcome> {
  const mine = last.then(() => post(raw));
  last = mine.catch(() => undefined);
  return mine;
}

async function post(raw: { meetingId?: unknown; text?: unknown }): Promise<MeetNoticeOutcome> {
  if (!isNoticeFor(raw) || !(await isOn("notice"))) return "failed";
  const { meetingId, text } = raw;
  const now = Date.now();
  const posted = Object.fromEntries(Object.entries(await readPosted()).filter(([, { at }]) => now - at < REMEMBERED_MS));
  const before = posted[meetingId];
  if (before) return before.sure ? "already" : "unsure";

  const tabs = (await chrome.tabs.query({ url: MEET_ORIGINS[0]! })).filter((tab) => tab.id !== undefined && tab.url && CALL_PATH.test(new URL(tab.url).pathname));
  const asked = await Promise.all(
    tabs.map(async (tab) => {
      const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: inCall }).catch(() => []);
      return answer?.result === true ? tab.id! : null;
    }),
  );
  const calls = asked.filter((id) => id !== null);
  if (calls.length === 0) return "no_call";
  // Not guessed: it would tell the people of another call.
  if (calls.length > 1) return "several_calls";

  // Noted first: stopped half way, it is not posted a second time.
  const note = (sure: boolean) => chrome.storage.local.set({ notices: { ...posted, [meetingId]: { at: now, sure } } });
  await note(false);
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: calls[0]! }, func: postToChat, args: [text] }).catch(() => []);
  const outcome = (answer?.result as MeetNoticeOutcome | undefined) ?? "unsure";
  if (outcome === "posted") await note(true);
  else if (outcome !== "unsure") await chrome.storage.local.set({ notices: posted });
  return outcome;
}
