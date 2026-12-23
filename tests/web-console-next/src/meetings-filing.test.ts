// keeper-meetings KG-33: where a meeting shows, what a move says, and that one
// made on this device is never among the pages first.

import { QueryClient } from "@tanstack/query-core";
import type { PublicMeeting } from "@saas/contracts/meetings";
import type { GetPageAccessResponse, PublicPage, PublicTeamspace } from "@saas/contracts/pages";
import { withDevice, type MeetingPages } from "@web-console-next/lib/meetings/all-meetings";
import { settleMeetingLists } from "@web-console-next/lib/meetings/all-meetings-cache";
import { audienceOf, isMeetingPage, isUnfiledMeeting, landsUnfiled, meetingPage, moveBack, moveOutcome, nowReadableBy, sidebarMeetings, type Audience } from "@web-console-next/lib/meetings/filing";
import type { OutboxEntry, OutboxOp } from "@web-console-next/lib/outbox";
import { applyOptimistic, cachedChildren, localPageRecord, reapplyPending, settleApplied, settleMeetingPage, undoRefused, type ChildrenData } from "@web-console-next/lib/page-cache";
import { qk } from "@web-console-next/lib/query-keys";
import { canMovePages, moveTargets, pagesToMoveUnder } from "@web-console-next/lib/teamspaces";

const ORG = "org_1";
const page = (id: string, over: Partial<PublicPage> = {}): PublicPage => ({ ...localPageRecord({ id, orgId: ORG, parentId: null, title: id, userId: "usr_1", now: "2026-12-01T00:00:00.000Z" }), position: id, ...over });
const meeting = (id: string, over: Partial<PublicMeeting> = {}): PublicMeeting => ({
  id: `mtg_${id}`, pageId: `pg_${id}`, title: id, state: "ready", templateId: null, startedAt: null, endedAt: null, language: null, createdBy: "usr_1", calendarEvent: null,
  createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", page: { parentId: null, teamspaceId: null, icon: null, hasChildren: false }, filedUnder: null, ...over,
});
const entry = (op: OutboxOp, seq = 1): OutboxEntry => ({ seq, op, idempotencyKey: `k${seq}`, createdAt: 0, attempts: 0, lastError: null, context: { label: "Stand-up" } });

/** What the tree shows of a level: what use-pages' useChildren keeps. */
const shown = (qc: QueryClient, parentId: string | null = null) => (cachedChildren(qc, ORG, parentId) ?? []).filter((p) => !isUnfiledMeeting(p)).map((p) => p.id);
function answer(qc: QueryClient, pages: PublicPage[], parentId: string | null = null) {
  qc.setQueryData<ChildrenData>(qk.pageChildren(ORG, parentId), { pages: [{ pages, nextCursor: null }], pageParams: [undefined] });
}

describe("a meeting made on this device", () => {
  const create: OutboxOp = { kind: "page.create", id: "pg_new", parentId: null, title: "Stand-up", meeting: true };
  const attach: OutboxOp = { kind: "meeting.create", id: "mtg_new", pageId: "pg_new" };

  it("is never among the pages: not when made, not after any answer while it waits, nor once it lands", () => {
    const qc = new QueryClient();
    const seen: string[][] = [];
    const look = () => seen.push(shown(qc));
    answer(qc, [page("pg_a")]);
    applyOptimistic(qc, ORG, create, { page: page("pg_new", { meeting: true }) });
    look();
    // A refetch from before the server has it, the waiting ops laid over it.
    answer(qc, [page("pg_a")]);
    reapplyPending(qc, ORG, [entry(create), entry(attach, 2)]);
    look();
    // Its page lands: the server's record says nothing of a meeting.
    settleApplied(qc, ORG, create, { page: page("pg_new") });
    look();
    // The server lists it as an ordinary page until the meeting is there.
    answer(qc, [page("pg_a"), page("pg_new")]);
    reapplyPending(qc, ORG, [entry(attach, 2)]);
    look();
    settleMeetingPage(qc, ORG, "pg_new", true);
    look();
    expect(seen).toEqual([["pg_a"], ["pg_a"], ["pg_a"], ["pg_a"], ["pg_a"]]);
    qc.clear();
  });

  it("restarted from what is stored alone, it is not there either", () => {
    const qc = new QueryClient();
    answer(qc, []);
    reapplyPending(qc, ORG, [entry(create), entry(attach, 2)]);
    expect(shown(qc)).toEqual([]);
    qc.clear();
  });

  it("refused, its page is an ordinary one, among the pages", () => {
    const qc = new QueryClient();
    answer(qc, [page("pg_a")]);
    applyOptimistic(qc, ORG, create);
    settleApplied(qc, ORG, create, { page: page("pg_new") });
    settleMeetingPage(qc, ORG, "pg_new", false);
    expect(shown(qc)).toEqual(["pg_a", "pg_new"]);
    qc.clear();
  });
});

