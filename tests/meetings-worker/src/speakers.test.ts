// KV-2: Me and Them. The rules (contracts/meetings-activity), then the three
// ways a segment reaches the transcript: a chunk's audio, the live session
// (live.test.ts) and a transcript made on the device.

import type { PublicMeeting, TranscriptSegment } from "@saas/contracts/meetings";
import {
  AUDIO_ACTIVITY_MAX_LENGTH,
  encodeActivity,
  frameSource,
  labelSegments,
  parseActivity,
  speakerOf,
  type AudioActivity,
} from "@saas/contracts/meetings-activity";
import { buildUserMessage } from "@meetings-worker/llm/prompt";
import { parseWhisperOutput } from "@meetings-worker/stt/workers-ai";
import type { Transcriber } from "@meetings-worker/stt/transcriber";
import { createWorld, type World } from "./harness.js";

const mic = (fromMs: number, toMs: number): AudioActivity => ({ fromMs, toMs, source: "mic" });
const call = (fromMs: number, toMs: number): AudioActivity => ({ fromMs, toMs, source: "call" });

describe("one frame's source", () => {
  it("is whoever is loud, and nobody in the quiet", () => {
    expect(frameSource(0.1, 0, 0)).toBe("mic");
    expect(frameSource(0, 0.1, 0.1)).toBe("call");
    expect(frameSource(0.005, 0.005, 0.005)).toBeNull();
  });

  it("is the call when the microphone hears it from the speakers, and in its echo", () => {
    expect(frameSource(0.1, 0.1, 0.1)).toBe("call");
    expect(frameSource(0.2, 0.1, 0.1)).toBe("call");
    expect(frameSource(0.08, 0, 0.1)).toBeNull();
  });

  it("is the microphone when it is clearly louder than the call", () => {
    expect(frameSource(0.5, 0.1, 0.1)).toBe("mic");
  });

  it("is never the microphone for a quiet call from loud speakers", () => {
    expect(frameSource(0.012, 0.008, 0.008)).toBeNull();
    expect(frameSource(0.06, 0.02, 0.02)).toBe("call");
  });
});

describe("the activity a chunk carries", () => {
  it("round-trips, clipped to the chunk", () => {
    const activity = [mic(0, 1200), call(1300, 2500)];
    expect(encodeActivity(activity)).toBe("m0-1200,c1300-2500");
    expect(parseActivity("m0-1200,c1300-2500", 2000)).toEqual([mic(0, 1200), call(1300, 2000)]);
    expect(parseActivity("m3000-4000", 2000)).toEqual([]);
    expect(parseActivity("", 2000)).toEqual([]);
  });

  it.each(["x0-1", "m5-1", "m0", "m-1-5", "m0-1,", "m0-1;drop", "m0-9999999"])("refuses %s", (raw) => {
    expect(parseActivity(raw, 30_000)).toBeNull();
  });

  it("is never longer than what may be stored beside the audio", () => {
    const busy = Array.from({ length: 600 }, (_, i) => (i % 2 ? mic : call)(i * 100, i * 100 + 100));
    expect(encodeActivity([mic(0, 100), mic(300, 400), mic(700, 800)])).toBe("m0-400,m700-800");
    const encoded = encodeActivity(busy);
    expect(encoded.length).toBeLessThanOrEqual(AUDIO_ACTIVITY_MAX_LENGTH);
    expect(parseActivity(encoded, 60_000)!.length).toBeGreaterThan(100);
  });
});

