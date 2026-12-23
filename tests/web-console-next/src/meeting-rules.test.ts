import { recordingRefusal, refusedLine, ruleWhen, termsOf, termsText, verdictText, whenLine } from "@web-console-next/lib/meetings/rules";

// KW-3: what a workspace lets its people record, in words.

describe("a rule in Settings", () => {
  it("reads as a sentence", () => {
    expect(whenLine({ kind: "domain", domains: ["acme.com", "b.example", "c.example"] })).toBe("Someone at acme.com, b.example or c.example is invited");
    expect(whenLine({ kind: "title", words: ["interview"] })).toBe('The title has "interview" in it');
    expect(whenLine({ kind: "no_event" })).toBe("There is no calendar event");
    expect(whenLine({ kind: "moon" } as never)).toMatch(/doesn't know/);
  });

  it("takes terms by line or comma, once each, and gives them back as they were", () => {
    expect(termsOf(" acme.com,  b.example\n\nACME.com ")).toEqual(["acme.com", "b.example"]);
    const read = ruleWhen("title", "board  meeting\nHR");
    expect(read).toEqual({ when: { kind: "title", words: ["board meeting", "HR"] } });
    expect(termsText((read as { when: Parameters<typeof termsText>[0] }).when)).toBe("board meeting\nHR");
    expect(ruleWhen("outside", "ignored")).toEqual({ when: { kind: "outside" } });
  });

  it("says why it cannot be saved", () => {
    expect(ruleWhen("domain", " ")).toEqual({ problem: "Write a domain, such as acme.com" });
    expect(ruleWhen("domain", "acme.com\nacme")).toEqual({ problem: '"acme" isn\'t a domain, such as acme.com' });
    expect(ruleWhen("domain", "https://acme.com")).toHaveProperty("problem");
    expect(ruleWhen("title", "a".repeat(81))).toHaveProperty("problem");
    expect(ruleWhen("title", Array.from({ length: 51 }, (_, i) => `w${i}`).join("\n"))).toHaveProperty("problem");
  });
});

describe("what the member reads", () => {
  it("is the admin's words, else ours; a block offers no way on", () => {
    expect(verdictText({ ruleId: "r", action: "block", message: "Ask legal." })).toEqual({ title: "This meeting can't be recorded", text: "Ask legal.", go: null });
    expect(verdictText({ ruleId: "r", action: "confirm", message: null }).go).toBe("Confirm and record");
    expect(verdictText({ ruleId: "r", action: "warn", message: null }).go).toBe("Record");
  });

  it("tells a stop by someone in the meeting from a rule, and either from an ordinary conflict", () => {
    expect(recordingRefusal({ code: "recording_stopped", status: 409 })).toEqual({ by: "participant" });
    expect(recordingRefusal({ code: "recording_blocked", details: { rule: { ruleId: "rul_1", action: "block", message: "No." } } })).toEqual({
      by: "rule", rule: { ruleId: "rul_1", action: "block", message: "No." },
    });
    // The code decides, whatever the details are.
    expect(recordingRefusal({ code: "recording_unconfirmed", details: null })).toEqual({ by: "rule", rule: { ruleId: "", action: "confirm", message: null } });
    for (const err of [null, undefined, {}, { code: "conflict", status: 409 }, new Error("x")]) expect(recordingRefusal(err)).toBeNull();
    expect(refusedLine({ by: "rule", rule: { ruleId: "r", action: "block", message: "Ask legal." } }, "'Weekly'")).toBe(
      "Your workspace doesn't allow recording 'Weekly'. What hadn't been sent wasn't kept: Ask legal.",
    );
  });
});
