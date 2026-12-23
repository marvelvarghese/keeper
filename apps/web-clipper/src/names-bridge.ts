// On the app's pages, once the member has turned names on: passes the app's
// question to the background worker, and the answer back. The app asks only
// while it records a call.

import { MEET_NAMES_ANSWER, MEET_NAMES_ASK, type MeetNames } from "@saas/contracts/meetings-names";
import type { Reply } from "./messages.js";

declare global {
  var keeperNamesBridge: true | undefined;
}

if (window === window.top && !globalThis.keeperNamesBridge) {
  globalThis.keeperNamesBridge = true;
  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin || (event.data as { type?: unknown } | null)?.type !== MEET_NAMES_ASK) return;
    chrome.runtime
      .sendMessage({ type: "meet-names" })
      .then((reply: Reply<MeetNames> | undefined) => {
        if (reply?.ok) window.postMessage({ type: MEET_NAMES_ANSWER, answer: reply.value }, location.origin);
      })
      // The extension was updated or removed under this page.
      .catch(() => undefined);
  });
}
