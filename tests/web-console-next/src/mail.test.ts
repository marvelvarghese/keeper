import type { FollowUpDraft } from "@saas/contracts/follow-ups";
import { withState } from "@web-console-next/lib/meetings/follow-up";
import { MAIL_NOT_SENT_REASONS } from "@saas/contracts/mail";
import { cantSendYet, disconnectedNote, mailConnectKey, needsConnecting, notSentText, peopleLine } from "@web-console-next/lib/mail";

describe("sending a follow-up from one's own mail (KX-3)", () => {
  it("says why it was not sent, whatever the reason, and offers to connect only where that helps", () => {
    for (const reason of [...MAIL_NOT_SENT_REASONS, "something new", undefined]) expect(notSentText(reason, "google")).toMatch(/^Not sent: .+\.$/);
    expect(MAIL_NOT_SENT_REASONS.filter(needsConnecting)).toEqual(["not_connected", "reconnect"]);
    expect(notSentText("limit", "microsoft")).toContain("Microsoft");
  });
  it("needs someone to send to and something to say", () => {
    expect(cantSendYet({ to: [], body: "Hi" })).toMatch(/who/);
    expect(cantSendYet({ to: ["a@x.org"], body: " \n" })).toMatch(/message/);
    expect(cantSendYet({ to: ["a@x.org", "å@x.org"], body: "Hi" })).toContain("å@x.org");
    expect(cantSendYet({ to: ["a@x.org"], body: "Hi" })).toBeNull();
  });
  it("takes an answer that says nothing of sending for a draft", () => {
    const draft = { id: "fup_1", state: undefined } as unknown as FollowUpDraft;
    expect(withState(draft).state).toBe("draft");
    expect(withState({ ...draft, state: "unknown" }).state).toBe("unknown");
  });
  it("names two people, and counts more", () => {
    expect([["a@x.org"], ["a@x.org", "b@x.org"], ["a@x.org", "b@x.org", "c@x.org"]].map(peopleLine)).toEqual(["a@x.org", "a@x.org and b@x.org", "a@x.org and 2 others"]);
  });
  it("says what is left to do when the provider was not told, and keeps its connect apart from the calendar's", () => {
    expect(disconnectedNote("google", true)).toBe("Gmail disconnected");
    expect(disconnectedNote("microsoft", false)).toContain("Microsoft account");
    expect(mailConnectKey("google")).not.toBe("google");
  });
});
