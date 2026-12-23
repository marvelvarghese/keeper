// What the extension may do in Google Meet: read who speaks (KV-9) and post
// the recording notice (KW-6). Both need the same access from the browser, so
// having it says nothing of which was wanted: each has a choice of its own,
// and is on when it was chosen and the access is there. The access goes when
// neither is wanted, and taking it away in the browser turns both off.

import { MEET_ORIGINS } from "./config.js";
import { hasNames } from "./has-names.js";

export type MeetUse = "names" | "notice";
type Chosen = Partial<Record<MeetUse, boolean>>;

const [MEET, APP] = MEET_ORIGINS as [string, string];
const SCRIPTS: Record<MeetUse, chrome.scripting.RegisteredContentScript[]> = {
  names: [
    { id: "meet", matches: [MEET], js: ["meet.js"], runAt: "document_idle", persistAcrossSessions: true },
    { id: "names-bridge", matches: [APP], js: ["names-bridge.js"], runAt: "document_start", persistAcrossSessions: true },
  ],
  notice: [{ id: "recording-notice", matches: [APP], js: ["notice.js"], runAt: "document_start", persistAcrossSessions: true }],
};
const USES = Object.keys(SCRIPTS) as MeetUse[];

const readChosen = async (): Promise<Chosen> => ((await chrome.storage.local.get(["meet"])) as { meet?: Chosen }).meet ?? {};

/** Names alone could be on before there was a choice to keep: then the access was given for them. */
const wanted = (chosen: Chosen, use: MeetUse): boolean => (use === "names" ? hasNames() && (chosen.names ?? true) : chosen[use] === true);

export async function isOn(use: MeetUse): Promise<boolean> {
  return wanted(await readChosen(), use) && (await chrome.permissions.contains({ origins: MEET_ORIGINS }));
}

let working: Promise<unknown> = Promise.resolve();
/** One at a time: the popup asks, and so does the browser when the access changes, at the same moment. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = working.then(work, work);
  working = next.catch(() => undefined);
  return next;
}

/**
 * The person is about to be asked by the browser, which may close the popup.
 * `others`: whether the other use was on when they clicked. Written before
 * the access can be there, so that giving it for one never turns on both.
 */
export function choose(use: MeetUse, others: boolean): Promise<void> {
  const other: MeetUse = use === "names" ? "notice" : "names";
  return inTurn(() => chrome.storage.local.set({ meet: { [use]: true, [other]: others } satisfies Chosen }));
}

export function turnOff(use: MeetUse): Promise<boolean> {
  return inTurn(async () => {
    const chosen = { ...(await readChosen()), [use]: false };
    await chrome.storage.local.set({ meet: chosen });
    if (!USES.some((each) => wanted(chosen, each))) await chrome.permissions.remove({ origins: MEET_ORIGINS });
    await apply();
    return false;
  });
}

/** Puts the scripts where they belong, in pages that are open too, or takes them away; says whether `use` is on. */
export function follow(use: MeetUse): Promise<boolean> {
  return inTurn(async () => {
    await apply();
    return isOn(use);
  });
}

async function apply(): Promise<void> {
  const ids = USES.flatMap((use) => SCRIPTS[use].map(({ id }) => id));
  const there = await chrome.scripting.getRegisteredContentScripts({ ids });
  if (there.length > 0) await chrome.scripting.unregisterContentScripts({ ids: there.map(({ id }) => id) });
  const scripts = (await Promise.all(USES.map(async (use) => ((await isOn(use)) ? SCRIPTS[use] : [])))).flat();
  if (scripts.length === 0) return;
  await chrome.scripting.registerContentScripts(scripts);
  for (const { matches, js } of scripts) {
    for (const { id } of await chrome.tabs.query({ url: matches! })) {
      if (id !== undefined) await chrome.scripting.executeScript({ target: { tabId: id }, files: js! }).catch(() => undefined);
    }
  }
}
