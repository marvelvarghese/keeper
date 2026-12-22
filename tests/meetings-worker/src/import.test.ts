// KV-7: a transcript made elsewhere becomes a meeting.

import type { PublicMeeting, TranscriptSegment, TranscriptSpeaker } from "@saas/contracts/meetings";
import { createSqlExecutor } from "@saas/db/d1";
import { createMeetingSearch, createMeetingsRepository } from "@saas/db/meetings";
import { readTranscript } from "@meetings-worker/handlers/enhance";
import { IMPORT_MAX_SEGMENTS, parseTranscript } from "@meetings-worker/import/parse";
import { buildUserMessage } from "@meetings-worker/llm/prompt";
import { sweep } from "@meetings-worker/sweeper";
import { createWorld, ORG_A, OUTSIDER, OWNER, uuidOf, VIEWER, type Actor, type World } from "./harness.js";

/** `start-end speaker text` a line, the speakers by the name they get. */
function read(text: string): string[] {
  const result = parseTranscript(text);
  if (!result.ok) return [`refused: ${result.reason}`];
  const names = new Map(result.value.speakers.map((s) => [s.key, s.name]));
  return result.value.segments.map((s) => `${s.startMs}-${s.endMs} ${s.speaker === null ? "?" : (names.get(s.speaker) ?? s.speaker)}: ${s.text}`);
}

describe("captions", () => {
  it("reads WebVTT: voices, two in one cue, tags, entities, notes and styles", () => {
    expect(
      read(
        [
          "\uFEFFWEBVTT - Weekly",
          "Kind: captions",
          "",
          "NOTE made by a machine",
          "",
          "STYLE",
          "::cue { color: red }",
          "",
          "intro",
          "00:01.000 --> 00:03.500 align:start position:0%",
          "<v Priya Shah>Shall we <b>start</b> &amp; go?</v>",
          "",
          "01:00:05.250 --> 01:00:07.000",
          "<v.loud Tom>Yes.</v> <v Priya Shah>Good,",
          "<00:06.000><c>then.</c>",
          "",
        ].join("\r\n"),
      ),
    ).toEqual(["1000-3500 Priya Shah: Shall we start & go?", "3605250-3607000 Tom: Yes.", "3605250-3607000 Priya Shah: Good, then."]);
  });

  it("reads the names Zoom puts in the text", () => {
    expect(read("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nPriya Shah: Hello.\n\n2\n00:00:02.000 --> 00:00:04.000\nTom O'Neil: Hi: all good?\n")).toEqual([
      "1000-2000 Priya Shah: Hello.",
      "2000-4000 Tom O'Neil: Hi: all good?",
    ]);
  });

  it("reads SubRip, with a comma, styles, and no blank line between cues", () => {
    expect(read("1\n00:00:01,000 --> 00:00:02,000\n<i>One</i>\nline\n2\n00:00:03,5 --> 00:00:04,000\n{\\an8}Two in 2024\n\n3\n00:00:05,000 --> 00:00:04,000\nThree")).toEqual([
      "1000-2000 ?: One line",
      "3500-4000 ?: Two in 2024",
      "5000-5000 ?: Three",
    ]);
  });

  it("does not take one phrase with a colon for a name", () => {
    const cue = (n: number, text: string) => `00:0${n}.000 --> 00:0${n + 1}.000\n${text}\n\n`;
    expect(read(`WEBVTT\n\n${cue(1, "We have")}${cue(2, "one rule: be kind")}${cue(3, "and that is it")}`)[1]).toBe("2000-3000 ?: one rule: be kind");
  });

  it("puts cues in the order of their time", () => {
    expect(read("00:05.000 --> 00:06.000\nb\n\n00:01.000 --> 00:02.000\na")).toEqual(["1000-2000 ?: a", "5000-6000 ?: b"]);
  });
});

