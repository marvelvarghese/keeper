// KV-5: notes that write themselves when a recording ends, and the page's
// images, which the notes model sees.

import Anthropic from "@anthropic-ai/sdk";
import type { PublicEnhanceRun, PublicMeeting } from "@saas/contracts/meetings";
import type { Env } from "@meetings-worker/env";
import { autoRunId } from "@meetings-worker/auto-notes";
import { numberImages, NOTES_IMAGE_MAX_BYTES, sniffImage } from "@meetings-worker/enhance/images";
import { createAnthropicNotesModel, type AnthropicClient } from "@meetings-worker/llm/anthropic";
import { NotesModelError } from "@meetings-worker/llm/model";
import { MeetingSession } from "@meetings-worker/live/session";
import { sweep } from "@meetings-worker/sweeper";
import type { MarkdownBlock } from "@saas/blocks/markdown";
import { BUILDER, createWorld, OWNER, uuidOf, type Actor, type World } from "./harness.js";

const ownerId = OWNER.subjectId;
const builderId = BUILDER.subjectId;

let world: World;
let alarms: Array<{ object: MeetingSession; state: { alarm: number | null } }>;
const QUIET = ["warn", "info"] as const;
const saved = QUIET.map((level) => Reflect.get(console, level) as unknown);

/** MeetingSession objects with storage and an alarm; no sockets. */
function sessions(env: Env): DurableObjectNamespace {
  const objects = new Map<string, MeetingSession>();
  return {
    idFromName: (name: string) => ({ name }),
    get: ({ name }: { name: string }) => ({
      fetch: (request: Request) => {
        let object = objects.get(name);
        if (!object) {
          const data = new Map<string, unknown>();
          const state = {
            alarm: null as number | null,
            getWebSockets: () => [],
            storage: {
              get: (key: string) => Promise.resolve(structuredClone(data.get(key))),
              put: (key: string, value: unknown) => Promise.resolve(void data.set(key, structuredClone(value))),
              delete: (key: string) => Promise.resolve(data.delete(key)),
              setAlarm: (at: number) => Promise.resolve(void (state.alarm = at)),
              deleteAlarm: () => Promise.resolve(void (state.alarm = null)),
            },
          };
          object = new MeetingSession(state as unknown as DurableObjectState, env);
          objects.set(name, object);
          alarms.push({ object, state });
        }
        return object.fetch(request);
      },
    }),
  } as unknown as DurableObjectNamespace;
}

/** Everything handlers left running, then the alarms that are set. */
async function settle(): Promise<void> {
  await world.settle();
  for (const { object, state } of alarms) {
    if (state.alarm === null) continue;
    state.alarm = null;
    await object.alarm();
  }
}

beforeEach(() => {
  world = createWorld();
  alarms = [];
  world.env.MEETING_SESSION = sessions(world.env);
  for (const level of QUIET) Reflect.set(console, level, () => undefined);
});
afterEach(() => {
  world.close();
  QUIET.forEach((level, i) => Reflect.set(console, level, saved[i]));
});

const create = async (actor: Actor = OWNER) =>
  (await world.call("POST", "/meetings", { body: { title: "Pricing" }, actor })).body.data.meeting as PublicMeeting;
/** Upload `minutes` of speech: the fake transcriber's segments are a second each. */
async function record(meeting: PublicMeeting, seconds: number, actor: Actor = OWNER): Promise<void> {
  for (let seq = 0; seq * 30 < seconds; seq++) {
    const n = Math.min(30, seconds - seq * 30);
    const res = await world.call("PUT", `/meetings/${meeting.id}/audio/${seq}`, {
      bytes: Array.from({ length: n }, (_, i) => `word ${i}`).join("|"),
      headers: { "content-type": "audio/webm", "x-audio-duration-ms": "30000" },
      actor,
    });
    expect(res.status).toBe(201);
  }
  await world.settle();
}
const stop = (meeting: PublicMeeting, body?: unknown, actor: Actor = OWNER) =>
  world.call("POST", `/meetings/${meeting.id}/stop`, { ...(body ? { body } : {}), actor });
