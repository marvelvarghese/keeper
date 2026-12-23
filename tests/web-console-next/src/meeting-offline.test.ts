import "fake-indexeddb/auto";
import type { KeyValueStorage } from "@web-console-next/lib/local-doc";
import { haltLocalData, resumeLocalDataForTests } from "@web-console-next/lib/local-registry";
import {
  AUDIO_CAP_BYTES,
  AUDIO_CAP_MS,
  AudioStoreFullError,
  MemoryAudioStore,
  ORPHAN_AGE_MS,
  audioDbName,
  hasRoomFor,
  idbAudioStore,
  keepChunk,
  sweepOrphans,
  type AudioStore,
  type StoredAudioChunk,
} from "@web-console-next/lib/meetings/audio-store";
import { LiveSocket, type SocketLike } from "@web-console-next/lib/meetings/live-socket";
import { liveStatusLine } from "@web-console-next/lib/meetings/live-transcript";
import { canEnhance } from "@web-console-next/lib/meetings/meeting-flow";
import {
  defaultMeetingTitle,
  deferRecording,
  hasPendingEnhance,
  isNetworkError,
  emitRecordingRefused,
  onRecordingRefused,
  maxPendingSeq,
  meetingRefusalMessage,
  overlayMeeting,
} from "@web-console-next/lib/meetings/offline-meeting";
import { deviceTranscriptKey, deviceTranscriptOp } from "@web-console-next/lib/meetings/device-transcription";
import { UploadQueue } from "@web-console-next/lib/meetings/upload-queue";
import { wipeLocalData } from "@web-console-next/lib/offline-cache";
import {
  ENHANCE_WAIT_MS,
  InProcessLocks,
  Outbox,
  classifyEntryError,
  dependentsOf,
  idbOutboxStore,
  newClientMeetingId,
  newClientPageId,
  nextReady,
  outboxDbName,
  outboxLockName,
  sendOp,
  type OutboxClock,
  type OutboxEntry,
  type OutboxMeetingsClient,
  type OutboxOp,
  type OutboxPagesClient,
  type OutboxRequestOptions,
  type OutboxStore,
} from "@web-console-next/lib/outbox";
import { isClientMeetingId, type PublicMeeting } from "@saas/contracts/meetings";

// keeper-meetings KG-10: a meeting made, recorded, stopped and enhanced
// offline. The ops wait in the outbox (fake-indexeddb), the chunks' bytes in
// the audio store, and both replay in order, with their keys, on reconnect.

const ORG = "org_00000000000000000000000000000001";
const USR = "usr_00000000000000000000000000000001";

class MemoryStorage implements KeyValueStorage {
  readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.data.set(k, v);
  }
  removeItem(k: string): void {
    this.data.delete(k);
  }
}
const storage = new MemoryStorage();
// The registry's default storage is window.localStorage.
(globalThis as unknown as { window: { localStorage: MemoryStorage } }).window = { localStorage: storage };

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 5));
}

class FakeClock implements OutboxClock {
  now = 1_000_000;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.now + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await settle();
      let due: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= end && (!due || entry[1].at < due[1].at)) due = entry;
      if (!due) break;
      this.timers.delete(due[0]);
      this.now = due[1].at;
      due[1].fn();
    }
    this.now = end;
    await settle();
  }
}

function httpError(status: number, code: string, details: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(code), { status, code, details });
}

const networkError = () => new TypeError("Failed to fetch");

interface Call {
  what: string;
  id: string;
  key: string;
  body?: unknown;
  seq?: number;
  bytes?: number[];
}

type Respond = (call: Call) => unknown;

function meetingOf(id: string, pageId: string, state: PublicMeeting["state"] = "idle"): PublicMeeting {
  return {
    id,
    pageId,
    title: "Meeting",
    state,
    templateId: null,
    startedAt: null,
    endedAt: null,
    language: null,
    createdBy: USR,
    calendarEvent: null,
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
  };
}

/** The pages and meetings APIs as the outbox calls them: every call recorded, answered as told. */
class FakeServer implements OutboxPagesClient, OutboxMeetingsClient {
  calls: Call[] = [];
  respond: Respond | null = null;
  private replays = new Map<string, unknown>();
  private meetings = new Map<string, PublicMeeting>();