describe("plain text", () => {
  it("names speakers, joins wrapped lines, and keeps a paragraph its speaker", () => {
    expect(read("Priya: Shall we\nstart?\nTom: Yes.\n\nI have a list.\nPriya: Go on.")).toEqual([
      "0-0 Priya: Shall we start?",
      "0-0 Tom: Yes.",
      "0-0 Tom: I have a list.",
      "0-0 Priya: Go on.",
    ]);
  });

  it("reads back what Keeper copies", () => {
    expect(read("[00:00] Me: Hello.\n[01:05] Them: Yes.\n[1:02:05] Both.")).toEqual(["0-65000 me: Hello.", "65000-3725000 them: Yes.", "3725000-3725000 ?: Both."]);
    expect(read("Priya:\n[00:12] Hello.\nTom:\n[01:05] Hi.")).toEqual(["12000-65000 Priya: Hello.", "65000-65000 Tom: Hi."]);
  });

  it("reads a name and a time above the words, in the ways apps write them", () => {
    const want = ["12000-65000 Priya Shah: Hello there.", "65000-65000 Tom: Hi."];
    expect(read("Priya Shah  0:12\nHello there.\n\nTom  1:05\nHi.")).toEqual(want);
    expect(read("Priya Shah (00:12):\nHello there.\nTom (01:05):\nHi.")).toEqual(want);
    expect(read("00:12 Priya Shah: Hello there.\n01:05 Tom: Hi.")).toEqual(want);
    expect(read("0:12\nHello there.\n1:05\nHi.")).toEqual(["12000-65000 ?: Hello there.", "65000-65000 ?: Hi."]);
  });

  it("keeps numbered speakers their number, and gives the others what is free", () => {
    const result = parseTranscript("Speaker 1: a\nPriya: b\nSpeaker 2: c\nPriya: d");
    expect(result.ok && result.value.segments.map((s) => s.speaker)).toEqual(["s1", "s3", "s2", "s3"]);
    expect(result.ok && result.value.speakers).toEqual([{ key: "s3", name: "Priya" }]);
  });

  it("takes neither a heading for a speaker nor a time in a sentence for a time", () => {
    expect(read("We met today.\nWe agreed to meet at 12:05\nAgenda: the budget\nThen we left.\nIt was late.")).toEqual([
      "0-0 ?: We met today.",
      "0-0 ?: We agreed to meet at 12:05",
      "0-0 ?: Agenda: the budget",
      "0-0 ?: Then we left.",
      "0-0 ?: It was late.",
    ]);
  });

  it("reads names in other scripts and with a wide colon", () => {
    expect(read("王芳：你好。\n李雷：早。\n王芳：开始吧。")).toEqual(["0-0 王芳: 你好。", "0-0 李雷: 早。", "0-0 王芳: 开始吧。"]);
  });

  it("cuts a very long line at a sentence and loses nothing", () => {
    const text = "One more sentence here. ".repeat(400).trim();
    const result = parseTranscript(`Priya: ${text}`);
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.segments.every((s) => s.text.length <= 2000 && s.text.endsWith("."))).toBe(true);
    expect(result.value.segments.map((s) => s.text).join(" ")).toBe(text);
  });
});