const runs = async (meeting: PublicMeeting) =>
  (await world.call("GET", `/meetings/${meeting.id}/enhance-runs`)).body.data.runs as PublicEnhanceRun[];
const headings = (meeting: PublicMeeting) => (world.pages.blocks.get(meeting.pageId) ?? []).filter((b) => b.type === "heading").length;

describe("when a recording ends", () => {
  it("tells whoever recorded that the notes are there, once, and not for notes they asked for (KG-34)", async () => {
    const items = () => world.database.db.prepare("SELECT user_id, kind, page_id, block_id, read_at FROM kp_inbox_items").all();
    const meeting = await create();
    await record(meeting, 90);
    await stop(meeting);
    await settle();
    const told = { user_id: ownerId, kind: "notes", page_id: uuidOf(meeting.pageId), block_id: "", read_at: null };
    expect(items()).toEqual([told]);
    // Asked for by hand, by someone looking at the page.
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: { confirm: true } })).status).toBe(200);
    expect(items()).toEqual([told]);
  });

  it("the notes are written once, as the member who recorded, below their own", async () => {
    const meeting = await create();
    world.pages.blocks.set(meeting.pageId, [{ id: "mine", type: "paragraph", props: {}, content: [{ type: "text", text: "My note", styles: {} }] }]);
    await record(meeting, 90);
    expect((await stop(meeting)).body.data.meeting.state).toBe("ready");
    await settle();
    const [run, ...more] = await runs(meeting);
    expect(more).toEqual([]);
    expect(run).toMatchObject({ state: "succeeded", createdBy: ownerId });
    expect(uuidOf(run!.id)).toBe(await autoRunId(uuidOf(meeting.id)));
    expect(world.pages.blocks.get(meeting.pageId)![0]).toMatchObject({ id: "mine", content: [{ text: "My note" }] });
    expect(world.pages.calls.find((c) => c.method === "POST" && c.path.endsWith("/blocks"))!.headers["x-actor-subject-id"]).toBe(OWNER.subjectId);

    const before = headings(meeting);
    await stop(meeting);
    await settle();
    await sweep(world.env);
    await settle();
    expect(await runs(meeting)).toHaveLength(1);
    expect(headings(meeting)).toBe(before);
  });

  it("not for less than a minute of speech, nor for a member who turned it off", async () => {
    const short = await create();
    await record(short, 59);
    await stop(short);
    await settle();
    expect(await runs(short)).toEqual([]);

    await world.call("PATCH", "/meeting-prefs", { body: { autoEnhance: false } });
    const off = await create();
    await record(off, 90);
    await stop(off);
    await settle();
    await sweep(world.env);
    await settle();
    expect(await runs(off)).toEqual([]);
    expect(world.notes.inputs).toEqual([]);
  });

  it("the setting is the recorder's, whoever made the meeting or stopped it", async () => {
    await world.call("PATCH", "/meeting-prefs", { body: { autoEnhance: false } });
    const meeting = await create(OWNER);
    await record(meeting, 90, BUILDER);
    await stop(meeting, { day: "2026-12-01", names: ["Owen"] }, OWNER);
    await settle();
    expect((await runs(meeting))[0]).toMatchObject({ state: "succeeded", createdBy: builderId });
  });

  it("the recorder's to-dos are made for their own day", async () => {
    world.notes.behaviour = { kind: "markdown", markdown: "## Summary\n\nDone.\n\n## Action items\n\n- Ana — send the prices\n- Owen — nothing for Ana" };
    const meeting = await create();
    await record(meeting, 90);
    await stop(meeting, { day: "2026-12-24", names: ["Ana Ruiz"] });
    await settle();
    const todos = world.database.db.prepare("SELECT user_id, text, due_day FROM kg_todos").all();
    expect(todos.map((t) => ({ ...t }))).toEqual([{ user_id: OWNER.subjectId, text: "send the prices", due_day: "2026-12-24" }]);
  });

  it("the sweeper asks when Stop could not: the transcript came later", async () => {
    const meeting = await create();
    world.transcriber.fail = true;
    await record(meeting, 90);
    expect((await stop(meeting, { day: "2026-12-24", names: ["Ana"] })).body.data.meeting.state).toBe("transcribing");
    await settle();
    expect(await runs(meeting)).toEqual([]);
    world.transcriber.fail = false;
    expect((await sweep(world.env, () => new Date(Date.now() + 2 * 60_000))).notes).toBe(1);
    await settle();
    expect(await runs(meeting)).toHaveLength(1);
  });

  it("a run that fails says why and is not tried again; the member still can", async () => {
    world.notes.behaviour = { kind: "throw", error: new NotesModelError("refusal", "no", "bio") };
    const meeting = await create();
    await record(meeting, 90);
    await stop(meeting);
    await settle();
    expect(await runs(meeting)).toMatchObject([{ state: "failed", error: "refusal:bio" }]);
    await sweep(world.env);
    await settle();
    expect(world.notes.inputs).toHaveLength(1);
    world.notes.behaviour = { kind: "outline" };
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(200);
  });

  it("not over notes the member already asked for, nor beside a run of theirs", async () => {
    const meeting = await create();
    await record(meeting, 90);
    await world.call("POST", `/meetings/${meeting.id}/stop`);
    await world.settle();
    expect((await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} })).status).toBe(200);
    await settle();
    expect(await runs(meeting)).toHaveLength(1);
  });

  it("not for a member who can no longer edit the page", async () => {
    const meeting = await create();
    await record(meeting, 90);
    await stop(meeting);
    await world.settle();
    world.pages.viewOnly.add(meeting.pageId);
    await settle();
    expect(await runs(meeting)).toEqual([]);
    expect(world.notes.inputs).toEqual([]);
  });

  it("nothing is asked for without a model key", async () => {
    delete world.env.NOTES_MODEL;
    const meeting = await create();
    await record(meeting, 90);
    await stop(meeting);
    await settle();
    expect((await sweep(world.env)).notes).toBe(0);
    expect(alarms.filter((a) => a.state.alarm !== null)).toEqual([]);
    expect(await runs(meeting)).toEqual([]);
  });
});

