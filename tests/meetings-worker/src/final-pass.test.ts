// KV-8: a one-source recording is kept until its speakers are told apart.

import type { PublicMeeting, TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createLiveTranscriptRepository, createMeetingsRepository } from "@saas/db/meetings";
import { joinWebm, readPackets } from "@meetings-worker/audio/webm";
import { FINAL_PASS_KEEP_MS, runFinalPass } from "@meetings-worker/final-pass";
import { sweep } from "@meetings-worker/sweeper";
import { createWorld, ORG_A, uuidOf, type World } from "./harness.js";

const HEADER = new Uint8Array([...new TextEncoder().encode("OpusHead"), 1, 1, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0]);
const bytesOf = (...parts: Array<number[] | Uint8Array>) => new Uint8Array(parts.flatMap((part) => [...part]));
const UNKNOWN = [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** A chunk as MediaRecorder streams it: the segment and its clusters have no size. */
function recorded(packets: ReadonlyArray<{ atMs: number; data: number[] }>, { codec = "A_OPUS", flags = 0x80 } = {}): Uint8Array {
  const name = new TextEncoder().encode(codec);
  const entry = bytesOf([0xd7, 0x81, 1], [0x86, 0x80 | name.length], name, [0x63, 0xa2, 0x80 | HEADER.length], HEADER);
  return bytesOf(
    [0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 1],
    [0x18, 0x53, 0x80, 0x67],
    UNKNOWN,
    [0x16, 0x54, 0xae, 0x6b, 0x40, entry.length + 2, 0xae, 0x80 | entry.length],
    entry,
    ...packets.flatMap(({ atMs, data }, i) => [
      ...(i % 2 === 0 ? [[0x1f, 0x43, 0xb6, 0x75], UNKNOWN, [0xe7, 0x84, atMs >>> 24, (atMs >> 16) & 255, (atMs >> 8) & 255, atMs & 255]] : []),
      // The second block of a cluster is timed from the cluster's first.
      [0xa3, 0x80 | (data.length + 4), 0x81, ...(i % 2 === 0 ? [0, 0] : [((atMs - packets[i - 1]!.atMs) >> 8) & 255, (atMs - packets[i - 1]!.atMs) & 255]), flags, ...data],
    ]),
  );
}

describe("joinWebm", () => {
  const join = async (chunks: Array<{ durationMs: number; file: Uint8Array }>) =>
    readPackets(new Uint8Array(await (await joinWebm(chunks, (chunk) => Promise.resolve(chunk.file))).arrayBuffer()), 3_600_000);

  it("puts every packet of every chunk at its place in the recording", async () => {
    const { packets, header } = await join([
      { durationMs: 30_000, file: recorded([{ atMs: 0, data: [1] }, { atMs: 20, data: [2, 2] }, { atMs: 29_980, data: [3] }]) },
      { durationMs: 10_000, file: recorded([{ atMs: 0, data: [4] }, { atMs: 9_000, data: [5] }]) },
      { durationMs: 1_000, file: recorded([{ atMs: 0, data: [6] }]) },
    ]);
    expect([...header]).toEqual([...HEADER]);
    expect(packets.map((p) => [p.atMs, ...p.data])).toEqual([[0, 1], [20, 2, 2], [29_980, 3], [30_000, 4], [39_000, 5], [40_000, 6]]);
  });

  it("time never runs back when a chunk holds more than it says", async () => {
    const { packets } = await join([
      { durationMs: 1_000, file: recorded([{ atMs: 0, data: [1] }, { atMs: 1_040, data: [2] }]) },
      { durationMs: 1_000, file: recorded([{ atMs: 0, data: [3] }]) },
    ]);
    expect(packets.map((p) => p.atMs)).toEqual([0, 1_040, 1_040]);
  });

  it("leaves out a last block that was cut, and refuses what it cannot read", () => {
    const whole = recorded([{ atMs: 0, data: [1] }, { atMs: 20, data: [2, 2, 2] }]);
    expect(readPackets(whole.subarray(0, whole.length - 1), 1_000).packets).toHaveLength(1);
    for (const bad of [new Uint8Array(0), new Uint8Array([0, 0, 0]), new TextEncoder().encode("not a webm file"), recorded([], { codec: "A_VORBIS" }), recorded([{ atMs: 0, data: [1] }], { flags: 0x82 })]) {
      expect(() => readPackets(bad, 1_000)).toThrow();
    }
  });

  it("ends on a time no recording has, and leaves out packets that are not in their chunk", async () => {
    const endless = bytesOf(recorded([]), [0x1f, 0x43, 0xb6, 0x75], UNKNOWN, [0xe7, 0x40, 200], new Array<number>(200).fill(0xff));
    expect(() => readPackets(endless, 1_000)).toThrow("out of range");
    const { packets } = await join([
      { durationMs: 1_000, file: recorded([{ atMs: 0, data: [1] }, { atMs: 20, data: [2] }, { atMs: 900_000_000, data: [9] }]) },
      { durationMs: 1_000, file: recorded([{ atMs: 0, data: [3] }]) },
    ]);
    expect(packets.map((p) => p.atMs)).toEqual([0, 20, 1_000]);
  });

  it("refuses more packets than a chunk of its length can hold", () => {
    const many = Array.from({ length: 1_300 }, () => ({ atMs: 0, data: [1] }));
    expect(() => readPackets(recorded(many), 1_000)).toThrow("Too many");
    expect(readPackets(recorded(many), 2_000).packets).toHaveLength(1_300);
  });
});

describe("the final pass", () => {
  let world: World;
  /** What Nova says, or throws, and what it was asked. */
  let nova: () => unknown;
  let asked: Array<Record<string, unknown>>;
  const QUIET = ["warn", "info", "error"] as const;
  const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);

  beforeEach(() => {
    world = createWorld();
    asked = [];
    nova = () => answer([[0, "Hello"], [0, "all."], [1, "Good"], [1, "morning."], [0, "Shall"], [0, "we?"]]);
    world.env.MEETINGS_SPEAKER_PASS = "nova-3";
    world.env.AI = {
      async run(_model, inputs) {
        asked.push(inputs);
        const { body } = inputs.audio as { body: ReadableStream };
        asked[asked.length - 1]!.bytes = new Uint8Array(await new Response(body).arrayBuffer());
        return nova();
      },
    };
    for (const level of QUIET) Reflect.set(console, level, () => undefined);
  });
  afterEach(() => {
    world.close();
    QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
  });

  const answer = (words: Array<[number, string]>) => ({
    results: {
      channels: [{ alternatives: [{ transcript: words.map(([, w]) => w).join(" "), words: words.map(([speaker, word], i) => ({ word, punctuated_word: word, start: i, end: i + 0.9, speaker })) }] }],
    },
  });
  const chunkFile = (n: number) => recorded([{ atMs: 0, data: [n] }, { atMs: 20, data: [n, n] }]);

  const say = (text: string) => createSqlExecutor(world.database.binding).execute("UPDATE kg_transcript_segments SET text = $2 WHERE org_id = $1", [ORG_A, text]);

  /** Two chunks of 30 s, and Stop. */
  async function record({ query = ["?sources=1", "?sources=1"], stop = true } = {}): Promise<PublicMeeting> {
    const meeting = (await world.call("POST", "/meetings", { body: { title: "Room" } })).body.data.meeting as PublicMeeting;
    for (const [seq, q] of query.entries()) {
      const put = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}${q}`, {
        bytes: chunkFile(seq + 1),
        headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
      });
      expect(put.status).toBe(201);
    }
    await world.settle();
    // The test transcriber reads a chunk's bytes as its words: too many of them.
    await say("what was said before");
    if (!stop) return meeting;
    return (await world.call("POST", `/meetings/${meeting.id}/stop`)).body.data.meeting as PublicMeeting;
  }
  const pass = (meeting: PublicMeeting) => runFinalPass(world.env, { orgId: ORG_A, meetingId: uuidOf(meeting.id) }, () => new Date());
  const read = async (meeting: PublicMeeting) =>
    (await world.call("GET", `/meetings/${meeting.id}/transcript`)).body.data as { segments: TranscriptSegment[]; speakers: TranscriptSpeaker[] };
  const get = async (meeting: PublicMeeting) => (await world.call("GET", `/meetings/${meeting.id}`)).body.data.meeting as PublicMeeting;
  const waiting = () => world.database.count("kg_audio_chunks", "final_pass IS NOT NULL");

  it("hears the whole recording once, labels it, keeps names, and deletes the audio", async () => {
    const meeting = await record();
    expect(meeting).toMatchObject({ state: "ready", separatingSpeakers: true });
    expect(world.audio.objects.size).toBe(2);
    expect((await world.call("PUT", `/meetings/${meeting.id}/speakers/s2`, { body: { name: "Priya" } })).status).toBe(200);

    expect(await pass(meeting)).toBe("separated");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ diarize: true });
    expect(readPackets(asked[0]!.bytes as Uint8Array, 60_000).packets.map((p) => p.atMs)).toEqual([0, 20, 30_000, 30_020]);
    const { segments, speakers } = await read(meeting);
    expect(segments.map((s) => `${s.speaker} ${s.text}`)).toEqual(["s1 Hello all.", "s2 Good morning.", "s1 Shall we?"]);
    expect(speakers).toEqual([{ key: "s2", name: "Priya" }]);
    expect(world.audio.objects.size).toBe(0);
    expect(waiting()).toBe(0);
    expect((await get(meeting)).separatingSpeakers).toBe(false);
    expect(world.database.count("metering_usage_records", "metric = 'meeting.speaker_seconds' AND quantity = 60")).toBe(1);

    expect(await pass(meeting)).toBe("not_due");
    expect(asked).toHaveLength(1);
  });

  it("keeps nothing of a call, nor of what does not say it has one source, nor when it is off", async () => {
    await record({ query: ["", ""] });
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    await record({ query: ["?activity=m0-900", "?activity="] });
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    world.env.MEETINGS_SPEAKER_PASS = "off";
    expect((await record()).separatingSpeakers).toBe(false);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
  });

  it("does not run on a recording that was partly a call, and deletes what it kept", async () => {
    const meeting = await record({ query: ["?sources=1", "?activity=c0-900"] });
    const before = await read(meeting);
    expect(await pass(meeting)).toBe("kept");
    expect(asked).toHaveLength(0);
    expect(await read(meeting)).toEqual(before);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
  });

  it.each<[string, () => unknown, string, number]>([
    ["one voice", () => answer([[0, "Only one voice here, talking on"], [0, "for quite a while, and then some more."]]), "kept", 1],
    ["far less text than there is", () => answer([[0, "a"], [1, "b"]]), "kept", 1],
    ["an error, twice", () => { throw new Error("boom"); }, "failed", 2],
    ["a language it does not have", () => { throw new Error("8007: No such model/language/tier combination found"); }, "failed", 1],
  ])("%s: the transcript stays and the audio goes", async (_name, says, outcome, times) => {
    const meeting = await record();
    const before = await read(meeting);
    nova = says;
    expect(await pass(meeting)).toBe(outcome);
    expect(asked).toHaveLength(times);
    expect(await read(meeting)).toEqual(before);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
  });

  it("KW-5: takes the numbers out of what replaces the transcript too, though that makes it shorter", async () => {
    await world.call("PATCH", "/meeting-prefs", { body: { hideNumbers: true } });
    const meeting = await record();
    await say("[card number]");
    nova = () => answer([[0, "card"], ..."4242 4242 4242 4242".split(" ").map((w): [number, string] => [0, w]), [1, "thanks"]]);
    expect(await pass(meeting)).toBe("separated");
    expect((await read(meeting)).segments.map((s) => s.text)).toEqual(["card [card number]", "thanks"]);
  });

  it("asks the English model when all that is sampled is English, and only then", async () => {
    const transcribe = world.transcriber.transcribe.bind(world.transcriber);
    const speak = (languages: Array<string | null>) => {
      let n = 0;
      world.transcriber.transcribe = async (audio, opts) => {
        const language = languages[n++ % languages.length]!;
        return language === null ? { segments: [], language: "nn" } : { ...(await transcribe(audio, opts)), language };
      };
    };
    for (const [languages, english] of [[["en"], true], [["en", null], true], [["en", "es"], false], [[null], false]] as const) {
      const meeting = await record();
      speak([...languages]);
      asked = [];
      await pass(meeting);
      expect(asked).toHaveLength(1);
      expect(asked[0]!.detect_language).toBe(english ? undefined : true);
      expect(asked[0]).not.toHaveProperty("language");
      world.transcriber.transcribe = transcribe;
    }
  });

  it("does not take a transcript that stops long before the recording does", async () => {
    const meeting = await record();
    await createSqlExecutor(world.database.binding).execute("UPDATE kg_transcript_segments SET end_ms = 600000 WHERE org_id = $1 AND seq >= 1000", [ORG_A]);
    expect(await pass(meeting)).toBe("kept");
  });

  it("a pass that dies midway is begun once more, then given up", async () => {
    const meeting = await record();
    const get = world.audio.get.bind(world.audio);
    // As when the worker is killed: nothing after it runs.
    const die = async () => {
      let died = () => {};
      const reached = new Promise<void>((resolve) => (died = resolve));
      world.audio.get = () => (died(), new Promise(() => undefined));
      void pass(meeting);
      await reached;
    };
    await die();
    await die();
    world.audio.get = get;
    expect(await pass(meeting)).toBe("kept");
    expect(asked).toHaveLength(0);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
  });

  it("a retried upload does not delete the audio the first one left", async () => {
    const meeting = await record({ stop: false });
    const repo = createMeetingsRepository(createSqlExecutor(world.database.binding));
    const key = (await repo.getAudioChunk(ORG_A, uuidOf(meeting.id), 0));
    // The first copy is transcribed while the second one's body is read.
    await createSqlExecutor(world.database.binding).execute("UPDATE kg_audio_chunks SET deleted_at = NULL WHERE seq = 0");
    const put = world.audio.put.bind(world.audio);
    world.audio.put = async (...args) => {
      await put(...args);
      await createSqlExecutor(world.database.binding).execute("UPDATE kg_audio_chunks SET deleted_at = $1 WHERE seq = 0", [new Date().toISOString()]);
    };
    const again = await world.call("PUT", `/meetings/${meeting.id}/audio/0?sources=1`, { bytes: chunkFile(1), headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
    expect(again.status).toBe(200);
    expect(key.ok && world.audio.objects.has(key.value!.r2Key)).toBe(true);
  });

  it("text the live session was still writing does not land beside the new transcript", async () => {
    const meeting = await record();
    await pass(meeting);
    const late = [{ seq: 900_500, startMs: 0, endMs: 900, speaker: null, text: "late" }];
    expect(await createLiveTranscriptRepository(createSqlExecutor(world.database.binding)).storeLiveSegments(ORG_A, uuidOf(meeting.id), late, new Date())).toEqual({ ok: true, value: 0 });
  });

  it("tries once more after one error", async () => {
    const meeting = await record();
    const says = nova;
    nova = () => {
      nova = says;
      throw new Error("busy");
    };
    expect(await pass(meeting)).toBe("separated");
  });

  it("a transcript deleted first takes the audio with it; deleted meanwhile, it stays deleted", async () => {
    const first = await record();
    expect((await world.call("DELETE", `/meetings/${first.id}/transcript`)).status).toBe(200);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    expect(await pass(first)).toBe("not_due");

    const second = await record();
    const says = nova;
    world.env.AI = {
      async run() {
        await world.call("DELETE", `/meetings/${second.id}/transcript`);
        return says();
      },
    };
    expect(await pass(second)).toBe("kept");
    expect((await read(second)).segments).toEqual([]);
    expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
  });

  it("notes wait for the speakers", async () => {
    const meeting = await record();
    const due = () => createMeetingsRepository(createSqlExecutor(world.database.binding)).listMeetingsDueNotes(new Date(0), 0, 5);
    expect(await due()).toEqual({ ok: true, value: [] });
    await pass(meeting);
    const after = await due();
    expect(after.ok && after.value).toHaveLength(1);
  });

  describe("the sweeper", () => {
    const later = (ms: number) => () => new Date(Date.now() + ms);

    it("gives the audio up 24 hours after Stop, whatever happened", async () => {
      await record();
      await sweep(world.env, later(FINAL_PASS_KEEP_MS - 60_000));
      expect(world.audio.objects.size).toBe(2);
      await sweep(world.env, later(FINAL_PASS_KEEP_MS + 60_000));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("and 24 hours after the last sound of a recording nobody stopped", async () => {
      await record({ stop: false });
      await sweep(world.env, later(FINAL_PASS_KEEP_MS - 60_000));
      expect(world.audio.objects.size).toBe(2);
      await sweep(world.env, later(FINAL_PASS_KEEP_MS + 60_000));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("also when a chunk before it never came: written down first, then deleted", async () => {
      const meeting = (await world.call("POST", "/meetings", { body: {} })).body.data.meeting as PublicMeeting;
      await world.call("PUT", `/meetings/${meeting.id}/audio/1?sources=1`, { bytes: chunkFile(1), headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
      await world.settle();
      await sweep(world.env, later(20 * 60 * 60_000));
      expect((await read(meeting)).segments).toHaveLength(0);
      await sweep(world.env, later(23 * 60 * 60_000));
      expect((await read(meeting)).segments).toHaveLength(1);
      await sweep(world.env, later(FINAL_PASS_KEEP_MS + 60_000));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("also when it could never be transcribed", async () => {
      world.transcriber.transcribe = () => Promise.reject(new Error("no"));
      const meeting = (await world.call("POST", "/meetings", { body: {} })).body.data.meeting as PublicMeeting;
      await world.call("PUT", `/meetings/${meeting.id}/audio/0?sources=1`, { bytes: chunkFile(1), headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" } });
      await world.settle();
      await sweep(world.env, later(FINAL_PASS_KEEP_MS + 60_000));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("gives everything up when the pass is switched off, but not what is still to be transcribed", async () => {
      await record();
      const open = await record({ stop: false });
      await createSqlExecutor(world.database.binding).execute("UPDATE kg_audio_chunks SET deleted_at = NULL WHERE meeting_id = $1 AND seq = 1", [uuidOf(open.id)]);
      world.env.MEETINGS_SPEAKER_PASS = "off";
      await sweep(world.env, later(1_000));
      expect(world.audio.objects.size).toBe(1);
    });

    it("gives the audio up when its page is purged", async () => {
      const meeting = await record();
      await createSqlExecutor(world.database.binding).execute("DELETE FROM kp_pages WHERE org_id = $1", [ORG_A]);
      expect(await pass(meeting)).toBe("not_due");
      await sweep(world.env, later(1_000));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("tries again what could not be deleted", async () => {
      const meeting = await record();
      const remove = world.audio.delete.bind(world.audio);
      world.audio.delete = () => Promise.reject(new Error("R2 is down"));
      expect(await pass(meeting)).toBe("separated");
      expect([world.audio.objects.size, waiting()]).toEqual([2, 2]);
      world.audio.delete = remove;
      await sweep(world.env, later(0));
      expect([world.audio.objects.size, waiting()]).toEqual([0, 0]);
    });

    it("asks for a pass that never ran", async () => {
      await record();
      const requests: unknown[] = [];
      world.env.MEETING_SESSION = {
        idFromName: (name: string) => name,
        get: () => ({ fetch: async (request: Request) => (requests.push(await request.json()), new Response(null, { status: 204 })) }),
      } as unknown as DurableObjectNamespace;
      await sweep(world.env, later(30_000));
      expect(requests).toHaveLength(0);
      await sweep(world.env, later(2 * 60_000));
      expect(requests).toMatchObject([{ orgId: ORG_A, run: true }]);
    });
  });
});
