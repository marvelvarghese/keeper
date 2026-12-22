import {
  findInTranscript,
  markText,
  nameSuggestions,
  stepMatch,
  transcriptText,
} from "@web-console-next/lib/meetings/transcript-tools";
import { transcriptSpeaker } from "@web-console-next/lib/meetings/live-transcript";

// KV-4: search, copy and names in the transcript panel.

const at = (seq: number, text: string) => ({ seq, text });

describe("findInTranscript", () => {
  it("finds every match in order, whatever the case and the accents", () => {
    const found = findInTranscript([at(0, "Café or cafe?"), at(1, "Nothing"), at(5, "THE CAFÉ")], "cafe");
    expect(found).toEqual([{ seq: 0, start: 0, end: 4 }, { seq: 0, start: 8, end: 12 }, { seq: 5, start: 4, end: 8 }]);
    expect(findInTranscript([at(0, "cafe")], "CAFÉ")).toHaveLength(1);
  });

  it("marks the right characters after ones that change length", () => {
    const text = "İstanbul 👋🏽 cafe\u0301 now";
    const [match] = findInTranscript([at(0, text)], "café");
    expect(text.slice(match!.start, match!.end)).toBe("cafe\u0301");
    const [now] = findInTranscript([at(0, text)], "now");
    expect(text.slice(now!.start, now!.end)).toBe("now");
  });

  it("matches whole Korean syllables", () => {
    expect(findInTranscript([at(0, "각자 가자")], "가")).toEqual([{ seq: 0, start: 3, end: 4 }]);
  });

  it("finds nothing for nothing", () => {
    expect(findInTranscript([at(0, "a b")], "  ")).toEqual([]);
    expect(findInTranscript([at(0, "a b")], "z")).toEqual([]);
  });

  it("takes a two-hour transcript in its stride", () => {
    const long = Array.from({ length: 3000 }, (_, i) => at(i, i % 100 === 0 ? "the zebra crossing ".repeat(5) : "we talked about the plan and the price ".repeat(5)));
    const started = Date.now();
    expect(findInTranscript(long, "zebra")).toHaveLength(150);
    expect(Date.now() - started).toBeLessThan(1500);
  });
});

describe("markText and stepMatch", () => {
  it("cuts the text at the matches, and says which is current", () => {
    const matches = findInTranscript([at(0, "one two one")], "one");
    expect(markText("one two one", matches, matches[1])).toEqual([
      { text: "one", mark: "match" },
      { text: " two ", mark: "none" },
      { text: "one", mark: "current" },
    ]);
    expect(markText("plain", [], undefined)).toEqual([{ text: "plain", mark: "none" }]);
  });

  it("goes round", () => {
    expect([stepMatch(2, 3, 1), stepMatch(0, 3, -1), stepMatch(0, 3, 1), stepMatch(0, 0, 1)]).toEqual([0, 2, 1, 0]);
  });
});

describe("transcriptText", () => {
  it("gives the time, who, and what, a line each", () => {
    const names = [{ key: "them", name: "Priya" }];
    const text = transcriptText(
      [
        { startMs: 0, endMs: 900, source: "batch", speaker: "me", text: "Hello.\nShall we?" },
        { startMs: 65_000, endMs: 66_000, source: "batch", speaker: "them", text: "Yes." },
        { startMs: 3_725_000, endMs: 3_726_000, source: "batch", speaker: null, text: "Both." },
      ],
      (speaker) => transcriptSpeaker(speaker, true, names),
    );
    expect(text).toBe("[00:00] Me: Hello. Shall we?\n[01:05] Priya: Yes.\n[1:02:05] Both.");
  });

  it("leaves the times out of a text that had none (KV-7)", () => {
    const line = (speaker: string, text: string) => ({ startMs: 0, endMs: 0, source: "import" as const, speaker, text });
    expect(transcriptText([line("me", "Hi."), line("them", "Hello.")], (key) => key)).toBe("me: Hi.\nthem: Hello.");
  });
});

describe("names", () => {
  it("a given name is the same for everyone, the recorder included", () => {
    const names = [{ key: "me", name: "Ana" }];
    expect(transcriptSpeaker("me", true, names)).toBe("Ana");
    expect(transcriptSpeaker("me", false, names)).toBe("Ana");
    expect(transcriptSpeaker("s2", false, names)).toBe("Speaker 2");
  });

  it("are suggested from the event, less those already given", () => {
    const event = { attendees: [{ name: "Priya", email: "p@example.com" }, { name: null, email: "ryan@example.com" }, { name: "priya", email: null }, { name: " ", email: null }] };
    expect(nameSuggestions(event, [])).toEqual(["Priya", "ryan@example.com"]);
    expect(nameSuggestions(event, ["PRIYA"])).toEqual(["ryan@example.com"]);
    expect(nameSuggestions(null, [])).toEqual([]);
  });
});