describe("filing", () => {
  const under: OutboxOp = { kind: "page.move", id: "pg_m", parentId: "pg_a" };
  const out: OutboxOp = { kind: "page.move", id: "pg_m", parentId: null, teamspaceId: null };

  it("puts a meeting in the tree under its page and takes it out again; a refusal puts it back", () => {
    const qc = new QueryClient();
    answer(qc, [page("pg_a"), page("pg_m", { meeting: true })]);
    answer(qc, [], "pg_a");
    applyOptimistic(qc, ORG, under);
    expect([shown(qc), shown(qc, "pg_a")]).toEqual([["pg_a"], ["pg_m"]]);
    settleApplied(qc, ORG, under, { page: page("pg_m", { parentId: "pg_a" }) });
    expect(shown(qc, "pg_a")).toEqual(["pg_m"]);
    applyOptimistic(qc, ORG, out);
    expect([shown(qc), shown(qc, "pg_a")]).toEqual([["pg_a"], []]);
    undoRefused(qc, ORG, [{ ...entry(out), context: { before: { parentId: "pg_a", teamspaceId: null } } }]);
    expect([shown(qc), shown(qc, "pg_a")]).toEqual([["pg_a"], ["pg_m"]]);
    qc.clear();
  });

  it("out again after a reload, its page's record saying nothing of a meeting, it is still not among the pages", () => {
    const qc = new QueryClient();
    answer(qc, [page("pg_a")]);
    qc.setQueryData(qk.page(ORG, "pg_m"), { page: page("pg_m", { parentId: "pg_b" }), breadcrumb: [] });
    reapplyPending(qc, ORG, [entry({ ...out, meeting: true } as OutboxOp)]);
    expect(shown(qc)).toEqual(["pg_a"]);
    settleApplied(qc, ORG, { ...out, meeting: true } as OutboxOp, { page: page("pg_m") });
    expect(shown(qc)).toEqual(["pg_a"]);
    // One stored before the ops said so: a list of meetings knows it.
    const old = new QueryClient();
    answer(old, [page("pg_a")]);
    old.setQueryData(qk.page(ORG, "pg_m"), { page: page("pg_m", { parentId: "pg_b" }), breadcrumb: [] });
    old.setQueryData<MeetingPages>(qk.allMeetings(ORG, "mine"), { pages: [{ meetings: [meeting("m")], nextCursor: null }], pageParams: [null] });
    reapplyPending(old, ORG, [entry(out)]);
    expect(shown(old)).toEqual(["pg_a"]);
    qc.clear();
    old.clear();
  });

  it("the list of meetings follows, waiting and landed", () => {
    const list = [meeting("m", { page: { parentId: null, teamspaceId: null, icon: "📅", hasChildren: true } })];
    expect(withDevice(list, [entry(under)], null)[0]!.page).toEqual({ parentId: "pg_a", teamspaceId: null, icon: "📅", hasChildren: true });
    const qc = new QueryClient();
    const key = qk.allMeetings(ORG, "mine");
    qc.setQueryData<MeetingPages>(key, { pages: [{ meetings: list, nextCursor: null }], pageParams: [null] });
    settleMeetingLists(qc, ORG, under, { page: page("pg_m", { parentId: "pg_a", teamspaceId: "prj_1" }) });
    expect(qc.getQueryData<MeetingPages>(key)!.pages[0]!.meetings[0]!.page).toMatchObject({ parentId: "pg_a", teamspaceId: "prj_1" });
    qc.clear();
  });

  it("knows where a drop lands, and the way back", () => {
    const inTeamspace = { parentId: null, teamspaceId: "prj_1" };
    expect(landsUnfiled(inTeamspace, { parentId: null })).toBe(false);
    expect(landsUnfiled(inTeamspace, { parentId: null, teamspaceId: null })).toBe(true);
    expect(landsUnfiled({ parentId: "pg_a", teamspaceId: null }, { parentId: null })).toBe(true);
    expect(landsUnfiled({ parentId: null, teamspaceId: null }, { parentId: "pg_a" })).toBe(false);
    const level = [page("pg_1"), page("pg_2"), page("pg_3")];
    expect(moveBack({ id: "pg_2", parentId: "pg_p", teamspaceId: null }, level)).toEqual({ id: "pg_2", parentId: "pg_p", afterId: "pg_1" });
    expect(moveBack({ id: "pg_1", parentId: null, teamspaceId: "prj_1" }, level)).toEqual({ id: "pg_1", parentId: null, teamspaceId: "prj_1", beforeId: "pg_2" });
    expect(moveBack({ id: "pg_m", parentId: null, teamspaceId: null }, [])).toEqual({ id: "pg_m", parentId: null, teamspaceId: null });
  });

  it("knows a meeting from the tree, a page opened, or a list; and not otherwise", () => {
    const qc = new QueryClient();
    expect(isMeetingPage(qc, ORG, page("pg_m"))).toBe(false);
    expect(isMeetingPage(qc, ORG, page("pg_m", { meeting: true }))).toBe(true);
    qc.setQueryData(qk.meetingByPage(ORG, "pg_plain"), null);
    expect(isMeetingPage(qc, ORG, page("pg_plain"))).toBe(false);
    qc.setQueryData<MeetingPages>(qk.allMeetings(ORG, "everyone"), { pages: [{ meetings: [meeting("m")], nextCursor: null }], pageParams: [null] });
    expect(isMeetingPage(qc, ORG, page("pg_m"))).toBe(true);
    qc.clear();
  });
});