  private async call(c: Call, serve: () => unknown): Promise<never> {
    this.calls.push(c);
    if (this.replays.has(c.key)) return this.replays.get(c.key) as never;
    const told = this.respond?.(c);
    if (told instanceof Error) throw told;
    const answer = told === undefined ? serve() : told;
    this.replays.set(c.key, answer);
    return answer as never;
  }
  // pages
  create(_o: string, body: { id?: string; title?: string }, opts: OutboxRequestOptions) {
    return this.call({ what: "page.create", id: body.id ?? "", key: opts.idempotencyKey, body }, () => ({
      page: { id: body.id, title: body.title },
    }));
  }
  update(_o: string, id: string, body: unknown, opts: OutboxRequestOptions) {
    return this.call({ what: "page.update", id, key: opts.idempotencyKey, body }, () => ({ page: { id } }));
  }
  trash(_o: string, id: string, opts: OutboxRequestOptions) {
    return this.call({ what: "page.trash", id, key: opts.idempotencyKey }, () => ({ page: { id } }));
  }
  restore(_o: string, id: string, opts: OutboxRequestOptions) {
    return this.call({ what: "page.restore", id, key: opts.idempotencyKey }, () => ({ page: { id } }));
  }
  addFavorite(_o: string, id: string, opts: OutboxRequestOptions) {
    return this.call({ what: "favorite.put", id, key: opts.idempotencyKey }, () => ({ favorite: {} }));
  }
  removeFavorite(_o: string, id: string, opts: OutboxRequestOptions) {
    return this.call({ what: "favorite.delete", id, key: opts.idempotencyKey }, () => ({ deleted: true }));
  }
  // meetings
  meetingsCreate(_o: string, body: { id?: string; pageId?: string }, opts: OutboxRequestOptions) {
    return this.call({ what: "meeting.create", id: body.id ?? "", key: opts.idempotencyKey, body }, () => {
      const m = meetingOf(body.id!, body.pageId!);
      this.meetings.set(m.id, m);
      return { meeting: m };
    });
  }
  uploadAudio(
    _o: string,
    id: string,
    seq: number,
    body: Blob | Uint8Array | ArrayBuffer,
    audio: { durationMs: number; contentType: string },
    opts: OutboxRequestOptions,
  ) {
    const bytes = [...(body as Uint8Array)];
    return this.call({ what: "audio.upload", id, seq, key: opts.idempotencyKey, bytes, body: audio }, () => {
      const m = { ...(this.meetings.get(id) ?? meetingOf(id, "pg_x")), state: "recording" as const };
      this.meetings.set(id, m);
      return { chunk: { seq }, meeting: m };
    });
  }
  confirmRecording() {
    return Promise.resolve({ rule: null });
  }

  putDeviceTranscript(_o: string, id: string, seq: number, body: unknown, opts: OutboxRequestOptions) {
    return this.call({ what: "transcript.device", id, seq, key: opts.idempotencyKey, body }, () => {
      const m = { ...(this.meetings.get(id) ?? meetingOf(id, "pg_x")), state: "recording" as const };
      this.meetings.set(id, m);
      return { chunk: { seq, bytes: 0, transcribed: true }, meeting: m };
    });
  }
  stop(_o: string, id: string, opts: OutboxRequestOptions, body?: unknown) {
    return this.call({ what: "meeting.stop", id, key: opts.idempotencyKey, body }, () => {
      const m = { ...(this.meetings.get(id) ?? meetingOf(id, "pg_x")), state: "ready" as const };
      this.meetings.set(id, m);
      return { meeting: m };
    });
  }
  enhance(_o: string, id: string, body: unknown, opts: OutboxRequestOptions) {
    return this.call({ what: "meeting.enhance", id, key: opts.idempotencyKey, body }, () => ({
      meeting: this.meetings.get(id) ?? meetingOf(id, "pg_x", "ready"),
      run: {},
    }));
  }
}

/** `client.meetings` over the fake (its create is named `create`). */
function meetingsClient(server: FakeServer): OutboxMeetingsClient {
  return {
    create: (o, b, opts) => server.meetingsCreate(o, b, opts),
    uploadAudio: (...a) => server.uploadAudio(...a),
    putDeviceTranscript: (...a) => server.putDeviceTranscript(...a),
    confirmRecording: () => server.confirmRecording(),
    stop: (...a) => server.stop(...a),
    enhance: (...a) => server.enhance(...a),
  } as OutboxMeetingsClient;
}

let dbCounter = 0;
function freshNames(): { outbox: string; audio: string } {
  const org = `${ORG}-${++dbCounter}`;
  return { outbox: outboxDbName(USR, org), audio: audioDbName(USR, org) };
}

let keyCounter = 0;
const newKey = () => `kn-test-${++keyCounter}`;

interface Harness {
  outbox: Outbox;
  server: FakeServer;
  audio: AudioStore;
  store: OutboxStore;
  clock: FakeClock;
  net: { online: boolean };
  applied: OutboxEntry[];
  refused: Array<{ failed: OutboxEntry; error: unknown; dropped: OutboxEntry[] }>;
}

function harness(online = false): Harness {
  const names = freshNames();
  const server = new FakeServer();
  const store = idbOutboxStore(names.outbox);
  const audio = idbAudioStore(names.audio);
  const clock = new FakeClock();
  const net = { online };
  const applied: OutboxEntry[] = [];
  const refused: Harness["refused"] = [];
  const outbox = new Outbox({
    orgId: ORG,
    store,
    client: server,
    meetings: meetingsClient(server),
    audio,
    locks: new InProcessLocks(),
    lockName: outboxLockName(USR, ORG),
    newKey,
    clock,
    now: () => clock.now,
    online: () => net.online,
    onApplied: (e) => applied.push(e),
    onRefused: (failed, error, dropped) => refused.push({ failed, error, dropped }),
  });
  return { outbox, server, audio, store, clock, net, applied, refused };
}

function chunkOf(meetingId: string, seq: number, size = 8, durationMs = 30_000): StoredAudioChunk {
  const bytes = new Uint8Array(size).map((_, i) => (seq * 16 + i) % 256);
  return { meetingId, seq, bytes: bytes.buffer, durationMs, contentType: "audio/webm", createdAt: 0 };
}

/** What the recording hook does with a chunk recorded offline. */
async function recordOffline(h: Harness, meetingId: string, pageId: string, seq: number): Promise<string> {
  const key = `audio-${meetingId}-n0-${seq}`;
  await keepChunk(h.audio, chunkOf(meetingId, seq));
  await h.outbox.enqueue(
    { kind: "audio.upload", id: meetingId, pageId, seq, durationMs: 30_000, contentType: "audio/webm" },
    { label: "Meeting" },
    { idempotencyKey: key },
  );
  return key;
}

