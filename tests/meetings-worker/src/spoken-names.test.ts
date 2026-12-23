// KV-9: the call's lines given to who Google Meet showed speaking.

import type { PublicMeeting, TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import { encodeSpokenNames, fitsCall, MEETING_NAMES_HEADER, MEETING_NAMES_MAX_INTERVALS, MEETING_NAMES_MAX_LENGTH, namesOfLines, parseSpokenNames, type SpokenName } from "@saas/contracts/meetings-names";
import { createSqlExecutor } from "@saas/db/d1";
import { createLiveTranscriptRepository, createMeetingsRepository } from "@saas/db/meetings";
import { sweep } from "@meetings-worker/sweeper";
import { createWorld, ORG_A, OWNER, uuidOf, type World } from "./harness.js";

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
    expect(parseSpokenNames(header, 30_000)).toHaveLength(MEETING_NAMES_MAX_INTERVALS);
  });

  it("cleans names and holds times near their chunk", () => {
    const raw = encodeURIComponent(JSON.stringify([["  Pri\u202Eya\n Shah ", -999_999, 5], ["", 0, 1], ["x".repeat(200), 0, 9]]));
    expect(parseSpokenNames(raw, 1_000)).toEqual([said("Priya Shah", -60_000, 5), said("x".repeat(80), 0, 9)]);
  });

  it("does not let someone call themselves what Keeper calls people", () => {
    const names = ["Me", "THEM", "you", "Speaker 2", "speaker", "The recorder", "Mel"].map((name) => said(name, 0, 9));
    expect(parseSpokenNames(encodeSpokenNames(names), 1_000)).toEqual([said("Mel", 0, 9)]);
  });

  it("is nothing when it cannot be read", () => {
    expect(parseSpokenNames(encodeURIComponent(JSON.stringify([["a", ...Array.from({ length: 122 }, (_, i) => i)]])), 1_000)).toBeNull();
    const bad = ["", "%", "x", "%7B%7D", "a".repeat(MEETING_NAMES_MAX_LENGTH + 1), ...[[["a", 1]], [[5, 1, 2]], [["a", 1, "2"]], [["a", 1, null]], Array.from({ length: 41 }, () => ["a", 1, 2])].map((v) => encodeURIComponent(JSON.stringify(v)))];
    for (const raw of bad) expect(parseSpokenNames(raw, 1_000)).toBeNull();
  });
});

it("a line is whose who was shown for most of it, and nobody's when that is not clear", () => {
  const spoken = [said("Ana", 9_000, 9_100), said("Tom", 3_000, 6_000), said("Priya", 0, 3_000)];
  const lines = [[20_000, 21_000], [0, 2_900], [200, 3_400], [1_500, 4_500], [8_000, 12_000]].map(([startMs, endMs]) => ({ startMs: startMs!, endMs: endMs! }));
  expect(namesOfLines(spoken, lines)).toEqual([null, "Priya", "Priya", null, null]);
  expect(namesOfLines([], [{ startMs: 0, endMs: 0 }])).toEqual([null]);
});

it("naming the longest meeting there can be takes no time to speak of", () => {
  const spoken = Array.from({ length: 2_000 * MEETING_NAMES_MAX_INTERVALS }, (_, i) => said(`P${i % 7}`, i * 500, i * 500 + 450));
  const lines = Array.from({ length: 5_000 }, (_, i) => ({ startMs: i * 12_000, endMs: i * 12_000 + 400 }));
  const started = Date.now();
  expect(namesOfLines(spoken, lines).filter(Boolean)).toHaveLength(5_000);
  expect(Date.now() - started).toBeLessThan(2_000);
});

it("names of a call that is not the one heard do not fit", () => {
  const call = [{ fromMs: 0, toMs: 5_000, source: "call" }, { fromMs: 5_000, toMs: 10_000, source: "mic" }];
  expect(fitsCall([said("Priya", 0, 5_500)], call, 10_000)).toBe(true);
  expect(fitsCall([said("Priya", 5_000, 10_000)], call, 10_000)).toBe(false);
  expect(fitsCall([said("Priya", 5_000, 7_000)], call, 10_000)).toBe(true); // too little to say
  expect(fitsCall([said("Priya", 0, 9_000)], [], 10_000)).toBe(false);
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
    await createMeetingsRepository(createSqlExecutor(world.database.binding)).stopMeeting(ORG_A, uuidOf(meeting.id), new Date(), { actorType: "user", actorId: OWNER.subjectId, requestId: "req_test" });
    await sweep(world.env);
    expect(await read(meeting)).toEqual(["Priya: a"]);

    await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    await sweep(world.env, () => new Date(Date.now() + 47 * 3_600_000));
    expect(held()).toBe(1);
    await sweep(world.env, () => new Date(Date.now() + 49 * 3_600_000));
    expect(held()).toBe(0);
  });

  it("past a chunk that never came, what was heard live stays Them; the rest is named", async () => {
    const meeting = (await world.call("POST", "/meetings", { body: {} })).body.data.meeting as PublicMeeting;
    const id = uuidOf(meeting.id);
    const live = createLiveTranscriptRepository(createSqlExecutor(world.database.binding));
    const people = ["Ana", "Ben", "Cy", "Dee"];
    // Ten seconds each, all heard live; Ben's chunk is lost.
    await live.storeLiveSegments(ORG_A, id, people.map((who, i) => ({ seq: i * 1000 + 500, startMs: i * 10_000, endMs: (i + 1) * 10_000, speaker: "them", text: `said by ${who}` })), new Date());
    for (const seq of [0, 2, 3]) {
      const put = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}?activity=c0-10000`, {
        bytes: "x",
        headers: { "content-type": "audio/webm", "x-audio-duration-ms": "10000", [MEETING_NAMES_HEADER]: encodeSpokenNames([said(people[seq]!, 0, 10_000)]) },
      });
      expect(put.status).toBe(201);
    }
    await world.settle();
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["Ana: said by Ana", "them: said by Ben", "them: said by Cy", "them: said by Dee"]);
  });

  it("a name a member gave Them stays on every line", async () => {
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    await world.call("PUT", `/meetings/${meeting.id}/speakers/them`, { body: { name: "Customer" } });
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["Customer: a"]);
  });

  it("names held when the flag is turned off are dropped, not used", async () => {
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    world.env.MEETINGS_NAMES = "off";
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["them: a"]);
    expect(held()).toBe(0);
  });

  it("names are gone before they are used, so what they break is broken once", async () => {
    const meeting = await record([{ text: "a", activity: "c0-1000", names: [said("Priya", 0, 1_000)] }], false);
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    expect((await repo.takeSpokenNames(ORG_A, uuidOf(meeting.id))).ok).toBe(true);
    expect(held()).toBe(0);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["them: a"]);
  });

  it("KW-5: a caller whose name is their number is not named by it, nor is it held, where numbers are hidden", async () => {
    await world.call("PATCH", "/meeting-prefs", { body: { hideNumbers: true } });
    const names = [said("+1 415 555 0123", 0, 1_000)];
    const meeting = await record([{ text: "a", activity: "c0-1000", names }], false);
    expect(JSON.stringify(world.database.db.prepare("SELECT spoken FROM kg_spoken_names").all())).not.toMatch(/555/);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    expect(await read(meeting)).toEqual(["[phone number]: a"]);
  });
});