describe("the sidebar's rows", () => {
  const many = Array.from({ length: 8 }, (_, i) => meeting(`m${i}`, { createdAt: `2026-12-0${i + 1}T09:00:00.000Z` }));
  it("are the five latest, and the one being read after them when it is older", () => {
    const ids = (reading: PublicPage | null) => sidebarMeetings(many, reading, ORG).map((p) => p.id);
    expect(ids(null)).toEqual(["pg_m7", "pg_m6", "pg_m5", "pg_m4", "pg_m3"]);
    expect(ids(page("pg_m0"))).toEqual(["pg_m7", "pg_m6", "pg_m5", "pg_m4", "pg_m3", "pg_m0"]);
    expect(ids(page("pg_m5"))).toHaveLength(5);
  });
  it("say where each is, and that it is a meeting; a list kept from before says neither parent nor teamspace", () => {
    expect(meetingPage(meeting("m", { page: { parentId: "pg_a", teamspaceId: "prj_1", icon: "x", hasChildren: true } }), ORG)).toMatchObject({ parentId: "pg_a", teamspaceId: "prj_1", icon: "x", hasChildren: true, meeting: true });
    const old = meeting("m");
    delete old.page;
    expect(meetingPage(old, ORG)).toMatchObject({ parentId: null, teamspaceId: null });
  });
});