describe("who said a segment", () => {
  it("is the source active for most of it; null when both were, or neither", () => {
    expect(speakerOf([mic(0, 900), call(900, 1000)], 0, 1000)).toBe("me");
    expect(speakerOf([call(0, 700), mic(700, 1000)], 0, 1000)).toBe("them");
    expect(speakerOf([mic(0, 500), call(500, 1000)], 0, 1000)).toBeNull();
    expect(speakerOf([mic(0, 500)], 600, 1000)).toBeNull();
    expect(speakerOf([], 0, 1000)).toBeNull();
  });

  it("is not whoever pressed a key in someone else's quiet sentence; a short yes still counts", () => {
    expect(speakerOf([mic(3000, 3100)], 0, 8000)).toBeNull();
    expect(speakerOf([mic(3000, 3400)], 0, 6000)).toBe("me");
    expect(speakerOf([mic(0, 150)], 0, 200)).toBe("me");
  });

  it("cuts text written without spaces without adding any, and leaves alone text its words do not cover", () => {
    const segment = (text: string) => ({
      startMs: 0,
      endMs: 4000,
      text,
      words: words(["你", 0, 500], ["好吗", 500, 1500], ["我", 2000, 2500], ["很好", 2500, 4000]),
    });
    const activity = [mic(0, 1600), call(1900, 4000)];
    expect(labelSegments([segment("你好吗我很好")], activity).map((s) => s.text)).toEqual(["你好吗", "我很好"]);
    expect(labelSegments([segment("你好吗？我很好。")], activity).map((s) => s.text)).toEqual(["你好吗？我很好。"]);
  });

  const words = (...parts: Array<[string, number, number]>) => parts.map(([text, startMs, endMs]) => ({ text, startMs, endMs }));

  it("cuts a segment where the other person starts, and keeps every word", () => {
    const segment = {
      startMs: 0,
      endMs: 4000,
      text: "Shall we start? Yes, I am ready.",
      words: words([" Shall", 0, 400], [" we", 400, 700], [" start?", 700, 1500], [" Yes,", 1700, 2200], [" I", 2200, 2400], [" am", 2400, 2700], [" ready.", 2700, 4000]),
    };
    expect(labelSegments([segment], [mic(0, 1600), call(1700, 4000)])).toEqual([
      { startMs: 0, endMs: 1500, text: "Shall we start?", speaker: "me" },
      { startMs: 1700, endMs: 4000, text: "Yes, I am ready.", speaker: "them" },
    ]);
  });

  it("does not cut for a word on the boundary, nor for words nobody was heard under", () => {
    const segment = {
      startMs: 0,
      endMs: 3000,
      text: "One two three four",
      words: words(["One", 0, 300], ["two", 300, 450], ["three", 900, 1100], ["four", 1100, 3000]),
    };
    expect(labelSegments([segment], [call(0, 200), mic(500, 3000)])).toEqual([
      { startMs: 0, endMs: 3000, text: "One two three four", speaker: "me" },
    ]);
  });

  it("without word times the segment stays whole", () => {
    expect(labelSegments([{ startMs: 0, endMs: 2000, text: "Both" }], [mic(0, 1000), call(1000, 2000)])).toEqual([
      { startMs: 0, endMs: 2000, text: "Both", speaker: null },
    ]);
  });

  it("reads Whisper's word times, all or none", () => {
    const answer = (list: unknown[]) => ({ segments: [{ start: 0, end: 1, text: " Good morning", words: list }] });
    expect(parseWhisperOutput(answer([{ word: " Good", start: 0, end: 0.5 }, { word: " morning", start: 0.5, end: 1 }])).segments[0]!.words).toEqual([
      { text: " Good", startMs: 0, endMs: 500 },
      { text: " morning", startMs: 500, endMs: 1000 },
    ]);
    expect(parseWhisperOutput(answer([{ word: " Good", start: 0 }, { word: " morning" }])).segments[0]).not.toHaveProperty("words");
  });
});

