import { keepParticipantToken, keptParticipantToken } from "@web-console-next/lib/meetings/participant-link";
import { participantUrl, publicRecordingPath, recordingView, sinceLine } from "@web-console-next/lib/public-recording";

// KW-2: the page of a recording, for the people in the meeting.

const TOKEN = "4fZk9Qx2LmP7aB3cD5eF6g";
const since = "2026-12-23T10:00:00.000Z";

describe("the address", () => {
  it("is the app's own, and only a whole token is asked about", () => {
    expect(participantUrl("https://app.example/", TOKEN)).toBe(`https://app.example/r/${TOKEN}`);
    expect(publicRecordingPath(TOKEN)).toBe(`/v1/public/recordings/${TOKEN}`);
    expect(publicRecordingPath(TOKEN, true)).toBe(`/v1/public/recordings/${TOKEN}/stop`);
    for (const bad of ["", "short", `${TOKEN}x`, "../../organizations/org", `${TOKEN.slice(1)}/`]) expect(publicRecordingPath(bad)).toBeNull();
  });
});

describe("what it shows", () => {
  const recording = { state: "recording" as const, recorder: "Ada", since };

  it("asks before it stops, and says when it could not", () => {
    expect(recordingView(recording, {})).toEqual({ kind: "recording", recorder: "Ada", since, failed: false });
    expect(recordingView(recording, { stop: "1" })).toMatchObject({ kind: "ask", failed: false });
    expect(recordingView(recording, { failed: "1" })).toMatchObject({ kind: "ask", failed: true });
    expect(recordingView(recording, { stop: ["1", "1"] })).toMatchObject({ kind: "recording" });
  });

  it("believes the server alone that it is stopped or over", () => {
    expect(recordingView({ state: "stopped" }, {})).toEqual({ kind: "stopped" });
    expect(recordingView(null, { stop: "1" })).toEqual({ kind: "over" });
    expect(recordingView(recording, { stopped: "1" } as never)).toMatchObject({ kind: "recording" });
  });

  it("names the recorder in one line, or says Someone", () => {
    expect(recordingView({ ...recording, recorder: null }, {})).toMatchObject({ recorder: "Someone" });
    expect(recordingView({ ...recording, recorder: "  " }, {})).toMatchObject({ recorder: "Someone" });
    expect(recordingView({ ...recording, recorder: `Ada\n\nLovelace ${"x".repeat(200)}` }, {})).toMatchObject({ recorder: expect.stringMatching(/^Ada Lovelace x{67}$/) as string });
  });

  it("says since when, without knowing the reader's clock", () => {
    const at = Date.parse(since);
    expect(sinceLine(since, at + 20_000)).toBe("Started just now, at 10:00 UTC.");
    expect(sinceLine(since, at + 60_000)).toBe("Started 1 minute ago, at 10:00 UTC.");
    expect(sinceLine(since, at + 59 * 60_000)).toBe("Started 59 minutes ago, at 10:00 UTC.");
    expect(sinceLine(since, at + 150 * 60_000)).toBe("Started 2 hours ago, at 10:00 UTC.");
    expect(sinceLine(since, at - 5_000)).toBe("Started just now, at 10:00 UTC.");
    expect(sinceLine("soon", at)).toBe("");
  });
});

describe("the token", () => {
  it("is kept for the tab, by meeting, and only when it is one", () => {
    const data = new Map<string, string>();
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
    expect(keptParticipantToken("mtg_1", store)).toBeNull();
    keepParticipantToken("mtg_1", TOKEN, store);
    expect(keptParticipantToken("mtg_1", store)).toBe(TOKEN);
    expect(keptParticipantToken("mtg_2", store)).toBeNull();
    keepParticipantToken("mtg_2", "<script>", store);
    expect(keptParticipantToken("mtg_2", store)).toBeNull();
  });
});