describe("who can read it now", () => {
  const teamspaces = [{ id: "prj_open", name: "Open", access: "open" as const }, { id: "prj_sales", name: "Sales", access: "closed" as const }, { id: "prj_board", name: "Board", access: "private" as const }];
  const at = (teamspaceId: string | null, restricted: string | null = null, shared: string[] = [], published = false): Audience => ({ teamspaceId, restricted: restricted ? { id: restricted, title: restricted } : null, shared, published });
  const say = (from: Audience, to: Audience) => nowReadableBy(from, to, teamspaces, "Alder");
  it("is said when more people can", () => {
    expect(say(at("prj_board"), at(null))).toBe("Everyone in Alder can read it now.");
    expect(say(at(null, "Plans"), at("prj_open"))).toBe("Everyone in Alder can read it now.");
    expect(say(at(null, "Plans"), at("prj_sales"))).toBe("Everyone in Sales can read it now.");
    expect(say(at("prj_board"), at("prj_sales"))).toBe("Everyone in Sales can read it now.");
    expect(say(at("prj_board"), at(null, "Hiring"))).toBe("Everyone “Hiring” is shared with can read it now.");
    // Shared with one more person, group, key or guest than the place it left.
    for (const who of ["usr_zed", "grp_1", "sp_1", "guest@example.com"]) {
      expect(say(at("prj_board"), at("prj_board", null, [who]))).toBe("Others that page is shared with can read it now.");
      expect(say(at(null, "Plans"), at(null, "Plans", [who]))).toBe("Others that page is shared with can read it now.");
    }
    expect(say(at(null), at(null, null, ["guest@example.com"]))).toBe("Others that page is shared with can read it now.");
    // A grant to the workspace opens a private or a restricted place to everyone.
    expect(say(at("prj_board"), at("prj_board", null, ["workspace"]))).toBe("Everyone in Alder can read it now.");
    expect(say(at(null, "Plans"), at(null, "Hiring", ["workspace"]))).toBe("Everyone in Alder can read it now.");
  });
  it("says so first when it is on the web now, wherever it was", () => {
    for (const from of [at(null), at("prj_board"), at(null, "Plans")]) expect(say(from, at(null, null, [], true))).toBe("Anyone on the web can read it now.");
    expect(say(at(null, null, [], true), at(null, null, [], true))).toBeNull();
  });
  it("a teamspace this person does not know is not taken for one open to everyone", () => {
    expect(say(at("prj_unknown"), at(null))).toBe("Everyone in Alder can read it now.");
  });
  it("is not said when nobody new can", () => {
    for (const [from, to] of [
      [at(null), at("prj_board")],
      [at(null), at("prj_open")],
      [at(null), at(null, "Plans")],
      [at("prj_sales"), at("prj_sales")],
      [at(null, "Plans"), at(null, "Plans")],
      [at(null, null, ["a@example.com"]), at(null, null, ["a@example.com"])],
      // Everyone reads it already: a person or a group in the workspace is not new.
      [at(null), at(null, null, ["usr_zed", "grp_1", "workspace"])],
      [at("prj_board", null, ["usr_zed"]), at("prj_board", null, ["usr_zed"])],
      [at(null, null, ["workspace"]), at("prj_board", null, ["workspace"])],
    ] as const) expect(say(from, to)).toBeNull();
  });
  it("reads the server's answer about a place", () => {
    const access = { restricted: { pageId: "pg_r", title: "Plans", inherited: true }, entries: [{ principal: { email: "g@example.com" } }, { principal: { workspace: true } }, { principal: { userId: "usr_1" } }, { principal: { groupId: "grp_1" } }, { principal: { serviceId: "sp_1" } }], published: true } as unknown as GetPageAccessResponse;
    expect(audienceOf("prj_sales", access)).toEqual({ restricted: { id: "pg_r", title: "Plans" }, teamspaceId: "prj_sales", shared: ["g@example.com", "workspace", "usr_1", "grp_1", "sp_1"], published: true });
    expect(audienceOf(null, null)).toEqual(at(null));
  });
});