/** A meeting made offline: the page, then the meeting. */
async function makeOffline(h: Harness): Promise<{ pageId: string; meetingId: string }> {
  const pageId = newClientPageId();
  const meetingId = newClientMeetingId();
  await h.outbox.enqueue({ kind: "page.create", id: pageId, parentId: null, title: "Meeting 2026-12-16" }, { label: "Meeting" });
  await h.outbox.enqueue({ kind: "meeting.create", id: meetingId, pageId }, { label: "Meeting" });
  return { pageId, meetingId };
}

afterEach(() => resumeLocalDataForTests());

// --- An offline meeting replays in order ------------------------------------------------

describe("a meeting made and recorded offline", () => {
  test("replays page.create → meeting.create → audio.upload ×3 → meeting.stop in order, with fixed keys", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    const keys = [];
    for (const seq of [0, 1, 2]) keys.push(await recordOffline(h, meetingId, pageId, seq));
    await h.outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId, day: "2026-12-24", names: ["Ana"] }, { label: "Meeting" });
    await settle();
    // Offline: nothing went.
    expect(h.server.calls).toHaveLength(0);
    expect(h.outbox.currentState).toMatchObject({ pending: 6, pageIds: [pageId] });
    expect((await h.audio.usage()).count).toBe(3);
    const stored = await h.store.list();

    h.net.online = true;
    await h.outbox.flush();
    await settle();
    expect(h.server.calls.map((c) => c.what + (c.seq !== undefined ? `:${c.seq}` : ""))).toEqual([
      "page.create",
      "meeting.create",
      "audio.upload:0",
      "audio.upload:1",
      "audio.upload:2",
      "meeting.stop",
    ]);
    // The keys made at enqueue (and the chunks' own, from the recorder) are the ones sent.
    expect(h.server.calls.map((c) => c.key)).toEqual(stored.map((e) => e.idempotencyKey));
    expect(h.server.calls.slice(2, 5).map((c) => c.key)).toEqual(keys);
    expect(h.server.calls[1]!.body).toEqual({ id: meetingId, pageId });
    // KV-5: for the notes that write themselves.
    expect(h.server.calls[5]!.body).toEqual({ day: "2026-12-24", names: ["Ana"] });
    expect(h.server.calls[2]!.bytes).toEqual([...new Uint8Array(chunkOf(meetingId, 0).bytes)]);
    expect(h.server.calls[2]!.body).toEqual({ durationMs: 30_000, contentType: "audio/webm" });
    // Every chunk was deleted from the device once the server had it.
    expect(await h.audio.usage()).toEqual({ count: 0, bytes: 0, durationMs: 0 });
    expect(await h.store.list()).toEqual([]);
    expect(h.refused).toEqual([]);
  });

  test("a chunk stays on the device until a 2xx, and a retry after a lost answer sends the same key", async () => {
    const h = harness(true);
    const { pageId, meetingId } = await makeOffline(h);
    await h.outbox.flush();
    let lost = 0;
    h.server.respond = (c) => {
      // The server got it, the answer was lost: the device keeps the bytes.
      if (c.what === "audio.upload" && lost++ === 0) return networkError();
      return undefined;
    };
    const key = await recordOffline(h, meetingId, pageId, 0);
    await settle();
    expect(await h.audio.get(meetingId, 0)).not.toBeNull();
    expect(h.outbox.currentState.networkError).toBe(true);
    await h.clock.advance(1000);
    const uploads = h.server.calls.filter((c) => c.what === "audio.upload");
    expect(uploads.map((c) => c.key)).toEqual([key, key]);
    expect(await h.audio.get(meetingId, 0)).toBeNull();
  });

  test("a meeting create waits for its page; callers can wait for it like a page's", async () => {
    const h = harness(false);
    const { meetingId } = await makeOffline(h);
    expect(h.outbox.isPendingCreate(meetingId)).toBe(true);
    expect(h.outbox.hasPendingMeetingOps(meetingId)).toBe(true);
    await expect(h.outbox.whenCreated(meetingId, { failOffline: true })).rejects.toBeInstanceOf(TypeError);
    h.net.online = true;
    const created = h.outbox.whenCreated(meetingId);
    await h.outbox.flush();
    await expect(created).resolves.toBeUndefined();
    expect(h.outbox.isPendingCreate(meetingId)).toBe(false);
  });

  test("only a client meeting id may be enqueued for a create", async () => {
    const h = harness(false);
    await expect(h.outbox.enqueue({ kind: "meeting.create", id: `mtg_${"a".repeat(32)}`, pageId: newClientPageId() })).rejects.toThrow();
    for (let i = 0; i < 20; i++) expect(isClientMeetingId(newClientMeetingId())).toBe(true);
  });
});

// --- Refusals ---------------------------------------------------------------------------

