// keeper-meetings KG-32: the list of meetings under the week.

import type { PublicMeeting } from "@saas/contracts/meetings";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/query-core";
import {
  dayAndTime,
  groupByMonth,
  insertMeeting,
  listNotice,
  matchTitles,
  parseMeetingsShow,
  rowState,
  withDevice,
  type MeetingPages,
} from "@web-console-next/lib/meetings/all-meetings";
import { KEPT_PAGES, landedSince, leaveMeetingList, settleMeetingLists, type LandedMeeting } from "@web-console-next/lib/meetings/all-meetings-cache";
import { qk } from "@web-console-next/lib/query-keys";
import type { OutboxContext, OutboxEntry, OutboxOp } from "@web-console-next/lib/outbox";

// Local times: the months are the reader's.
const at = (month: number, day: number, hour = 9) => new Date(2026, month - 1, day, hour).toISOString();

function meeting(id: string, extra: Partial<PublicMeeting> = {}): PublicMeeting {
  return {
    id: `mtg_${id}`,
    pageId: `pg_${id}`,
    title: id,
    state: "ready",
    templateId: null,
    startedAt: null,
    endedAt: null,
    language: null,
    createdBy: "usr_1",
    calendarEvent: null,
    notesAt: at(12, 1),
    createdAt: at(12, 1),
    updatedAt: at(12, 1),
    ...extra,
  };
}

let seq = 0;
const entry = (op: OutboxOp, context: OutboxContext = {}): OutboxEntry => ({
  seq: (seq += 1),
  op,
  idempotencyKey: `k${seq}`,
  createdAt: new Date(at(12, 20)).getTime(),
  attempts: 0,
  lastError: null,
  context,
});
const ids = (list: PublicMeeting[]) => list.map((m) => m.id);

describe("the list with what waits on this device", () => {
  it("has a meeting made here at once, as the member's own, and once only when the server has it too", () => {
    const made = [entry({ kind: "page.create", id: "pg_new", parentId: null, title: "Stand-up" }), entry({ kind: "meeting.create", id: "mtg_new", pageId: "pg_new" }, { label: "Stand-up" })];
    const list = withDevice([meeting("a")], made, "usr_1");
    expect(ids(list)).toEqual(["mtg_a", "mtg_new"]);
    expect(list[1]).toMatchObject({ title: "Stand-up", createdBy: "usr_1", state: "idle", pageId: "pg_new" });
    expect(ids(withDevice([meeting("new"), meeting("a")], made, "usr_1"))).toEqual(["mtg_new", "mtg_a"]);
  });

  it("follows a rename, a move to the trash and back, and a Stop, in their order", () => {
    const list = [meeting("a", { state: "recording", notesAt: null }), meeting("b")];
    expect(withDevice(list, [entry({ kind: "page.update", id: "pg_a", title: "Renamed" }), entry({ kind: "meeting.stop", id: "mtg_a", pageId: "pg_a" })], null)[0]).toMatchObject({
      title: "Renamed",
      state: "transcribing",
    });
    const trash = entry({ kind: "page.trash", id: "pg_b" });
    expect(ids(withDevice(list, [trash], null))).toEqual(["mtg_a"]);
    expect(ids(withDevice(list, [trash, entry({ kind: "page.restore", id: "pg_b" })], null))).toEqual(["mtg_a", "mtg_b"]);
  });

  it("leaves out one made here and moved to the trash before it was sent", () => {
    const ops = [entry({ kind: "meeting.create", id: "mtg_new", pageId: "pg_new" }, { label: "x" }), entry({ kind: "page.trash", id: "pg_new" })];
    expect(withDevice([], ops, "usr_1")).toEqual([]);
  });

  it("shows a meeting once when two answers both hold it", () => {
    expect(ids(withDevice([meeting("a"), meeting("a")], [], null))).toEqual(["mtg_a"]);
  });

  it("keeps a meeting the server just made until the list is asked for again", () => {
    const data = { pages: [{ meetings: [meeting("a")], nextCursor: "c" }, { meetings: [meeting("b")], nextCursor: null }], pageParams: [null, "c"] };
    const next = insertMeeting(data, meeting("new"));
    expect(next.pages.map((p) => ids(p.meetings))).toEqual([["mtg_new", "mtg_a"], ["mtg_b"]]);
    expect(next.pages[0]!.nextCursor).toBe("c");
    expect(insertMeeting(data, meeting("b"))).toBe(data);
  });
});