describe("what cannot be read says why", () => {
  it.each([
    ["", "There is no text in it"],
    [" \n\t\n", "There is no text in it"],
    ["%PDF-1.7\n1 0 obj", "This is a PDF. Copy its text and paste it instead"],
    ["{\\rtf1\\ansi hello}", "This is a rich text file. Copy its text and paste it instead"],
    ["<!DOCTYPE html><p>x", "This is a web page or XML, not a transcript. Copy its text and paste it instead"],
    ["PK\u0003\u0004\u0000\u0000", "This is not a text file"],
    ["WEBVTT\n\nNOTE nothing here\n", "No captions were found in it"],
    ["Priya:\nTom:\nPriya:", "Nothing said was found in it, only names or times"],
    ["a\n".repeat(IMPORT_MAX_SEGMENTS + 1), "It has more than 50,000 lines"],
  ])("%j", (text, reason) => {
    expect(parseTranscript(text)).toEqual({ ok: false, reason });
  });

  it("a hostile file is read in good time", () => {
    const started = Date.now();
    for (const text of ["a".repeat(2_000_000), " ".repeat(2_000_000) + "x", "<v ".repeat(600_000), "A ".repeat(1_000_000), "1".repeat(2_000_000), `WEBVTT\n\n00:01.000 --> 00:02.000\n<v${" ".repeat(1_900_000)}`, `WEBVTT\n\n00:01.000 --> 00:02.000\n${"<v a".repeat(400_000)}`]) parseTranscript(text);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("POST /meeting-imports", () => {
  let world: World;
  beforeEach(() => {
    world = createWorld();
  });
  afterEach(() => world.close());
  const bring = (body: unknown, actor: Actor = OWNER, headers?: Record<string, string>) =>
    world.call("POST", "/meeting-imports", { body, actor, ...(headers ? { headers } : {}) });
  const ownerId = OWNER.subjectId;
  const VTT = "WEBVTT\n\n00:01.000 --> 00:03.000\n<v Priya>The zebra budget is approved.</v>\n\n00:04.000 --> 00:06.000\n<v Tom>Good.</v>";
  const repository = () => createMeetingsRepository(createSqlExecutor(world.database.binding));

  it("makes a finished meeting on a page, with its speakers and times", async () => {
    const res = await bring({ text: VTT, title: " Weekly\nsync " });
    expect(res.status).toBe(201);
    const meeting = res.body.data.meeting as PublicMeeting;
    expect(meeting).toMatchObject({ title: "Weekly sync", state: "ready", startedAt: null, createdBy: ownerId, notesAt: null });
    const { segments, speakers } = (await world.call("GET", `/meetings/${meeting.id}/transcript`)).body.data as { segments: TranscriptSegment[]; speakers: TranscriptSpeaker[] };
    expect(segments).toEqual([
      { seq: 0, startMs: 1000, endMs: 3000, speaker: "s1", text: "The zebra budget is approved.", source: "import" },
      { seq: 1, startMs: 4000, endMs: 6000, speaker: "s2", text: "Good.", source: "import" },
    ]);
    expect(speakers).toEqual([{ key: "s1", name: "Priya" }, { key: "s2", name: "Tom" }]);
    expect(world.database.count("kg_audio_chunks", "1 = 1")).toBe(0);
  });

  it("is an ordinary meeting: named, searched, asked about, enhanced, deleted, and never recorded over", async () => {
    const meeting = (await bring({ text: VTT })).body.data.meeting as PublicMeeting;
    expect(meeting.title).toBe("Imported transcript");
    expect((await world.call("PUT", `/meetings/${meeting.id}/speakers/s2`, { body: { name: "Tomas" } })).status).toBe(200);
    expect((await readTranscript(repository(), ORG_A, uuidOf(meeting.id)))!.map((l) => `${l.startMs} ${l.speaker}`)).toEqual(["1000 Priya", "4000 Tomas"]);
    await sweep(world.env, () => new Date(Date.now() + 5 * 60_000));
    const found = await createMeetingSearch(createSqlExecutor(world.database.binding)).byTranscript(ORG_A, ["zebra"], 5);
    expect(found.ok && found.value.map((c) => c.meetingId)).toEqual([uuidOf(meeting.id)]);
    const audio = await world.call("PUT", `/meetings/${meeting.id}/audio/0`, { bytes: "x", headers: { "content-type": "audio/webm", "x-audio-duration-ms": "1000" } });
    expect(audio.status).toBe(409);
    expect((await world.call("DELETE", `/meetings/${meeting.id}/transcript`)).status).toBe(200);
  });

  it("a text without times shows the models none", async () => {
    const meeting = (await bring({ text: "Priya: Hello.\nTom: Hi." })).body.data.meeting as PublicMeeting;
    const transcript = (await readTranscript(repository(), ORG_A, uuidOf(meeting.id)))!;
    expect(transcript.map((l) => l.startMs)).toEqual([null, null]);
    expect(buildUserMessage({ title: "t", date: "2026-01-01", attendees: [], notesMarkdown: "", transcript })).toContain("<transcript>\nPriya: Hello.\nTom: Hi.\n</transcript>");
  });

  it("is not due automatic notes", async () => {
    await bring({ text: "WEBVTT\n\n00:01.000 --> 59:00.000\nA long talk" });
    const due = await repository().listMeetingsDueNotes(new Date(0), 60_000, 5);
    expect(due).toEqual({ ok: true, value: [] });
  });

  it("keeps every line of a long one, in order", async () => {
    const lines = Array.from({ length: 12_000 }, (_, i) => `P${i % 3}: line ${i} "é😀"`);
    const meeting = (await bring({ text: lines.join("\n") })).body.data.meeting as PublicMeeting;
    const transcript = (await readTranscript(repository(), ORG_A, uuidOf(meeting.id)))!;
    expect(transcript).toHaveLength(12_000);
    expect(transcript[11_999]).toEqual({ startMs: null, speaker: "P2", text: 'line 11999 "é😀"' });
  });

  it("makes nothing, not even a page, when it cannot be read", async () => {
    for (const body of [{ text: "%PDF-1.4" }, { text: "" }, { text: 5 }, {}, { text: "a", title: 5 }, { text: "a", title: "x".repeat(501) }, { text: "a".repeat(2 * 1024 * 1024 + 1) }]) {
      expect((await bring(body)).status).toBe(422);
    }
    expect((await bring({ text: "%PDF-1.4" })).body.error).toMatchObject({ code: "validation_failed", message: "This is a PDF. Copy its text and paste it instead" });
    expect(world.pages.calls).toHaveLength(0);
    expect(world.database.count("kg_meetings", "1 = 1")).toBe(0);
  });

  it("is a member's who may write: 404 to a viewer, others and agents", async () => {
    expect((await bring({ text: "a" }, VIEWER)).status).toBe(404);
    expect((await bring({ text: "a" }, OUTSIDER)).status).toBe(404);
    expect((await bring({ text: "a" }, OWNER, { "x-agent-connection-id": "agc_0123456789abcdef0123456789abcdef" })).status).toBe(404);
    expect((await world.call("GET", "/meeting-imports")).status).toBe(405);
    expect((await world.call("POST", "/meeting-imports/x", { body: {} })).status).toBe(404);
  });
});