describe("what a move did", () => {
  type Args = Parameters<typeof moveOutcome>[0];
  const TOP = { parentId: null, teamspaceId: null };
  const under = (parentId: string) => ({ parentId, teamspaceId: null });
  const access = (over: Partial<GetPageAccessResponse> = {}): GetPageAccessResponse => ({ read: true, write: true, level: "full", canShare: true, restricted: null, entries: [], published: false, ...over }) as unknown as GetPageAccessResponse;
  const by = (title: string, inherited = true) => ({ pageId: `pg_${title}`, title, inherited }) as GetPageAccessResponse["restricted"];
  const guest = (from: string) => ({ from, principal: { email: "g@example.com" } }) as unknown as GetPageAccessResponse["entries"][number];
  const run = (over: Partial<Args>) =>
    moveOutcome({ row: { id: "pg_m", kind: "page", ...TOP }, pending: false, atTop: false, to: under("pg_b"), own: access({ place: TOP }), above: null, into: access(), canOpen: false, teamspaces: [], workspace: "Alder", ...over });
  const EVERYONE = "Everyone in Alder can read it now.";

  it("lets in nobody new, and can be undone", () => {
    expect(run({})).toEqual({ sentence: null, unknown: false, from: TOP });
  });
  it("reads where it was from the page's own answer, when that is from before the move", () => {
    expect(run({ row: { id: "pg_m", kind: "page", ...under("pg_a") }, to: TOP, own: access({ place: under("pg_a"), restricted: by("a") }), above: access({ restricted: by("a", false) }), into: null })).toEqual({ sentence: EVERYONE, unknown: false, from: under("pg_a") });
  });
  it("and from the page it was under, when the answer is from after it", () => {
    const late = { row: { id: "pg_m", kind: "page" as const, ...under("pg_a") }, to: TOP, own: access({ place: TOP }), into: null };
    expect(run({ ...late, above: access({ restricted: by("a", false) }) })).toEqual({ sentence: EVERYONE, unknown: false, from: under("pg_a") });
    expect(run({ ...late, above: undefined })).toEqual({ sentence: null, unknown: true, from: under("pg_a") });
  });
  it("does not call its own guests new", () => {
    const late = { row: { id: "pg_m", kind: "page" as const, ...under("pg_a") }, to: under("pg_b"), above: access(), into: access({ entries: [guest("pg_b")] }) };
    expect(run({ ...late, own: access({ place: under("pg_b"), entries: [guest("pg_m")] }) }).sentence).toBeNull();
    expect(run({ ...late, own: access({ place: under("pg_b"), entries: [guest("pg_b")] }) }).sentence).toMatch(/^Others/);
  });
  it("a meeting's row that says the top is not believed: no Undo to a page this person cannot open, nor when it is not known", () => {
    const hidden = { atTop: true, own: access({ place: under("pg_secret"), restricted: by("") }) };
    expect(run(hidden)).toEqual({ sentence: EVERYONE, unknown: false, from: null });
    expect(run({ ...hidden, canOpen: true }).from).toEqual(under("pg_secret"));
    expect(run({ atTop: true })).toEqual({ sentence: null, unknown: false, from: TOP });
    // Answered after the move, and not at all.
    expect(run({ atTop: true, own: access({ place: under("pg_b") }) })).toEqual({ sentence: null, unknown: true, from: null });
    expect(run({ atTop: true, own: undefined })).toEqual({ sentence: null, unknown: true, from: null });
  });
  it("someone else moved it since the row was drawn: where the server says it was counts, for who and for Undo", () => {
    const moved = { row: { id: "pg_m", kind: "page" as const, ...under("pg_a") }, above: access(), own: access({ place: under("pg_r"), restricted: by("r") }) };
    expect(run({ ...moved, canOpen: true })).toEqual({ sentence: EVERYONE, unknown: false, from: under("pg_r") });
    expect(run(moved)).toEqual({ sentence: EVERYONE, unknown: false, from: null });
    // Still being sent from here: the row is the newer one.
    expect(run({ ...moved, pending: true })).toEqual({ sentence: null, unknown: false, from: under("pg_a") });
    expect(run({ pending: true, atTop: true, own: access({ place: under("pg_r"), restricted: by("r") }) }).from).toEqual(TOP);
  });
  it("takes the place it left over the page's own answer, which the move can have changed halfway", () => {
    expect(run({ row: { id: "pg_m", kind: "page", ...under("pg_a") }, own: access({ place: under("pg_a") }), above: access({ restricted: by("a", false) }) }).sentence).toBe(EVERYONE);
  });
  it("names no page above that the server does not name", () => {
    expect(run({ own: access({ place: { parentId: null, teamspaceId: "prj_1" } }), row: { id: "pg_m", kind: "page", parentId: null, teamspaceId: "prj_1" }, into: access({ restricted: by("") }) }).sentence).toBe("Others that page is shared with can read it now.");
  });
  it("restricted itself, it takes that along", () => {
    expect(run({ own: access({ place: TOP, restricted: by("m", false) }), into: access({ published: true }) }).sentence).toBeNull();
  });
  it("on the web already it is not newly so, and a database is not published by a page above", () => {
    const web = access({ published: true });
    expect(run({ into: web }).sentence).toBe("Anyone on the web can read it now.");
    expect(run({ own: access({ place: TOP, published: true }), into: web }).sentence).toBeNull();
    expect(run({ row: { id: "pg_m", kind: "database", ...TOP }, into: web }).sentence).toBeNull();
  });
  it("does not guess what was not answered", () => {
    expect(run({ own: undefined }).unknown).toBe(true);
    expect(run({ into: undefined }).unknown).toBe(true);
    const older = access();
    delete older.published;
    expect(run({ into: older }).unknown).toBe(true);
  });
});

