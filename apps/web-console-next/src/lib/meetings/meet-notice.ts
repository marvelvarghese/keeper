/**
 * Handing the recording notice to the browser extension, which posts it in the
 * chat of the Google Meet call this browser is in, where the person turned
 * that on there (keeper-consent KW-6, contracts/clipper.ts).
 */

import { MEET_NOTICE_MAX_LENGTH, readMeetNoticeMessage, type MeetNoticeMessage, type MeetNoticeOutcome } from "@saas/contracts/clipper";

type Win = Pick<Window, "addEventListener" | "removeEventListener" | "postMessage" | "location">;

/** How it went; null when no extension answers, or it is not turned on. `heard` once one does. Nothing waits for it, so a worker that is slow to start has its time. */
export function postInMeet(win: Win, notice: { meetingId: string; text: string }, heard: () => void, waits = { heard: 10_000, done: 40_000 }): Promise<MeetNoticeOutcome | null> {
  if (notice.text.length > MEET_NOTICE_MAX_LENGTH) return Promise.resolve(null);
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return new Promise((resolve) => {
    const finish = (outcome: MeetNoticeOutcome | null) => {
      win.removeEventListener("message", listen);
      clearTimeout(timer);
      resolve(outcome);
    };
    const listen = (event: MessageEvent) => {
      const message = readMeetNoticeMessage(event, win);
      if (message?.nonce !== nonce) return;
      if (message.type === "keeper-notice-done") finish(message.outcome);
      if (message.type === "keeper-notice-heard") {
        clearTimeout(timer);
        timer = setTimeout(() => finish("unsure"), waits.done);
        heard();
      }
    };
    let timer = setTimeout(() => finish(null), waits.heard);
    win.addEventListener("message", listen);
    win.postMessage({ type: "keeper-notice", nonce, ...notice } satisfies MeetNoticeMessage, win.location.origin);
  });
}

const NOT_POSTED: Record<Exclude<MeetNoticeOutcome, "posted" | "already">, string> = {
  no_call: "Not posted: no Google Meet call is open in this browser. Copy it instead.",
  several_calls: "Not posted: more than one Google Meet call is open. Copy it into the right one.",
  no_chat: "Not posted: the call's chat couldn't be opened. Copy it instead.",
  draft: "Not posted: you have an unsent message in the call's chat. Copy it instead.",
  too_long: "Not posted: it's too long for Google Meet's chat. Copy it and shorten it.",
  failed: "Couldn't post it in Google Meet. Copy it instead.",
  unsure: "It may not have been posted. Look in the call's chat, and copy it if it isn't there.",
};

export function meetNoticeText(outcome: MeetNoticeOutcome): string {
  return outcome === "posted" || outcome === "already" ? "Posted in the Google Meet chat." : NOT_POSTED[outcome];
}