describe("the cached lists when an op lands", () => {
  const ORG = "org_1";
  const key = qk.allMeetings(ORG, "mine");
  const seeded = (...meetings: PublicMeeting[]) => {
    const qc = new QueryClient();
    qc.setQueryData<MeetingPages>(key, { pages: [{ meetings, nextCursor: null }], pageParams: [null] });
    return qc;
  };
  const listed = (qc: QueryClient) => qc.getQueryData<MeetingPages>(key)!.pages.flatMap((p) => p.meetings);
  const project = { pageId: "pg_project", title: "Project" };

  it("do not go back to what they were", () => {
    const qc = seeded(meeting("a", { state: "recording", filedUnder: project }), meeting("b"));
    settleMeetingLists(qc, ORG, { kind: "page.update", id: "pg_b", title: "Renamed" }, {});
    settleMeetingLists(qc, ORG, { kind: "page.update", id: "pg_project", title: "New name" }, {});
    settleMeetingLists(qc, ORG, { kind: "meeting.stop", id: "mtg_a", pageId: "pg_a" }, { meeting: meeting("a", { state: "transcribing" }) });
    settleMeetingLists(qc, ORG, { kind: "meeting.create", id: "mtg_c", pageId: "pg_c" }, { meeting: meeting("c") });
    expect(listed(qc)).toMatchObject([{ id: "mtg_c" }, { id: "mtg_a", state: "transcribing", filedUnder: { title: "New name" } }, { id: "mtg_b", title: "Renamed" }]);
    settleMeetingLists(qc, ORG, { kind: "page.trash", id: "pg_b" }, {});
    // A page takes what is under it to the trash.
    settleMeetingLists(qc, ORG, { kind: "page.trash", id: "pg_project" }, {});
    expect(ids(listed(qc))).toEqual(["mtg_c"]);
    qc.clear();
  });

  it("a first answer asked for before a meeting landed does not lose it", async () => {
    const qc = new QueryClient();
    const server: PublicMeeting[] = [];
    let asked = 0;
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: key,
      queryFn: async () => {
        asked += 1;
        const meetings = [...server];
        await new Promise((r) => setTimeout(r, 20));
        return { meetings, nextCursor: null };
      },
      initialPageParam: null as string | null,
      getNextPageParam: () => null,
    });
    const stop = observer.subscribe(() => undefined);
    await new Promise((r) => setTimeout(r, 5));
    server.push(meeting("new"));
    settleMeetingLists(qc, ORG, { kind: "meeting.create", id: "mtg_new", pageId: "pg_new" }, { meeting: meeting("new") });
    await new Promise((r) => setTimeout(r, 60));
    expect([asked, ids(listed(qc))]).toEqual([2, ["mtg_new"]]);
    stop();
    qc.clear();
  });

  it("shows a meeting that landed before any list did, until one asked for since has answered", () => {
    const qc = new QueryClient();
    settleMeetingLists(qc, ORG, { kind: "meeting.create", id: "mtg_new", pageId: "pg_new" }, { meeting: meeting("new") });
    settleMeetingLists(qc, ORG, { kind: "page.update", id: "pg_new", title: "Renamed" }, {});
    const landed = () => qc.getQueryData<LandedMeeting[]>(qk.landedMeetings(ORG))!;
    expect(landedSince(landed(), 0)).toMatchObject([{ id: "mtg_new", title: "Renamed" }]);
    expect(landedSince(landed(), Date.now() + 1)).toEqual([]);
    settleMeetingLists(qc, ORG, { kind: "page.trash", id: "pg_new" }, {});
    expect(landedSince(landed(), 0)).toEqual([]);
    qc.clear();
  });

  it("the search's results follow a trash and a rename too", () => {
    const qc = new QueryClient();
    const found = qk.meetingSearch(ORG, "plan");
    qc.setQueryData(found, { results: ["a", "b"].map((id) => ({ page: { id: `pg_${id}`, title: id }, snippet: "", blockId: null })), nextCursor: null });
    settleMeetingLists(qc, ORG, { kind: "page.trash", id: "pg_a" }, {});
    settleMeetingLists(qc, ORG, { kind: "page.update", id: "pg_b", title: "Renamed" }, {});
    expect(qc.getQueryData(found)).toMatchObject({ results: [{ page: { id: "pg_b", title: "Renamed" } }] });
    expect(qc.getQueryData<{ results: unknown[] }>(found)!.results).toHaveLength(1);
    qc.clear();
  });

  it("a Load more on its way is not dropped when an op lands", async () => {
    const qc = new QueryClient();
    const observer = new InfiniteQueryObserver(qc, {
      queryKey: key,
      queryFn: async ({ pageParam }) => {
        await new Promise((r) => setTimeout(r, 15));
        return pageParam ? { meetings: [meeting("old")], nextCursor: null } : { meetings: [meeting("a")], nextCursor: "c" };
      },
      initialPageParam: null as string | null,
      getNextPageParam: (last: { nextCursor: string | null }) => last.nextCursor,
    });
    const stop = observer.subscribe(() => undefined);
    await new Promise((r) => setTimeout(r, 30));
    const more = observer.fetchNextPage();
    settleMeetingLists(qc, ORG, { kind: "page.move", id: "pg_a", parentId: null }, {});
    await more;
    expect(ids(listed(qc))).toEqual(["mtg_a", "mtg_old"]);
    await new Promise((r) => setTimeout(r, 60));
    expect(ids(listed(qc))).toEqual(["mtg_a", "mtg_old"]);
    stop();
    qc.clear();
  });

  describe("when the list is left", () => {
    const long = Array.from({ length: 9 }, (_, i) => ({ meetings: [meeting(`m${i}`)], nextCursor: `c${i}` }));
    const data = { pages: long, pageParams: [null, ...long.slice(1).map((p) => p.nextCursor)] };

    it("its first pages stay, with where to go on from", async () => {
      const qc = new QueryClient();
      qc.setQueryData<MeetingPages>(key, data, { updatedAt: 5 });
      await leaveMeetingList(qc, key);
      const kept = qc.getQueryData<MeetingPages>(key)!;
      expect([kept.pages.length, kept.pageParams.length, kept.pages.at(-1)!.nextCursor, qc.getQueryState(key)!.dataUpdatedAt]).toEqual([KEPT_PAGES, KEPT_PAGES, "c3", 5]);
      qc.clear();
    });

    it("nothing is taken from under a reader who is back on it", async () => {
      const qc = new QueryClient();
      qc.setQueryData<MeetingPages>(key, data);
      await leaveMeetingList(qc, key, () => true);
      expect(qc.getQueryData<MeetingPages>(key)!.pages).toHaveLength(9);
      await leaveMeetingList(qc, key, () => false);
      expect(qc.getQueryData<MeetingPages>(key)!.pages).toHaveLength(KEPT_PAGES);
      qc.clear();
    });

    it("one the server refused goes, and one that failed on the way stays as it was", async () => {
      for (const [status, left] of [[404, undefined], [503, 9]] as const) {
        const qc = new QueryClient();
        qc.setQueryData<MeetingPages>(key, data);
        await qc.prefetchQuery({ queryKey: key, queryFn: () => Promise.reject(Object.assign(new Error("no"), { status })), retry: false, staleTime: 0 });
        expect(qc.getQueryState(key)!.status).toBe("error");
        await leaveMeetingList(qc, key);
        expect([status, qc.getQueryData<MeetingPages>(key)?.pages.length, qc.getQueryState(key)?.status]).toEqual([status, left, left && "error"]);
        qc.clear();
      }
    });
  });
});