describe("a refused meeting op", () => {
  test("a chunk refused because access was lost drops the meeting's later ops, their bytes, says so once, and is never retried", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    for (const seq of [0, 1, 2]) await recordOffline(h, meetingId, pageId, seq);
    await h.outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId }, { label: "Weekly" });
    await h.outbox.enqueue({ kind: "meeting.enhance", id: meetingId, pageId }, { label: "Weekly" });
    const other = newClientPageId();
    await h.outbox.enqueue({ kind: "page.create", id: other, parentId: null, title: "Other" });

    h.server.respond = (c) => (c.what === "audio.upload" ? httpError(404, "not_found") : undefined);
    h.net.online = true;
    await h.outbox.flush();
    await settle();

    expect(h.refused).toHaveLength(1);
    const { failed, dropped, error } = h.refused[0]!;
    expect(failed.op).toMatchObject({ kind: "audio.upload", seq: 0 });
    expect(dropped.map((d) => d.op.kind)).toEqual(["audio.upload", "audio.upload", "meeting.stop", "meeting.enhance"]);
    expect(meetingRefusalMessage(failed, dropped, error)).toBe(
      "Part of the recording of 'Meeting' couldn't be uploaded or 2 parts after it and 2 changes",
    );
    // Sent once, as this person; never again.
    expect(h.server.calls.filter((c) => c.what === "audio.upload")).toHaveLength(1);
    // The other page's create was not held back.
    expect(h.server.calls.at(-1)).toMatchObject({ what: "page.create", id: other });
    expect(await h.audio.usage()).toEqual({ count: 0, bytes: 0, durationMs: 0 });
    expect(await h.store.list()).toEqual([]);
  });

  test("KW-2: a recording someone in the meeting stopped says so once, however many parts went with it", () => {
    const meetingId = newClientMeetingId();
    const pageId = newClientPageId();
    const e = (seq: number, op: OutboxOp): OutboxEntry => ({ seq, op, idempotencyKey: `k${seq}`, createdAt: 0, attempts: 0, lastError: null, context: { label: "Weekly" } });
    const chunk = (seq: number) => e(seq, { kind: "audio.upload", id: meetingId, pageId, seq, durationMs: 1, contentType: "audio/webm" });
    const error = httpError(409, "recording_stopped", { state: "ready" });
    const heard: string[] = [];
    const off = onRecordingRefused((r) => heard.push(`${r.meetingId === meetingId} ${r.refusal.by}`));
    emitRecordingRefused(meetingId, { by: "participant" });
    off();
    emitRecordingRefused(meetingId, { by: "participant" });
    expect(heard).toEqual(["true participant"]);
    expect(classifyEntryError(chunk(1), error, 1)).toMatchObject({ kind: "refused" });
    expect(meetingRefusalMessage(chunk(1), dependentsOf(chunk(1), [chunk(2), chunk(3)], 409), error)).toBe(
      "Someone in the meeting stopped the recording of 'Weekly'. What hadn't been sent wasn't kept",
    );
  });

  test("KW-3: a confirmation made offline goes ahead of the recording, and is a meeting's op", () => {
    const meetingId = newClientMeetingId();
    const op = { kind: "meeting.confirm" as const, id: meetingId, pageId: newClientPageId(), ruleId: "rul_1", version: "v" };
    const entry: OutboxEntry = { seq: 1, op, idempotencyKey: "k", createdAt: 0, attempts: 0, lastError: null, context: {} };
    const sent: unknown[][] = [];
    const meetings = { confirmRecording: (...args: unknown[]) => (sent.push(args), Promise.resolve({ rule: null })) } as unknown as OutboxMeetingsClient;
    void sendOp({ pages: {} as OutboxPagesClient, meetings }, "org_1", entry);
    expect(sent).toEqual([["org_1", meetingId, { ruleId: "rul_1", version: "v" }, { idempotencyKey: "k" }]]);
    // With its meeting refused, it goes too.
    expect(dependentsOf({ ...entry, seq: 0, op: { kind: "meeting.create", id: meetingId, pageId: op.pageId } }, [entry], 409)).toEqual([entry]);
  });

  test("a chunk refused with 409 takes the later chunks, not Stop; a 422 only itself", () => {
    const meetingId = newClientMeetingId();
    const pageId = newClientPageId();
    const e = (seq: number, op: OutboxOp): OutboxEntry => ({ seq, op, idempotencyKey: `k${seq}`, createdAt: 0, attempts: 0, lastError: null, context: {} });
    const chunk = (seq: number) => e(seq, { kind: "audio.upload", id: meetingId, pageId, seq, durationMs: 1, contentType: "audio/webm" });
    const later = [chunk(2), chunk(3), e(4, { kind: "meeting.stop", id: meetingId, pageId }), e(5, { kind: "page.update", id: pageId, title: "x" })];
    expect(dependentsOf(chunk(1), later, 409).map((d) => d.seq)).toEqual([2, 3]);
    expect(dependentsOf(chunk(1), later, 422)).toEqual([]);
    expect(dependentsOf(chunk(1), later, 410)).toEqual([]);
    // A refused meeting create takes all of the meeting, not its page.
    expect(dependentsOf(e(1, { kind: "meeting.create", id: meetingId, pageId }), later, 409).map((d) => d.seq)).toEqual([2, 3, 4]);
    // A refused page create takes the meeting made on it.
    const pageCreate = e(0, { kind: "page.create", id: pageId, parentId: null, title: "M" });
    expect(dependentsOf(pageCreate, [e(1, { kind: "meeting.create", id: meetingId, pageId }), ...later], 422).map((d) => d.seq)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  test("a refused meeting create leaves its page; the bytes of its chunks go", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await recordOffline(h, meetingId, pageId, 0);
    h.server.respond = (c) => (c.what === "meeting.create" ? httpError(409, "conflict") : undefined);
    h.net.online = true;
    await h.outbox.flush();
    expect(h.server.calls.map((c) => c.what)).toEqual(["page.create", "meeting.create"]);
    expect(h.refused[0]!.dropped.map((d) => d.op.kind)).toEqual(["audio.upload"]);
    expect(meetingRefusalMessage(h.refused[0]!.failed, h.refused[0]!.dropped, h.refused[0]!.error)).toBe(
      "Couldn't make 'Meeting' a meeting. Its notes are kept as a page or 1 part after it",
    );
    expect(await h.audio.get(meetingId, 0)).toBeNull();
  });

  test("a 401 stops sending and drops nothing: the chunk waits for the same person", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await recordOffline(h, meetingId, pageId, 0);
    h.server.respond = (c) => (c.what === "audio.upload" ? httpError(401, "unauthenticated") : undefined);
    h.net.online = true;
    await h.outbox.flush();
    expect(h.outbox.currentState.blocked).toBe(true);
    expect(h.refused).toEqual([]);
    expect(await h.audio.get(meetingId, 0)).not.toBeNull();
    expect((await h.store.list()).map((e) => e.op.kind)).toEqual(["audio.upload"]);
  });

  test("a chunk whose bytes the browser evicted is dropped with its own message", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await recordOffline(h, meetingId, pageId, 0);
    await h.audio.remove(meetingId, 0);
    h.net.online = true;
    await h.outbox.flush();
    expect(h.refused).toHaveLength(1);
    expect(meetingRefusalMessage(h.refused[0]!.failed, h.refused[0]!.dropped, h.refused[0]!.error)).toBe(
      "Part of the recording of 'Meeting' was lost on this device",
    );
    expect(h.server.calls.map((c) => c.what)).toEqual(["page.create", "meeting.create"]);
  });
});

