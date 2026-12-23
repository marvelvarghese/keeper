// Names from Google Meet, in the background worker: turning them on and off,
// and asking the call's tab when the app asks. Off until the member turns
// them on in the popup, which asks the browser for Meet and the app's pages;
// taking that permission away turns them off.

import type { MeetNames } from "@saas/contracts/meetings-names";
import { APP_ORIGIN } from "./config.js";
import type { MeetTabAnswer } from "./messages.js";

const MEET = "https://meet.google.com/*";
export const NAMES_ORIGINS = [MEET, `${APP_ORIGIN}/*`];
const SCRIPTS: chrome.scripting.RegisteredContentScript[] = [
  { id: "meet", matches: [MEET], js: ["meet.js"], runAt: "document_idle", persistAcrossSessions: true },
  { id: "names-bridge", matches: [`${APP_ORIGIN}/*`], js: ["names-bridge.js"], runAt: "document_start", persistAcrossSessions: true },
];

export const namesOn = (): Promise<boolean> => chrome.permissions.contains({ origins: NAMES_ORIGINS });

/** Puts the scripts where they belong, in pages that are open too; or takes them away. */
export async function setNames(): Promise<boolean> {
  const on = await namesOn();
  const ids = SCRIPTS.map(({ id }) => id);
  const there = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (there.length > 0) await chrome.scripting.unregisterContentScripts({ ids: there.map(({ id }) => id) });
  if (!on) return false;
  await chrome.scripting.registerContentScripts(SCRIPTS);
  for (const { matches, js } of SCRIPTS) {
    for (const { id } of await chrome.tabs.query({ url: matches! })) {
      if (id !== undefined) await chrome.scripting.executeScript({ target: { tabId: id }, files: js! }).catch(() => undefined);
    }
  }
  return true;
}

export async function turnNamesOff(): Promise<boolean> {
  await chrome.permissions.remove({ origins: NAMES_ORIGINS });
  return setNames();
}

/** What the call's tab heard since it was last asked. */
export async function meetNames(): Promise<MeetNames> {
  if (!(await namesOn())) return { state: "none", spoken: [] };
  const tabs = await chrome.tabs.query({ url: MEET });
  const answers = await Promise.all(
    tabs.map(({ id }) => (id === undefined ? undefined : (chrome.tabs.sendMessage(id, { type: "meet-names" }) as Promise<MeetTabAnswer | undefined>).catch(() => undefined))),
  );
  const calls = answers.filter((answer) => answer?.call === true) as Array<Extract<MeetTabAnswer, { call: true }>>;
  if (calls.length === 0) return { state: "none", spoken: [] };
  // Which of them is recorded cannot be told: a wrong name is worse than none.
  if (calls.length > 1) return { state: "several", spoken: [] };
  return { state: calls[0]!.lost ? "lost" : "meet", spoken: calls[0]!.spoken };
}