describe("the months", () => {
  it("go newest first, by when each happened, with no month twice", () => {
    const months = groupByMonth([
      meeting("jan", { createdAt: at(1, 5) }),
      // Made in November, recorded in January: the server lists it by when it was made.
      meeting("late", { createdAt: at(11, 28), startedAt: at(1, 8) }),
      meeting("dec", { createdAt: at(12, 2) }),
      meeting("dec-later", { createdAt: at(12, 9) }),
    ]);
    expect(months.map((m) => [m.label, ids(m.meetings)])).toEqual([
      ["December 2026", ["mtg_dec-later", "mtg_dec"]],
      ["January 2026", ["mtg_late", "mtg_jan"]],
    ]);
    expect(groupByMonth([])).toEqual([]);
  });

  it("names a row's day and time", () => {
    expect(dayAndTime(new Date(2026, 11, 16, 9, 5))).toBe("Wed 16, 09:05");
  });
});

describe("what the list says", () => {
  const asked = { online: true, loaded: true, failed: false, rows: 0, more: false };
  it("is 'no meetings' only when the server said so", () => {
    expect(listNotice(asked)).toBe("empty");
    expect(listNotice({ ...asked, rows: 3 })).toBeNull();
    // Every meeting loaded so far is in the trash on this device; older ones follow.
    expect(listNotice({ ...asked, more: true })).toBeNull();
    for (const s of [
      { ...asked, loaded: false },
      { ...asked, loaded: false, failed: true },
      { ...asked, loaded: true, failed: true },
      { ...asked, online: false },
      { ...asked, online: false, loaded: false },
      { ...asked, online: false, loaded: false, failed: true },
    ])
      expect(listNotice(s)).not.toBe("empty");
  });
  it("tells failed from offline, and rows from none", () => {
    expect(listNotice({ ...asked, loaded: false, failed: true })).toBe("failed");
    expect(listNotice({ ...asked, failed: true, rows: 2 })).toBe("stale");
    // The only row was made here: nothing was loaded, and it does not say so.
    expect(listNotice({ ...asked, loaded: false, failed: true, rows: 1 })).toBe("failed");
    expect(listNotice({ ...asked, loaded: false, online: false, rows: 1 })).toBe("offline-new");
    expect(listNotice({ ...asked, online: false, rows: 2 })).toBe("offline");
    expect(listNotice({ ...asked, online: false, loaded: false })).toBe("offline-empty");
    expect(listNotice({ ...asked, loaded: false })).toBe("loading");
  });
});

it("a row says what is missing, and nothing once its notes are there", () => {
  const state = (s: PublicMeeting["state"], notesAt: string | null = null) => rowState({ state: s, notesAt });
  expect([state("idle"), state("recording"), state("transcribing"), state("ready"), state("failed")]).toEqual(["Not recorded", "Recording now", "Transcribing", "Needs notes", "Recording failed"]);
  expect([state("ready", at(12, 1)), state("recording", at(12, 1))]).toEqual([null, "Recording now"]);
});

it("offline, search matches titles by every word", () => {
  const list = [meeting("Weekly product sync"), meeting("Weekly sales")];
  expect(matchTitles(list, "WEEKLY pro").map((m) => m.title)).toEqual(["Weekly product sync"]);
  expect(matchTitles(list, "pricing")).toEqual([]);
});

it("the choice starts at Mine, whatever was stored", () => {
  expect([null, "", "x", "mine", "everyone"].map(parseMeetingsShow)).toEqual(["mine", "mine", "mine", "mine", "everyone"]);
});