// --- Enhance ----------------------------------------------------------------------------

describe("Enhance queued offline", () => {
  test("503 llm_not_configured is a refusal said once, and the ops after it go", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await h.outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId });
    await h.outbox.enqueue({ kind: "meeting.enhance", id: meetingId, pageId, templateId: "builtin:general" });
    const other = newClientPageId();
    await h.outbox.enqueue({ kind: "page.create", id: other, parentId: null, title: "After" });
    h.server.respond = (c) => (c.what === "meeting.enhance" ? httpError(503, "llm_not_configured") : undefined);
    h.net.online = true;
    await h.outbox.flush();
    expect(h.server.calls.map((c) => c.what)).toEqual(["page.create", "meeting.create", "meeting.stop", "meeting.enhance", "page.create"]);
    expect(h.server.calls[3]!.body).toEqual({ templateId: "builtin:general" });
    expect(h.refused).toHaveLength(1);
    expect(meetingRefusalMessage(h.refused[0]!.failed, h.refused[0]!.dropped, h.refused[0]!.error)).toBe(
      "Enhance isn't set up for this workspace yet.",
    );
    expect(await h.store.list()).toEqual([]);
    // Not retried later either.
    await h.clock.advance(60_000);
    expect(h.server.calls.filter((c) => c.what === "meeting.enhance")).toHaveLength(1);
  });

  test("an Enhance that finds the transcript not ready waits, and other pages' ops go meanwhile", async () => {
    const h = harness(true);
    const meetingId = newClientMeetingId();
    const pageId = newClientPageId();
    let transcribing = true;
    h.server.respond = (c) =>
      c.what === "meeting.enhance" && transcribing ? httpError(409, "conflict", { state: "transcribing" }) : undefined;
    await h.outbox.enqueue({ kind: "meeting.enhance", id: meetingId, pageId });
    await settle();
    const other = newClientPageId();
    await h.outbox.enqueue({ kind: "page.create", id: other, parentId: null, title: "Meanwhile" });
    await settle();
    expect(h.server.calls.map((c) => c.what)).toEqual(["meeting.enhance", "page.create"]);
    expect(h.refused).toEqual([]);
    const [waiting] = await h.store.list();
    expect(waiting!.notBefore).toBe(h.clock.now + ENHANCE_WAIT_MS);
    transcribing = false;
    await h.clock.advance(ENHANCE_WAIT_MS);
    expect(h.server.calls.map((c) => c.what)).toEqual(["meeting.enhance", "page.create", "meeting.enhance"]);
    // A new key for the next try: the edge keeps a 4xx under the old one for
    // 24 h and would answer the same 409 again.
    expect(h.server.calls[0]!.key).not.toBe(h.server.calls[2]!.key);
    expect(await h.store.list()).toEqual([]);
  });

  test("the rules: what waits, what is refused", () => {
    const meetingId = newClientMeetingId();
    const pageId = newClientPageId();
    const entry: OutboxEntry = {
      seq: 1,
      op: { kind: "meeting.enhance", id: meetingId, pageId },
      idempotencyKey: "k",
      createdAt: 0,
      attempts: 0,
      lastError: null,
      context: {},
    };
    expect(classifyEntryError(entry, httpError(503, "llm_not_configured"), 1)).toMatchObject({ kind: "refused", code: "llm_not_configured" });
    expect(classifyEntryError(entry, httpError(502, "enhance_failed"), 1)).toMatchObject({ kind: "refused" });
    expect(classifyEntryError(entry, httpError(409, "conflict", { state: "recording" }), 1)).toEqual({ kind: "later", ms: ENHANCE_WAIT_MS });
    expect(classifyEntryError(entry, httpError(409, "conflict", { state: "transcribing" }), 241)).toMatchObject({
      kind: "refused",
      code: "transcript_not_ready",
    });
    expect(classifyEntryError(entry, httpError(409, "conflict", { state: "failed" }), 1)).toMatchObject({ kind: "refused" });
    expect(classifyEntryError(entry, networkError(), 1)).toMatchObject({ kind: "retry", network: true });
    // A Stop's 503 is an outage, as for any op.
    expect(classifyEntryError({ ...entry, op: { kind: "meeting.stop", id: meetingId, pageId } }, httpError(503, "internal_error"), 1)).toMatchObject({
      kind: "retry",
    });
    // A waiting Enhance holds back its meeting and page, not others.
    const e = (seq: number, op: OutboxOp, notBefore?: number): OutboxEntry => ({ ...entry, seq, op, ...(notBefore ? { notBefore } : {}) });
    const list = [
      e(1, { kind: "meeting.enhance", id: meetingId, pageId }, 100),
      e(2, { kind: "page.update", id: pageId, title: "x" }),
      e(3, { kind: "page.update", id: newClientPageId(), title: "y" }),
    ];
    expect(nextReady(list, 50)).toBe(2);
    expect(nextReady(list.slice(0, 2), 50)).toBe(-1);
    expect(nextReady(list, 100)).toBe(0);
  });
});

