import {
  blocksHaveText,
  canEnhance,
  canShareTabAudio,
  chunkSummary,
  enhanceOutcome,
  formatElapsed,
  formatStamp,
  isCapturing,
  nextPhase,
  phaseFromServer,
  pickRecordingType,
  pollDelayMs,
  resumeSeq,
  type MeetingPhase,
} from "@web-console-next/lib/meetings/meeting-flow";
import { matchCommands } from "@web-console-next/lib/commands";

describe("the meeting phase", () => {
  it("opens where the server says, with an unfinished recording as interrupted", () => {
    expect(phaseFromServer("idle")).toBe("idle");
    expect(phaseFromServer("recording")).toBe("interrupted");
    expect(phaseFromServer("transcribing")).toBe("transcribing");
    expect(phaseFromServer("ready")).toBe("ready");
    expect(phaseFromServer("failed")).toBe("failed");
  });

  it("runs idle → recording → stopping → transcribing → ready", () => {
    let p: MeetingPhase = "idle";
    p = nextPhase(p, { type: "start" });
    expect(p).toBe("recording");
    p = nextPhase(p, { type: "stop" });
    expect(p).toBe("stopping");
    p = nextPhase(p, { type: "stopped", state: "transcribing" });
    expect(p).toBe("transcribing");
    p = nextPhase(p, { type: "polled", state: "transcribing" });
    expect(p).toBe("transcribing");
    p = nextPhase(p, { type: "polled", state: "ready" });
    expect(p).toBe("ready");
  });

  it("goes straight to ready when Stop finds the transcript done, or to failed", () => {
    expect(nextPhase("stopping", { type: "stopped", state: "ready" })).toBe("ready");
    expect(nextPhase("stopping", { type: "stopped", state: "failed" })).toBe("failed");
    expect(nextPhase("transcribing", { type: "polled", state: "failed" })).toBe("failed");
  });

  it("goes back to idle when the microphone could not be opened", () => {
    expect(nextPhase("recording", { type: "start-failed" })).toBe("idle");
  });

  it("leaves a failed Stop as interrupted, so Stop can be pressed again", () => {
    expect(nextPhase("stopping", { type: "stop-failed" })).toBe("interrupted");
    expect(nextPhase("interrupted", { type: "stop" })).toBe("stopping");
    expect(nextPhase("interrupted", { type: "start" })).toBe("recording");
  });

  it("KW-2: a recording someone in the meeting stopped is over, whatever it was doing here", () => {
    for (const phase of ["recording", "stopping", "interrupted"] as const) {
      expect(nextPhase(phase, { type: "halted", state: "transcribing" })).toBe("transcribing");
      expect(nextPhase(phase, { type: "halted", state: "ready" })).toBe("ready");
    }
    expect(nextPhase("ready", { type: "halted", state: "transcribing" })).toBe("ready");
  });

  it("ignores events that do not fit where it is", () => {
    expect(nextPhase("ready", { type: "start" })).toBe("ready");
    expect(nextPhase("transcribing", { type: "stop" })).toBe("transcribing");
    expect(nextPhase("idle", { type: "stopped", state: "ready" })).toBe("idle");
    expect(nextPhase("ready", { type: "polled", state: "transcribing" })).toBe("ready");
  });

  it("follows the server's state, except while this tab holds the microphone", () => {
    expect(nextPhase("idle", { type: "server", state: "ready" })).toBe("ready");
    expect(nextPhase("transcribing", { type: "server", state: "ready" })).toBe("ready");
    expect(nextPhase("recording", { type: "server", state: "recording" })).toBe("recording");
    expect(nextPhase("stopping", { type: "server", state: "recording" })).toBe("stopping");
  });

  it("is capturing while recording and while the last chunk is saved", () => {
    expect((["recording", "stopping"] as MeetingPhase[]).every(isCapturing)).toBe(true);
    expect((["idle", "interrupted", "transcribing", "ready", "failed"] as MeetingPhase[]).some(isCapturing)).toBe(
      false,
    );
  });
});

describe("pollDelayMs", () => {
  it("asks every 3 s for two minutes after Stop, then every 15 s", () => {
    expect(pollDelayMs(0)).toBe(3000);
    expect(pollDelayMs(119_999)).toBe(3000);
    expect(pollDelayMs(120_000)).toBe(15_000);
    expect(pollDelayMs(3_600_000)).toBe(15_000);
  });
});

describe("Enhance", () => {
  it("may run on a ready meeting, or with notes on one with no transcript", () => {
    expect(canEnhance("ready", false)).toBe(true);
    expect(canEnhance("idle", true)).toBe(true);
    expect(canEnhance("idle", false)).toBe(false);
    expect(canEnhance("failed", true)).toBe(true);
    expect(canEnhance("recording", true)).toBe(false);
    expect(canEnhance("transcribing", true)).toBe(false);
  });

  it("asks before replacing edited notes", () => {
    expect(enhanceOutcome({ code: "enhanced_notes_edited", status: 409 })).toEqual({ kind: "confirm" });
  });

  it("says plainly when Enhance is not set up, and offers no retry", () => {
    expect(enhanceOutcome({ code: "llm_not_configured", status: 503 })).toEqual({
      kind: "message",
      text: "Enhance isn't set up for this workspace yet.",
      retry: false,
    });
  });

  it("offers a retry after a 502", () => {
    expect(enhanceOutcome({ code: "enhance_failed", status: 502 })).toMatchObject({ kind: "message", retry: true });
    expect(enhanceOutcome({ code: "bad_gateway", status: 502 })).toMatchObject({ retry: true });
    expect(enhanceOutcome(new TypeError("Failed to fetch"))).toMatchObject({ retry: true });
  });

  it("explains a run already going and a meeting with nothing to work from", () => {
    expect(enhanceOutcome({ code: "enhance_in_progress", status: 409 })).toMatchObject({ retry: false });
    expect(enhanceOutcome({ code: "nothing_to_enhance", status: 422 })).toMatchObject({ retry: false });
  });
});