describe("the transcript", () => {
  let world: World;
  beforeEach(() => {
    world = createWorld();
  });
  afterEach(() => world.close());

  async function create(): Promise<PublicMeeting> {
    return (await world.call("POST", "/meetings", { body: { title: "Call" } })).body.data.meeting as PublicMeeting;
  }
  const put = (meeting: PublicMeeting, seq: number, query: string, audio = "hello|yes|fine") =>
    world.call("PUT", `/meetings/${meeting.id}/audio/${seq}${query}`, {
      bytes: audio,
      headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
    });
  async function speakers(meeting: PublicMeeting): Promise<Array<[string, string | null]>> {
    const res = await world.call("GET", `/meetings/${meeting.id}/transcript`);
    return (res.body.data.segments as TranscriptSegment[]).map((s) => [s.text, s.speaker]);
  }

  it("says me, them or nobody for a recording of two sources", async () => {
    const meeting = await create();
    // The fake transcriber's segments are a second each.
    expect((await put(meeting, 0, "?activity=m0-1000,c1000-2000,m2000-2500,c2500-3000")).status).toBe(201);
    await world.settle();
    expect(await speakers(meeting)).toEqual([["hello", "me"], ["yes", "them"], ["fine", null]]);
  });

  it("says nothing for a recording of one, and nobody when both were quiet", async () => {
    const meeting = await create();
    await put(meeting, 0, "");
    await put(meeting, 1, "?activity=", "quiet");
    await world.settle();
    expect(await speakers(meeting)).toEqual([["hello", null], ["yes", null], ["fine", null], ["quiet", null]]);
  });

  it("keeps the activity with the audio until the sweeper or Stop transcribes it", async () => {
    const meeting = await create();
    const saved = world.env.TRANSCRIBER as Transcriber;
    delete world.env.TRANSCRIBER;
    world.env.MEETINGS_STT_PROVIDER = "none";
    await put(meeting, 0, "?activity=c0-3000");
    expect(world.audio.objects.values().next().value).toMatchObject({ activity: "c0-3000" });
    world.env.TRANSCRIBER = saved;
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await speakers(meeting)).toEqual([["hello", "them"], ["yes", "them"], ["fine", "them"]]);
    expect(world.audio.objects.size).toBe(0);
  });

  it("loses the labels, never the audio, to an activity it cannot read", async () => {
    const meeting = await create();
    expect((await put(meeting, 0, "?activity=loud", "kept")).status).toBe(201);
    expect((await put(meeting, 1, `?activity=${"m0-1,".repeat(1000)}m0-1`, "too")).status).toBe(201);
    await world.settle();
    expect(await speakers(meeting)).toEqual([["kept", null], ["too", null]]);
  });

  it("labels a transcript made on the device, whose audio never came", async () => {
    const meeting = await create();
    const body = {
      durationMs: 30_000,
      segments: [{ startMs: 0, endMs: 1000, text: "Hi" }, { startMs: 1000, endMs: 2000, text: "Hello" }],
    };
    const send = (seq: number, activity?: unknown) =>
      world.call("PUT", `/meetings/${meeting.id}/transcript/device/${seq}`, { body: { ...body, ...(activity === undefined ? {} : { activity }) } });
    expect((await send(0, [mic(0, 1000), call(1000, 2000)])).status).toBe(201);
    expect((await send(1)).status).toBe(201);
    expect(await speakers(meeting)).toEqual([["Hi", "me"], ["Hello", "them"], ["Hi", null], ["Hello", null]]);
    for (const wrong of ["m0-1", [{ fromMs: 0, toMs: 5 }], [{ fromMs: 0, toMs: 5, source: "tab" }], [mic(5, 1)], [null], null]) {
      const seq = (await speakers(meeting)).length / 2;
      expect((await send(seq, wrong)).status).toBe(201);
      expect((await speakers(meeting)).slice(-2)).toEqual([["Hi", null], ["Hello", null]]);
    }
  });
});

describe("Enhance's prompt", () => {
  it("writes Me and Them, and says they are not names", () => {
    const message = buildUserMessage({
      title: "Call",
      date: "2026-12-22",
      attendees: [],
      notesMarkdown: "",
      transcript: [
        { startMs: 0, speaker: "me", text: "I will send it." },
        { startMs: 1000, speaker: "them", text: "Thanks." },
        { startMs: 2000, speaker: null, text: "Right." },
      ],
    });
    expect(message).toContain("[00:00] Me: I will send it.\n[00:01] Them: Thanks.\n[00:02] speaker: Right.");
  });
});