// --- The audio store -----------------------------------------------------------------------

describe("the audio store", () => {
  test("is bounded: 500 MB or 6 hours, and says so", async () => {
    expect(AUDIO_CAP_BYTES).toBe(500 * 1024 * 1024);
    expect(AUDIO_CAP_MS).toBe(6 * 3600 * 1000);
    expect(hasRoomFor({ count: 0, bytes: 0, durationMs: AUDIO_CAP_MS - 30_000 }, { bytes: 1, durationMs: 30_000 })).toBe(true);
    expect(hasRoomFor({ count: 0, bytes: 0, durationMs: AUDIO_CAP_MS - 29_999 }, { bytes: 1, durationMs: 30_000 })).toBe(false);
    expect(hasRoomFor({ count: 0, bytes: AUDIO_CAP_BYTES, durationMs: 0 }, { bytes: 1, durationMs: 1 })).toBe(false);

    const store = idbAudioStore(freshNames().audio);
    const caps = { bytes: 20, ms: 90_000 };
    await keepChunk(store, chunkOf("mtg_a", 0, 8), caps);
    await keepChunk(store, chunkOf("mtg_a", 1, 8), caps);
    await expect(keepChunk(store, chunkOf("mtg_a", 2, 8), caps)).rejects.toBeInstanceOf(AudioStoreFullError);
    await expect(keepChunk(store, chunkOf("mtg_a", 2, 1, 60_000), caps)).rejects.toMatchObject({ code: "device_full" });
    expect(await store.usage()).toEqual({ count: 2, bytes: 16, durationMs: 60_000 });
    // A chunk sent frees its room.
    await store.remove("mtg_a", 0);
    await keepChunk(store, chunkOf("mtg_a", 2, 8), caps);
    expect((await store.list()).map((m) => m.seq).sort()).toEqual([1, 2]);
  });

  test("sweeps old chunks no op will send, and keeps young ones (a recording between its two writes)", async () => {
    const store = new MemoryAudioStore();
    await store.put({ ...chunkOf("mtg_a", 0), createdAt: 0 });
    await store.put({ ...chunkOf("mtg_a", 1), createdAt: 0 });
    await store.put({ ...chunkOf("mtg_a", 2), createdAt: ORPHAN_AGE_MS });
    const swept = await sweepOrphans(store, [{ meetingId: "mtg_a", seq: 1 }], ORPHAN_AGE_MS + 1);
    expect(swept).toBe(1);
    expect((await store.list()).map((m) => m.seq).sort()).toEqual([1, 2]);
  });

  test("is opened only through the registry, and never once sign-out has halted local data", async () => {
    const name = audioDbName(USR, `${ORG}-halt`);
    const store = idbAudioStore(name);
    await store.put(chunkOf("mtg_a", 0));
    expect(JSON.parse(storage.getItem(`keeper:${USR}:databases`) ?? "[]")).toContain(name);
    haltLocalData();
    await expect(store.put(chunkOf("mtg_a", 1))).rejects.toThrow(/halted/);
    await expect(store.usage()).rejects.toThrow(/halted/);
  });

  test("sign-out's wipe deletes it with the rest, also where indexedDB.databases() is missing", async () => {
    const user = "usr_00000000000000000000000000000077";
    const name = audioDbName(user, ORG);
    await idbAudioStore(name).put(chunkOf("mtg_a", 0));
    expect((await indexedDB.databases()).map((d) => d.name)).toContain(name);
    const noList = {
      open: indexedDB.open.bind(indexedDB),
      deleteDatabase: indexedDB.deleteDatabase.bind(indexedDB),
      cmp: indexedDB.cmp.bind(indexedDB),
    } as unknown as IDBFactory;
    await wipeLocalData(user, storage, "keeper.next", { idb: noList, caches: null });
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain(name);
    expect(storage.getItem(`keeper:${user}:databases`)).toBeNull();
  });
});

// --- What the app shows ------------------------------------------------------------------

