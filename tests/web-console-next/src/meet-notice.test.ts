// KW-6: handing the recording notice to the browser extension.
import { MEET_NOTICE_OUTCOMES, type MeetNoticeMessage } from "@saas/contracts/clipper";
import { meetNoticeText, postInMeet } from "@web-console-next/lib/meetings/meet-notice";

const NOTICE = { meetingId: `mtg_${"a".repeat(32)}`, text: "I am recording." };
const WAITS = { heard: 20, done: 40 };

/** A window with an extension on it that answers. */
function page(extension?: (message: Extract<MeetNoticeMessage, { type: "keeper-notice" }>, say: (data: unknown, from?: object) => void) => void) {
  const heard = new Set<(e: MessageEvent) => void>();
  const win = {
    location: { origin: "https://app.test" },
    addEventListener: (_: string, f: (e: MessageEvent) => void) => void heard.add(f),
    removeEventListener: (_: string, f: (e: MessageEvent) => void) => void heard.delete(f),
    postMessage: (data: Extract<MeetNoticeMessage, { type: "keeper-notice" }>, to: string) => {
      expect(to).toBe("https://app.test");
      extension?.(data, (answer, from = {}) => [...heard].forEach((f) => f({ data: answer, origin: "https://app.test", source: win, ...from } as unknown as MessageEvent)));
    },
  };
  return { win: win as unknown as Window, heard };
}

it("says how it went, once the extension has heard", async () => {
  const steps: string[] = [];
  const { win, heard } = page((m, say) => {
    expect(m).toMatchObject(NOTICE);
    say({ type: "keeper-notice-heard", nonce: m.nonce });
    say({ type: "keeper-notice-done", nonce: m.nonce, outcome: "posted" });
  });
  expect(await postInMeet(win, NOTICE, () => steps.push("heard"), WAITS)).toBe("posted");
  expect([steps, heard.size]).toEqual([["heard"], 0]);
});

it("without an extension, or with an answer that is not its own, there is nothing to say", async () => {
  expect(await postInMeet(page().win, NOTICE, () => undefined, WAITS)).toBeNull();
  const wrong = (from: object, over: object = {}) => page((m, say) => say({ type: "keeper-notice-done", nonce: m.nonce, outcome: "posted", ...over }, from)).win;
  for (const win of [wrong({ origin: "https://evil.test" }), wrong({ source: {} }), wrong({}, { nonce: "n".repeat(32) }), wrong({}, { outcome: "great" })]) expect(await postInMeet(win, NOTICE, () => undefined, WAITS)).toBeNull();
  expect(await postInMeet(page((m, say) => say({ type: "keeper-notice-heard", nonce: m.nonce })).win, { ...NOTICE, text: "a".repeat(1_201) }, () => undefined, WAITS)).toBeNull();
});

it("one that heard and never says how it went leaves it unsure", async () => {
  expect(await postInMeet(page((m, say) => say({ type: "keeper-notice-heard", nonce: m.nonce })).win, NOTICE, () => undefined, WAITS)).toBe("unsure");
});

it("every way it can fail says so, and points to Copy", () => {
  for (const outcome of MEET_NOTICE_OUTCOMES) expect([outcome, meetNoticeText(outcome)]).toEqual([outcome, expect.stringMatching(outcome === "posted" || outcome === "already" ? /^Posted/ : /cop(y|ied)/i)]);
});
