// Posting the recording notice in a Google Meet chat (keeper-consent KW-6).
// On when the person gave the extension Meet's pages and the app's, which the
// popup asks for; taking them back turns it off.

import { isNoticeFor, type MeetNoticeOutcome } from "@saas/contracts/clipper";
import { NOTICE_ORIGINS } from "./config.js";
import { inCall, postToChat } from "./meet.js";

const SCRIPT_ID = "recording-notice";
const CALL_PATH = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
/** A meeting's notice is remembered longer than any recording runs. */
const REMEMBERED_MS = 2 * 24 * 60 * 60_000;

export const noticesOn = (): Promise<boolean> => chrome.permissions.contains({ origins: NOTICE_ORIGINS });

/** Has the app's pages, open ones too, hand over their notices, or no longer. */
export async function followNotices(): Promise<void> {
  const on = await noticesOn();
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] })).length > 0;
  if (!on) {
    if (registered) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    return;
  }
  if (registered) return;
  const app = NOTICE_ORIGINS[1]!;
  await chrome.scripting.registerContentScripts([{ id: SCRIPT_ID, matches: [app], js: ["notice.js"], runAt: "document_start" }]);
  for (const tab of await chrome.tabs.query({ url: app })) {
    if (tab.id !== undefined) await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["notice.js"] }).catch(() => undefined);
  }
}

type Posted = Record<string, number>;
const readPosted = async () => ((await chrome.storage.local.get(["notices"])) as { notices?: Posted }).notices ?? {};

/** One after another, so two tabs with the same recording post once. */
let last: Promise<unknown> = Promise.resolve();

export function postNotice(raw: { meetingId?: unknown; text?: unknown }): Promise<MeetNoticeOutcome> {
  const mine = last.then(() => post(raw));
  last = mine.catch(() => undefined);
  return mine;
}

async function post(raw: { meetingId?: unknown; text?: unknown }): Promise<MeetNoticeOutcome> {
  if (!isNoticeFor(raw) || !(await noticesOn())) return "failed";
  const { meetingId, text } = raw;
  const now = Date.now();
  const posted = Object.fromEntries(Object.entries(await readPosted()).filter(([, at]) => now - at < REMEMBERED_MS));
  if (posted[meetingId] !== undefined) return "already";

  const tabs = (await chrome.tabs.query({ url: NOTICE_ORIGINS[0]! })).filter((tab) => tab.id !== undefined && tab.url && CALL_PATH.test(new URL(tab.url).pathname));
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
  await chrome.storage.local.set({ notices: { ...posted, [meetingId]: now } });
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: calls[0]! }, func: postToChat, args: [text] }).catch(() => []);
  const outcome = (answer?.result as MeetNoticeOutcome | undefined) ?? "unsure";
  if (outcome !== "posted" && outcome !== "unsure") await chrome.storage.local.set({ notices: posted });
  return outcome;
}