describe("the meeting on this device", () => {
  const meetingId = newClientMeetingId();
  const pageId = newClientPageId();
  const e = (seq: number, op: OutboxOp, label = "Meeting 2026-12-16"): OutboxEntry => ({
    seq,
    op,
    idempotencyKey: `k${seq}`,
    createdAt: Date.parse("2026-12-16T09:00:00.000Z"),
    attempts: 0,
    lastError: null,
    context: { label },
  });
  const create = e(1, { kind: "meeting.create", id: meetingId, pageId });
  const chunk = (seq: number) => e(10 + seq, { kind: "audio.upload", id: meetingId, pageId, seq, durationMs: 30_000, contentType: "audio/webm" });
  const stop = e(20, { kind: "meeting.stop", id: meetingId, pageId });

  test("a meeting made here is shown from its op until the server has it, with what waits laid over", () => {
    expect(overlayMeeting(null, [], pageId)).toBeNull();
    expect(overlayMeeting(null, [create], pageId, USR)).toMatchObject({
      id: meetingId,
      pageId,
      title: "Meeting 2026-12-16",
      state: "idle",
      createdBy: USR,
      calendarEvent: null,
      createdAt: "2026-12-16T09:00:00.000Z",
    });
    expect(overlayMeeting(null, [create, chunk(0)], pageId)?.state).toBe("recording");
    expect(overlayMeeting(null, [create, chunk(0), chunk(1), stop], pageId)?.state).toBe("transcribing");
    // The server's word, with what still waits over it.
    expect(overlayMeeting(meetingOf(meetingId, pageId, "recording"), [stop], pageId)?.state).toBe("transcribing");
    expect(overlayMeeting(meetingOf(meetingId, pageId, "ready"), [stop], pageId)?.state).toBe("ready");
    expect(overlayMeeting(meetingOf(meetingId, pageId, "idle"), [], pageId)?.state).toBe("idle");
    // Another page's ops say nothing about this one.
    expect(overlayMeeting(null, [create], newClientPageId())).toBeNull();
  });

  test("a resumed recording goes on past the chunks still waiting here", () => {
    expect(maxPendingSeq([create, chunk(0), chunk(3), chunk(1)], meetingId)).toBe(3);
    expect(maxPendingSeq([create], meetingId)).toBe(-1);
    expect(hasPendingEnhance([create, stop], meetingId)).toBe(false);
    expect(hasPendingEnhance([e(30, { kind: "meeting.enhance", id: meetingId, pageId })], meetingId)).toBe(true);
  });

  test("chunks go to the device offline, before the meeting exists, and for the rest of a recording once one has", () => {
    expect(deferRecording({ online: true, meetingPending: false, latched: false })).toBe(false);
    expect(deferRecording({ online: false, meetingPending: false, latched: false })).toBe(true);
    expect(deferRecording({ online: true, meetingPending: true, latched: false })).toBe(true);
    expect(deferRecording({ online: true, meetingPending: false, latched: true })).toBe(true);
    expect(isNetworkError(networkError())).toBe(true);
    expect(isNetworkError(httpError(503, "internal_error"))).toBe(false);
    expect(isNetworkError(httpError(409, "conflict"))).toBe(false);
    expect(isNetworkError(new AudioStoreFullError())).toBe(false);
  });

  test("Enhance may be pressed behind a Stop that waits here", () => {
    expect(canEnhance("transcribing", false)).toBe(false);
    expect(canEnhance("transcribing", false, true)).toBe(true);
    expect(canEnhance("recording", true, true)).toBe(false);
  });

  test("the default title is what meetings-worker would give it", () => {
    expect(defaultMeetingTitle(new Date("2026-12-16T23:59:00.000Z"))).toBe("Meeting 2026-12-16");
  });
});

// --- The upload queue's "saved" -------------------------------------------------------------

describe("the upload queue", () => {
  test("a chunk kept on the device is settled as saved, not uploaded, and does not hold Stop", async () => {
    const q = new UploadQueue(async (seq) => (seq === 1 ? "saved" : undefined));
    q.add(0, { body: new Blob(["a"]), durationMs: 1, contentType: "audio/webm" });
    q.add(1, { body: new Blob(["b"]), durationMs: 1, contentType: "audio/webm" });
    await expect(q.drain()).resolves.toEqual({ uploaded: 1, saved: 1, failed: 0 });
    expect(q.chunks.map((c) => c.status)).toEqual(["uploaded", "saved"]);
  });

  test("a full device fails the chunk at once, without retries", async () => {
    let calls = 0;
    const q = new UploadQueue(async () => {
      calls++;
      throw new AudioStoreFullError();
    });
    q.add(0, { body: new Blob(["a"]), durationMs: 1, contentType: "audio/webm" });
    await expect(q.drain()).resolves.toEqual({ uploaded: 0, saved: 0, failed: 1 });
    expect(calls).toBe(1);
    expect(q.chunks[0]!.error).toBe("device_full");
  });
});

// --- The live socket offline -----------------------------------------------------------------

