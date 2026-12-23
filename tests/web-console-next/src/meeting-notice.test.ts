import type { GetMeetingPrefsResponse } from "@saas/contracts/meetings";
import { MEETING_LANGUAGES } from "@saas/contracts/meetings";
import { noticeLanguage, noticeProblem, noticeText, offersNotice, withOthers, type NoticeWords } from "@web-console-next/lib/meetings/notice";

// KW-1: the notice a member can paste for the people they record.

const LINK = "https://app.example/r/abc";
const words = (over: Partial<NoticeWords> = {}): string =>
  noticeText({ workspace: null, own: null, languages: ["en"], app: "Keeper", link: LINK, ...over });

describe("what it says", () => {
  it("names the app, says the audio is deleted, and ends with the link", () => {
    expect(words()).toBe(
      `I'm using Keeper to take notes. It records audio to write a transcript, and the audio is then deleted. See or stop it: ${LINK}`,
    );
    expect(words({ link: null })).toBe("I'm using Keeper to take notes. It records audio to write a transcript, and the audio is then deleted.");
  });

  it("is in the first language it has a text in: the meeting's, the member's, the browser's, else English", () => {
    expect(noticeLanguage(null, "de", "fr")).toBe("de");
    expect(noticeLanguage("cy", null, "pt-BR")).toBe("pt");
    expect(noticeLanguage(null, undefined, "xx")).toBe("en");
    expect(noticeLanguage("constructor")).toBe("en");
    expect(words({ languages: ["es", "en"] })).toMatch(/^Estoy usando Keeper/);
  });

  it("every language names the app once and leaves no placeholder", () => {
    for (const language of MEETING_LANGUAGES) {
      const text = words({ languages: [language] });
      expect(text.split("Keeper")).toHaveLength(2);
      expect(text).not.toMatch(/[{}]/);
      expect(text.endsWith(LINK)).toBe(true);
    }
  });

  it("the workspace's text goes before the member's, and both before ours", () => {
    expect(words({ workspace: "We record.", own: "I record." })).toBe(`We record. ${LINK}`);
    expect(words({ workspace: " ", own: "I record." })).toBe(`I record. ${LINK}`);
    expect(words({ own: "See {link} to stop." })).toBe(`See ${LINK} to stop.`);
    expect(words({ own: "I record. {link}", link: null })).toBe("I record.");
  });

  it("has a length", () => {
    expect(noticeProblem("a".repeat(1000))).toBeNull();
    expect(noticeProblem("a".repeat(1001))).toMatch(/1001/);
  });
});

describe("when it is offered", () => {
  const prefs = (noticeOffer: boolean, noticeRequired: boolean) => ({ prefs: { noticeOffer }, workspace: { noticeRequired } }) as unknown as GetMeetingPrefsResponse;

  it("with others, unless the member turned it off; always when the workspace requires it", () => {
    expect(offersNotice(prefs(true, false), true)).toBe(true);
    expect(offersNotice(prefs(true, false), false)).toBe(false);
    expect(offersNotice(prefs(false, false), true)).toBe(false);
    expect(offersNotice(prefs(false, true), true)).toBe(true);
    expect(offersNotice(prefs(false, true), false)).toBe(true);
    // Settings that could not be read: offered by default (KW-C).
    expect(offersNotice(undefined, true)).toBe(true);
  });

  it("others are a call, or anyone in the event but the member", () => {
    const me = { name: "Ada", email: "Ada@x.example" };
    const base = { call: false, myEmail: "ada@x.example" };
    expect(withOthers({ ...base, attendees: [] })).toBe(false);
    expect(withOthers({ ...base, attendees: [me] })).toBe(false);
    expect(withOthers({ ...base, attendees: [me, { name: "Jo", email: null }] })).toBe(true);
    expect(withOthers({ ...base, call: true, attendees: [] })).toBe(true);
  });
});