describe("times", () => {
  it("writes the elapsed time as m:ss, then h:mm:ss", () => {
    expect(formatElapsed(0)).toBe("0:00");
    expect(formatElapsed(7_900)).toBe("0:07");
    expect(formatElapsed(723_000)).toBe("12:03");
    expect(formatElapsed(3_723_000)).toBe("1:02:03");
    expect(formatElapsed(-5)).toBe("0:00");
  });

  it("writes a segment's offset as [mm:ss], then [h:mm:ss]", () => {
    expect(formatStamp(0)).toBe("[00:00]");
    expect(formatStamp(192_400)).toBe("[03:12]");
    expect(formatStamp(3_723_000)).toBe("[1:02:03]");
  });
});

describe("resumeSeq", () => {
  it("starts at 0 for a meeting not yet started", () => {
    expect(resumeSeq(null, Date.now())).toBe(0);
    expect(resumeSeq("not a date", Date.now())).toBe(0);
  });

  it("goes past every seq the time since the first chunk could have used", () => {
    const started = "2026-12-15T10:00:00.000Z";
    const t0 = Date.parse(started);
    expect(resumeSeq(started, t0)).toBe(1);
    expect(resumeSeq(started, t0 + 45_000)).toBe(3);
    expect(resumeSeq(started, t0 + 90_000)).toBe(4);
  });

  it("never passes the largest seq", () => {
    expect(resumeSeq("2000-01-01T00:00:00.000Z", Date.parse("2026-01-01T00:00:00.000Z"))).toBe(99_999);
  });
});

describe("chunkSummary", () => {
  it("counts uploaded, failed and everything still on its way", () => {
    expect(
      chunkSummary([
        { status: "uploaded" },
        { status: "uploading" },
        { status: "queued" },
        { status: "retrying" },
        { status: "failed" },
      ]),
    ).toEqual({ uploaded: 1, saved: 0, failed: 1, pending: 3 });
  });
});

describe("what the browser can record", () => {
  it("prefers Opus in WebM, then Opus in Ogg, else nothing", () => {
    expect(pickRecordingType(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickRecordingType((t) => t.startsWith("audio/ogg"))).toBe("audio/ogg;codecs=opus");
    expect(pickRecordingType(() => false)).toBeNull();
    expect(pickRecordingType(undefined)).toBeNull();
    expect(
      pickRecordingType(() => {
        throw new Error("no");
      }),
    ).toBeNull();
  });

  it("offers tab audio in desktop Chrome and Edge only", () => {
    const chrome =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const edge = `${chrome} Edg/131.0.0.0`;
    const safari =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    const firefox = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";
    const android =
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
    expect(canShareTabAudio({ hasGetDisplayMedia: true, userAgent: chrome })).toBe(true);
    expect(canShareTabAudio({ hasGetDisplayMedia: true, userAgent: edge })).toBe(true);
    expect(canShareTabAudio({ hasGetDisplayMedia: true, userAgent: safari })).toBe(false);
    expect(canShareTabAudio({ hasGetDisplayMedia: true, userAgent: firefox })).toBe(false);
    expect(canShareTabAudio({ hasGetDisplayMedia: true, userAgent: android })).toBe(false);
    expect(canShareTabAudio({ hasGetDisplayMedia: false, userAgent: chrome })).toBe(false);
  });
});

describe("blocksHaveText", () => {
  const para = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text, styles: {} }] : [] });

  it("is false for a new page's empty paragraph", () => {
    expect(blocksHaveText([para("")])).toBe(false);
    expect(blocksHaveText([para("   ")])).toBe(false);
    expect(blocksHaveText([])).toBe(false);
  });

  it("finds text in any block, nested ones and links included", () => {
    expect(blocksHaveText([para(""), para("Agenda")])).toBe(true);
    expect(blocksHaveText([{ type: "bulletListItem", content: [], children: [para("nested")] }])).toBe(true);
    expect(
      blocksHaveText([{ type: "paragraph", content: [{ type: "link", href: "https://x.test", content: [{ type: "text", text: "x" }] }] }]),
    ).toBe(true);
  });

  it("reads a table's cells", () => {
    const table = { type: "table", content: { type: "tableContent", rows: [{ cells: [[{ type: "text", text: "A1" }]] }] } };
    expect(blocksHaveText([table])).toBe(true);
    const empty = { type: "table", content: { type: "tableContent", rows: [{ cells: [[]] }] } };
    expect(blocksHaveText([empty])).toBe(false);
  });
});

describe("quick find's commands", () => {
  it("shows New note (KP-10) and New meeting on an empty field, and both for \"new\"", () => {
    expect(matchCommands("").map((c) => c.id)).toEqual(["new-note", "new-meeting"]);
    expect(matchCommands("new").map((c) => c.id)).toEqual(["new-note", "new-meeting"]);
  });

  it("shows each for what it is called", () => {
    for (const q of ["meet", "New meeting", "record", " MEETING "]) {
      expect(matchCommands(q).map((c) => c.id)).toEqual(["new-meeting"]);
    }
    for (const q of ["note", "New note", "write", " CAPTURE "]) {
      expect(matchCommands(q).map((c) => c.id)).toEqual(["new-note"]);
    }
  });

  it("stays out of the way of a page search", () => {
    expect(matchCommands("roadmap")).toEqual([]);
    expect(matchCommands("eting x")).toEqual([]);
  });
});
