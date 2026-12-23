// KV-9: the call's lines given to who Google Meet showed speaking.

import type { PublicMeeting, TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import { encodeSpokenNames, MEETING_NAMES_HEADER, MEETING_NAMES_MAX_LENGTH, nameOfLine, parseSpokenNames, type SpokenName } from "@saas/contracts/meetings-names";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingsRepository } from "@saas/db/meetings";
import { sweep } from "@meetings-worker/sweeper";
import { createWorld, ORG_A, uuidOf, type World } from "./harness.js";

const said = (name: string, fromMs: number, toMs: number): SpokenName => ({ name, fromMs, toMs });

describe("the header", () => {
  it("comes back as it was, in any script", () => {
    const names = [said("王芳", 0, 900), said("Priya", 1000, 2000), said("王芳", -400, 0)];
    expect(parseSpokenNames(encodeSpokenNames(names), 30_000)).toEqual([names[0], names[2], names[1]]);
  });

  it("is cut to what fits, never refused for its length", () => {
    const names = Array.from({ length: 2_000 }, (_, i) => said("Priya", i * 10, i * 10 + 5));
    const header = encodeSpokenNames(names);
    expect(header.length).toBeLessThanOrEqual(MEETING_NAMES_MAX_LENGTH);
    expect(parseSpokenNames(header, 30_000)!.length).toBeGreaterThan(100);
  });

  it("cleans names and holds times near their chunk", () => {
    const raw = encodeURIComponent(JSON.stringify([["  Pri\u202Eya\n Shah ", -999_999, 5], ["", 0, 1], ["x".repeat(200), 0, 9]]));
    expect(parseSpokenNames(raw, 1_000)).toEqual([said("Priya Shah", -60_000, 5), said("x".repeat(80), 0, 9)]);
  });

  it("is nothing when it cannot be read", () => {
    const bad = ["", "%", "x", "%7B%7D", "a".repeat(MEETING_NAMES_MAX_LENGTH + 1), ...[[["a", 1]], [[5, 1, 2]], [["a", 1, "2"]], [["a", 1, null]], Array.from({ length: 41 }, () => ["a", 1, 2])].map((v) => encodeURIComponent(JSON.stringify(v)))];
    for (const raw of bad) expect(parseSpokenNames(raw, 1_000)).toBeNull();
  });
});

it("a line is whose who was shown for most of it, and nobody's when that is not clear", () => {
  const spoken = [said("Priya", 0, 3_000), said("Tom", 3_000, 6_000), said("Ana", 9_000, 9_100)];
  expect(nameOfLine(spoken, 0, 2_900)).toBe("Priya");
  expect(nameOfLine(spoken, 200, 3_400)).toBe("Priya");
  expect(nameOfLine(spoken, 1_500, 4_500)).toBeNull();
  expect(nameOfLine(spoken, 8_000, 12_000)).toBeNull();
  expect(nameOfLine(spoken, 20_000, 21_000)).toBeNull();
  expect(nameOfLine([], 0, 0)).toBeNull();
});

describe("a recorded call", () => {
  let world: World;
  beforeEach(() => {
    world = createWorld();
    world.env.MEETINGS_NAMES = "meet";
  });
  afterEach(() => world.close());

  /** The test transcriber gives a chunk's `a|b` two lines, of a second each. */
  async function record(chunks: Array<{ text: string; activity: string | null; names?: SpokenName[] | string }>, stop = true): Promise<PublicMeeting> {
    const meeting = (await world.call("POST", "/meetings", { body: {} })).body.data.meeting as PublicMeeting;
    for (const [seq, { text, activity, names }] of chunks.entries()) {
      const put = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}${activity === null ? "" : `?activity=${activity}`}`, {
        bytes: text,
        headers: { "content-type": "audio/webm", "x-audio-duration-ms": "10000", ...(names ? { [MEETING_NAMES_HEADER]: typeof names === "string" ? names : encodeSpokenNames(names) } : {}) },
      });
      expect(put.status).toBe(201);
    }
    await world.settle();
    if (stop) expect((await world.call("POST", `/meetings/${meeting.id}/stop`)).body.data.meeting.state).toBe("ready");
    return meeting;
  }
  const read = async (meeting: PublicMeeting) => {
    const { segments, speakers } = (await world.call("GET", `/meetings/${meeting.id}/transcript`)).body.data as { segments: TranscriptSegment[]; speakers: TranscriptSpeaker[] };
    const label = (key: string | null) => speakers.find((s) => s.key === key)?.name ?? key;
    return segments.map((s) => `${label(s.speaker)}: ${s.text}`);
  };
  const held = () => world.database.count("kg_spoken_names", "1 = 1");

  it("names the others by time, across chunks, and never the member", async () => {
    const meeting = await record([
      { text: "hello|hi there", activity: "m0-1000,c1000-2000", names: [said("Priya", 900, 2_000)] },
      { text: "yes|well", activity: "c0-2000", names: [said("Tom", 0, 1_000), said("Priya", 1_000, 2_000)] },
    ]);
    expect(await read(meeting)).toEqual(["me: hello", "Priya: hi there", "Tom: yes", "Priya: well"]);
    expect(held()).toBe(0);
  });

  it("a name that came late, with the next chunk, still finds its line", async () => {
    const meeting = await record([
      { text: "a|b", activity: "c0-2000", names: [said("Priya", 0, 1_000)] },
      { text: "c", activity: "c0-1000", names: [said("Tom", -9_000, -8_000), said("Tom", 0, 1_000)] },
    ]);
    expect(await read(meeting)).toEqual(["Priya: a", "Tom: b", "Tom: c"]);
  });

  it("falls back to Them: no names, names that cannot be read, or the flag off", async () => {
    for (const names of [undefined, "%7Bbroken"]) expect(await read(await record([{ text: "a|b", activity: "c0-2000", ...(names ? { names } : {}) }]))).toEqual(["them: a", "them: b"]);
    world.env.MEETINGS_NAMES = "off";
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }]);
    expect(await read(meeting)).toEqual(["them: a"]);
    expect((await world.call("GET", "/meeting-prefs")).body.data.meetNames).toBe(false);
  });

  it("takes none for a recording of one source", async () => {
    await record([{ text: "a", activity: null, names: [said("Priya", 0, 1_000)] }], false);
    expect(held()).toBe(0);
  });

  it("a member may rename them, and a name a member gave a key is not taken over", async () => {
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    expect((await world.call("PUT", `/meetings/${meeting.id}/speakers/s1`, { body: { name: "Someone" } })).status).toBe(200);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["Priya: a"]);
    expect((await world.call("PUT", `/meetings/${meeting.id}/speakers/s2`, { body: { name: "Priya Shah" } })).status).toBe(200);
    expect(await read(meeting)).toEqual(["Priya Shah: a"]);
  });

  it("the sweeper names what Stop did not finish, and drops what is left over", async () => {
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    await createMeetingsRepository(createSqlExecutor(world.database.binding)).stopMeeting(ORG_A, uuidOf(meeting.id), new Date());
    await sweep(world.env);
    expect(await read(meeting)).toEqual(["Priya: a"]);

    await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    await sweep(world.env, () => new Date(Date.now() + 47 * 3_600_000));
    expect(held()).toBe(1);
    await sweep(world.env, () => new Date(Date.now() + 49 * 3_600_000));
    expect(held()).toBe(0);
  });
});
