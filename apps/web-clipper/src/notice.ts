// On the app's pages, where the person turned the notice on (KW-6): takes the
// text the app offers when a recording starts, and says how posting it went.

import { readMeetNoticeMessage, type MeetNoticeMessage, type MeetNoticeOutcome } from "@saas/contracts/clipper";
import type { NoticeRequest, Reply } from "./messages.js";

const here = globalThis as { keeperNotice?: true };

// Put in by hand into pages that were open already, so it may come twice.
if (window === window.top && !here.keeperNotice) {
  here.keeperNotice = true;
  const say = (message: MeetNoticeMessage) => window.postMessage(message, location.origin);
  window.addEventListener("message", (e) => {
    const message = readMeetNoticeMessage(e, window);
    if (message?.type !== "keeper-notice") return;
    const { nonce, meetingId, text } = message;
    void (async () => {
      const ask = <T>(request: NoticeRequest) => chrome.runtime.sendMessage(request) as Promise<Reply<T> | undefined>;
      // Turned off since, or the extension was replaced: nobody is here.
      const on = await ask<boolean>({ type: "notice-on" }).catch(() => undefined);
      if (!on?.ok || !on.value) return;
      say({ type: "keeper-notice-heard", nonce });
      const reply = await ask<MeetNoticeOutcome>({ type: "notice", meetingId, text }).catch(() => undefined);
      say({ type: "keeper-notice-done", nonce, outcome: reply?.ok ? reply.value : "unsure" });
    })();
  });
}
