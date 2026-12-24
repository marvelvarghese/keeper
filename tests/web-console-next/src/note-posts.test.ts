import { notePostText, pausedText, scopeKey, seriesKeyOf } from "@web-console-next/lib/meetings/note-posts";

describe("meeting notes for Slack (KX-6)", () => {
  it("are for one of a series only", () => {
    expect(seriesKeyOf({ provider: "google", seriesId: "weekly" })).toBe("google:weekly");
    for (const event of [null, undefined, { provider: "google" }, { provider: "google", seriesId: null }]) expect(seriesKeyOf(event)).toBeNull();
    expect([scopeKey({ teamspace: "prj_1" }), scopeKey({ series: "google:a" })]).toEqual(["prj_1", "google:a"]);
  });
  it("say why they are paused", () => {
    expect(pausedText("channel", "#team")).toBe("Paused: #team has a new webhook, so other people may read it now.");
    expect(pausedText("teamspace", "#team")).toBe("Paused: this teamspace is less open than when #team was chosen.");
  });
  it("say what became of each post, with the reason", () => {
    expect(notePostText({ status: "sent", error: null })).toBe("Posted");
    expect(notePostText({ status: "queued", error: null })).toBe("Being posted");
    expect(notePostText({ status: "running", error: "Slack answered 500" })).toBe("Trying again: Slack answered 500");
    expect(notePostText({ status: "failed", error: "Slack did not answer. The message may have arrived" })).toBe("Failed: Slack did not answer. The message may have arrived");
    expect(notePostText({ status: "skipped", error: "The page is restricted" })).toBe("Skipped: The page is restricted");
  });
});