describe("Move to", () => {
  const team = (id: string, level: PublicTeamspace["level"]): PublicTeamspace => ({ id, name: id, icon: null, access: "open", defaultRole: "project_builder", position: id, createdAt: "", archivedAt: null, joined: true, level, canManage: false });
  it("offers a filed meeting Meetings, with no teamspace too, and an unfiled one not", () => {
    const labels = (p: Pick<PublicPage, "parentId" | "teamspaceId" | "kind">, all: PublicTeamspace[] = []) => moveTargets(p, all, { meeting: true }).map((t) => t.label);
    expect(labels({ parentId: "pg_a", teamspaceId: null, kind: "page" })).toEqual(["Meetings"]);
    expect(labels({ parentId: null, teamspaceId: null, kind: "page" })).toEqual([]);
    expect(labels({ parentId: null, teamspaceId: "a", kind: "page" }, [team("a", "edit"), team("b", "edit")])).toEqual(["b", "Meetings"]);
  });
  it("is there for whoever writes somewhere", () => {
    expect([canMovePages("builder", []), canMovePages("viewer", []), canMovePages("viewer", [team("a", "edit")])]).toEqual([true, false, true]);
  });
  it("puts a page under pages only, and not itself, its own, where it is, or one only read", () => {
    const pages = [page("pg_self"), page("pg_child"), page("pg_parent"), page("pg_db", { kind: "database" }), page("pg_read", { teamspaceId: "r" }), page("pg_gone", { trashedAt: "x" }), page("pg_ok"), page("pg_ok"), page("pg_ours", { teamspaceId: "w" })];
    expect(pagesToMoveUnder({ id: "pg_self", parentId: "pg_parent" }, pages, [team("r", "view"), team("w", "edit")], (id) => id === "pg_child").map((p) => p.id)).toEqual(["pg_ok", "pg_ours"]);
  });
});
