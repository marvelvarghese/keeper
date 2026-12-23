// Names from Google Meet, in the background worker: turning them on and off,
// and asking the call's tab when the app asks. Off until the member turns
// them on in the popup, which asks the browser for Meet and the app's pages;
// taking that permission away turns them off.

import type { MeetNames } from "@saas/contracts/meetings-names";
import { APP_ORIGIN } from "./config.js";
import type { MeetTabAnswer, MeetTabCall, MeetTabRequest } from "./messages.js";

const MEET = "https://meet.google.com/*";
export const NAMES_ORIGINS = [MEET, `${APP_ORIGIN}/*`];
const SCRIPTS: chrome.scripting.RegisteredContentScript[] = [
  { id: "meet", matches: [MEET], js: ["meet.js"], runAt: "document_idle", persistAcrossSessions: true },
  { id: "names-bridge", matches: [`${APP_ORIGIN}/*`], js: ["names-bridge.js"], runAt: "document_start", persistAcrossSessions: true },
];

export const namesOn = (): Promise<boolean> => chrome.permissions.contains({ origins: NAMES_ORIGINS });

let working: Promise<unknown> = Promise.resolve();

/**
 * Puts the scripts where they belong, in pages that are open too; or takes
 * them away. One at a time: the popup asks for it, and so does the browser
 * when the permission changes, at the same moment.
 */
export function setNames(): Promise<boolean> {
  const next = working.then(apply, apply);
  working = next.catch(() => undefined);
  return next;
}

async function apply(): Promise<boolean> {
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

const ask = <T>(tab: chrome.tabs.Tab, request: MeetTabRequest): Promise<T | undefined> =>
  tab.id === undefined ? Promise.resolve(undefined) : (chrome.tabs.sendMessage(tab.id, request) as Promise<T | undefined>).catch(() => undefined);

/** What the call's tab heard since it was last asked. Only a call that is the only one is read. */
export async function meetNames(): Promise<MeetNames> {
  const nothing = (state: MeetNames["state"]): MeetNames => ({ state, spoken: [] });
  if (!(await namesOn())) return nothing("none");
  const tabs = await Promise.all((await chrome.tabs.query({ url: MEET })).map(async (tab) => ({ tab, is: await ask<MeetTabCall>(tab, { type: "meet-call" }) })));
  // A call's address stays when the call is left: what shows people is a call.
  const calls = tabs.filter(({ is }) => is?.call && is.people);
  // Which of them is recorded cannot be told: a wrong name is worse than none.
  if (calls.length > 1) return nothing("several");
  if (calls.length === 0) return nothing(tabs.some(({ tab, is }) => is?.call && tab.audible) ? "lost" : "none");
  const answer = await ask<MeetTabAnswer>(calls[0]!.tab, { type: "meet-names" });
  return answer ? { state: answer.lost ? "lost" : "meet", spoken: answer.spoken } : nothing("none");
}