describe("the live socket offline", () => {
  class FakeSocket implements SocketLike {
    binaryType = "";
    readyState = 0;
    sent: Array<string | ArrayBuffer> = [];
    onopen: ((e: unknown) => void) | null = null;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onclose: ((e: { code: number; reason: string }) => void) | null = null;
    onerror: ((e: unknown) => void) | null = null;
    send(d: string | ArrayBuffer): void {
      this.sent.push(d);
    }
    close(): void {
      this.readyState = 3;
    }
  }

  test("is not tried while offline, retries nothing, and says the recording will fill the transcript", () => {
    const sockets: FakeSocket[] = [];
    const timers = new FakeClock();
    const states: string[] = [];
    const net = { online: false };
    const live = new LiveSocket({
      url: "wss://x",
      token: "t",
      role: "writer",
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      timers,
      online: () => net.online,
      onState: (s, r) => states.push(`${s}:${r}`),
    });
    live.open();
    expect(sockets).toHaveLength(0);
    expect(live.state).toBe("offline");
    expect(live.offlineReason).toBe("no_network");
    expect(liveStatusLine({ status: "offline", offlineReason: "no_network", role: "writer" })?.text).toMatch(
      /still recording; the transcript will be filled from the recording/,
    );
    // Back online: one fresh try, which goes live and says where the clock is.
    net.online = true;
    live.send(new ArrayBuffer(3200)); // 100 ms while offline, kept in the buffer
    live.wake();
    expect(sockets).toHaveLength(1);
    sockets[0]!.readyState = 1;
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "ready", role: "writer", clockMs: 0, sessionId: "s" }) });
    expect(live.state).toBe("live");
    expect(states).toEqual(["offline:no_network", "connecting:null", "live:null"]);
  });

  test("a live socket that drops while offline gives up at once, then reconnects with resume when woken", () => {
    const sockets: FakeSocket[] = [];
    const timers = new FakeClock();
    const net = { online: true };
    const live = new LiveSocket({
      url: "wss://x",
      token: "t",
      role: "writer",
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      timers,
      online: () => net.online,
    });
    live.open();
    sockets[0]!.readyState = 1;
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "ready", role: "writer", clockMs: 0, sessionId: "s" }) });
    live.send(new ArrayBuffer(32_000)); // 1 s, sent
    net.online = false;
    sockets[0]!.onclose?.({ code: 1006, reason: "" });
    expect(live.state).toBe("offline");
    expect(live.offlineReason).toBe("no_network");
    // No retry timer: no storm while offline.
    for (let i = 0; i < 20; i++) live.send(new ArrayBuffer(32_000)); // 20 s offline; the last 10 s kept
    expect(sockets).toHaveLength(1);
    // wake() does nothing while still offline.
    live.wake();
    expect(sockets).toHaveLength(1);
    net.online = true;
    live.wake();
    expect(sockets).toHaveLength(2);
    sockets[1]!.readyState = 1;
    sockets[1]!.onmessage?.({ data: JSON.stringify({ type: "ready", role: "writer", clockMs: 1000, sessionId: "s" }) });
    expect(live.state).toBe("live");
    // The first frame kept is at 11 s: the server's clock skips the 10 s lost.
    expect(sockets[1]!.sent[0]).toBe(JSON.stringify({ type: "resume", offsetMs: 11_000 }));
    expect(sockets[1]!.sent).toHaveLength(11);
  });
});

// --- KG-12: chunks transcribed on the device -------------------------------------------

describe("device transcripts in the outbox (KG-12)", () => {
  const segments = [{ startMs: 0, endMs: 900, text: "Hello" }];

  /** What the recording hook does with a chunk the desktop app transcribed, offline. */
  async function transcribedOffline(h: Harness, meetingId: string, pageId: string, seq: number): Promise<string> {
    const key = deviceTranscriptKey(meetingId, "n0", seq);
    await h.outbox.enqueue(deviceTranscriptOp(meetingId, pageId, seq, 30_000, segments), { label: "Meeting" }, { idempotencyKey: key });
    return key;
  }

  test("replay in order with their keys, carry the segments, and keep no audio on the device", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    const k0 = await transcribedOffline(h, meetingId, pageId, 0);
    // A chunk the device could not transcribe goes as audio, in its place.
    const k1 = await recordOffline(h, meetingId, pageId, 1);
    const k2 = await transcribedOffline(h, meetingId, pageId, 2);
    await h.outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId }, { label: "Meeting" });
    expect((await h.audio.usage()).count).toBe(1);

    h.net.online = true;
    await h.outbox.flush();
    await settle();
    expect(h.server.calls.map((c) => c.what + (c.seq !== undefined ? `:${c.seq}` : ""))).toEqual([
      "page.create",
      "meeting.create",
      "transcript.device:0",
      "audio.upload:1",
      "transcript.device:2",
      "meeting.stop",
    ]);
    expect(h.server.calls.filter((c) => c.seq !== undefined).map((c) => c.key)).toEqual([k0, k1, k2]);
    expect(h.server.calls[2]!.body).toEqual({ durationMs: 30_000, segments });
    expect(await h.store.list()).toEqual([]);
    expect(await h.audio.usage()).toEqual({ count: 0, bytes: 0, durationMs: 0 });
    expect(h.refused).toEqual([]);
  });

  test("count as the meeting's chunks: it reads as recording, and its next seq follows them", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await transcribedOffline(h, meetingId, pageId, 4);
    expect(maxPendingSeq(h.outbox.waiting, meetingId)).toBe(4);
    const shown = overlayMeeting(meetingOf(meetingId, pageId, "idle"), h.outbox.waiting, pageId);
    expect(shown?.state).toBe("recording");
  });

  test("a 409 (the meeting stopped taking chunks) drops the later chunks of either kind, not Stop", async () => {
    const h = harness(false);
    const { pageId, meetingId } = await makeOffline(h);
    await transcribedOffline(h, meetingId, pageId, 0);
    await recordOffline(h, meetingId, pageId, 1);
    await transcribedOffline(h, meetingId, pageId, 2);
    await h.outbox.enqueue({ kind: "meeting.stop", id: meetingId, pageId }, { label: "Meeting" });
    h.server.respond = (c) => (c.what === "transcript.device" && c.seq === 0 ? httpError(409, "conflict") : undefined);
    h.net.online = true;
    await h.outbox.flush();
    await settle();
    expect(h.refused).toHaveLength(1);
    expect(h.refused[0]!.dropped.map((e) => e.op.kind)).toEqual(["audio.upload", "transcript.device"]);
    expect(h.server.calls.map((c) => c.what)).toEqual(["page.create", "meeting.create", "transcript.device", "meeting.stop"]);
    expect(meetingRefusalMessage(h.refused[0]!.failed, h.refused[0]!.dropped)).toBe(
      "Part of the transcript of 'Meeting' couldn't be saved or 2 parts after it",
    );
  });
});