// ── Images ───────────────────────────────────────────────────

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const id = (n: number) => `file_${String(n).padStart(32, "0")}`;
const image = (n: number) => ({ id: `b${n}`, type: "image", props: { url: `keeper://file/${id(n)}`, name: "IMG_1.png", caption: "" } });
const text = (value: string) => ({ id: value, type: "paragraph", props: {}, content: [{ type: "text", text: value, styles: {} }] });

describe("the page's images", () => {
  async function enhanced(blocks: unknown[]) {
    const meeting = await create();
    world.pages.blocks.set(meeting.pageId, structuredClone(blocks) as never);
    const res = await world.call("POST", `/meetings/${meeting.id}/enhance`, { body: {} });
    expect(res.status).toBe(200);
    return { input: world.notes.inputs.at(-1)!, after: world.pages.blocks.get(meeting.pageId)! };
  }

  it("go to the model under the name they have in the notes, and stay as they were on the page", async () => {
    world.pages.files.set(id(1), { mime: "image/png", bytes: PNG });
    world.pages.files.set(id(2), { mime: "image/png", bytes: PNG });
    const blocks = [text("Before"), image(1), text("Between"), { ...text("Parent"), children: [image(2)] }];
    const { input, after } = await enhanced(blocks);
    expect(input.images!.map((i) => [i.label, i.mediaType, i.bytes])).toEqual([["Image 1", "image/png", PNG], ["Image 2", "image/png", PNG]]);
    expect(input.user).toMatch(/Before\s+!\[Image 1\]\(image:1\)\s+Between[^]*!\[Image 2\]\(image:2\)/);
    expect(input.user).not.toContain("keeper://file");
    expect(after.slice(0, 4)).toEqual(blocks);
  });

  it("only what the member may open, the model can read, and fits", async () => {
    world.pages.files.set(id(1), { mime: "image/png", bytes: PNG, readers: ["usr_someone_else"] });
    world.pages.files.set(id(2), { mime: "image/heic", bytes: PNG });
    world.pages.files.set(id(3), { mime: "image/png", bytes: PNG, size: NOTES_IMAGE_MAX_BYTES + 1 });
    world.pages.files.set(id(4), { mime: "image/png", bytes: new TextEncoder().encode("<svg>") });
    world.pages.files.set(id(6), { mime: "image/jpeg", bytes: PNG });
    const { input } = await enhanced([1, 2, 3, 4, 5, 6].map(image));
    // The last was called a JPEG and is a PNG: sent as what it is.
    expect(input.images!.map((i) => [i.label, i.mediaType])).toEqual([["Image 6", "image/png"]]);
  });

  it("at most ten; an image from elsewhere is not fetched", () => {
    const outside = { id: "x", type: "image", props: { url: "https://example.com/a.png", name: "a" } };
    const { blocks, images } = numberImages([outside, ...Array.from({ length: 12 }, (_, i) => image(i + 1))] as unknown as MarkdownBlock[]);
    expect(images).toHaveLength(10);
    expect(blocks[0]).toEqual(outside);
    expect((blocks[12] as unknown as { props: { url: string } }).props.url).toBe(`keeper://file/${id(12)}`);
  });

  it("are known by their bytes", () => {
    const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(bytes("\xff\xd8\xff\xe0"))).toBe("image/jpeg");
    expect(sniffImage(bytes("GIF89a"))).toBe("image/gif");
    expect(sniffImage(bytes("RIFF1234WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(bytes("RIFF1234WAVE"))).toBeNull();
    expect(sniffImage(new Uint8Array())).toBeNull();
  });
});

describe("the images in the request", () => {
  const input = { system: "s", template: "", user: "the meeting", images: [{ label: "Image 1", mediaType: "image/png" as const, bytes: PNG }] };
  const answer = { model: "m", stop_reason: "end_turn", content: [{ type: "text", text: "Notes" }], usage: { input_tokens: 1, output_tokens: 1 } };
  function client(...outcomes: unknown[]) {
    const sent: Array<{ messages: Array<{ content: unknown }> }> = [];
    const stream = (params: never) => {
      sent.push(params);
      const outcome = outcomes[sent.length - 1];
      return { finalMessage: () => (outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)) };
    };
    return { sent, model: createAnthropicNotesModel({ apiKey: "k", model: "m", client: { beta: { messages: { stream } } } as unknown as AnthropicClient }) };
  }
  const refused = (status: number) => Anthropic.APIError.generate(status, { error: { type: "x", message: "x" } }, "x", new Headers());

  it("come first, each after its name, as base64", async () => {
    const { sent, model } = client(answer);
    await model.write(input);
    expect(sent[0]!.messages[0]!.content).toEqual([
      { type: "text", text: "Image 1, from the member's notes:" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORwECAw==" } },
      { type: "text", text: "the meeting" },
    ]);
  });

  it("one the API will not take costs the images, not the notes", async () => {
    const { sent, model } = client(refused(400), answer);
    expect((await model.write(input)).markdown).toBe("Notes");
    expect(sent[1]!.messages[0]!.content).toBe("the meeting");
    // KY-2: the slides go first, and what was written says it saw none.
    const slide = { label: "Slide 1", slide: true, mediaType: "image/webp" as const, bytes: PNG };
    const both = client(refused(400), answer);
    expect(await both.model.write({ ...input, images: [...input.images, slide] })).toMatchObject({ markdown: "Notes", withoutSlides: true });
    expect(JSON.stringify(both.sent[1]!.messages[0]!.content)).toMatch(/Image 1/);
    expect(JSON.stringify(both.sent[1]!.messages[0]!.content)).not.toMatch(/Slide 1/);
    const neither = client(refused(400), refused(400), answer);
    expect(await neither.model.write({ ...input, images: [...input.images, slide] })).toMatchObject({ withoutSlides: true });
    expect(neither.sent[2]!.messages[0]!.content).toBe("the meeting");
    const other = client(refused(500), answer);
    await expect(other.model.write(input)).rejects.toMatchObject({ code: "provider_error" });
    expect(other.sent).toHaveLength(1);
    const bare = client(refused(400), answer);
    await expect(bare.model.write({ system: "s", template: "", user: "u" })).rejects.toMatchObject({ code: "provider_error" });
  });
});
