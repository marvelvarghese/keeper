// KX-5: a recurring meeting is filed where its last one was.

import type { PublicMeeting, SeriesResponse } from "@saas/contracts/meetings";

import { ADMIN, BUILDER, createWorld, ORG_A, OUTSIDER, OWNER, uuidOf, type Actor, type World } from "./harness.js";

let world: World;
const info = Reflect.get(console, "info") as unknown;
beforeEach(() => {
  world = createWorld();
  Reflect.set(console, "info", () => undefined);
});
afterEach(() => {
  world.close();
  Reflect.set(console, "info", info);
});

const clientMeetingId = () => `mtg_${crypto.randomUUID().replace(/-/g, "")}`;
let n = 0;
const event = (seriesId: string | null = "weekly") => ({
  provider: "google", eventId: `${seriesId}_${++n}`, title: "Weekly sync", startsAt: "2026-12-23T10:00:00Z", endsAt: "2026-12-23T11:00:00Z", attendees: [], ...(seriesId ? { seriesId } : {}),
});
async function make(body: Record<string, unknown>, actor: Actor = OWNER): Promise<PublicMeeting> {
  const res = await world.call("POST", "/meetings", { body, actor });
  expect(res.status).toBe(201);
  return res.body.data.meeting as PublicMeeting;
}
/** A page that holds no meeting. */
async function folder(title = "Team notes"): Promise<string> {
  const { pageId } = await make({ title });
  world.database.db.prepare("DELETE FROM kg_meetings WHERE page_id = ?").run(uuidOf(pageId));
  return pageId;
}
const parentOf = (m: PublicMeeting) => (world.database.db.prepare("SELECT parent_id, teamspace_id FROM kp_pages WHERE id = ?").get(uuidOf(m.pageId)) as { parent_id: string | null; teamspace_id: string | null });
const moveTo = (m: PublicMeeting, parent: string | null) => world.database.db.prepare("UPDATE kp_pages SET parent_id = ? WHERE id = ?").run(parent && uuidOf(parent), uuidOf(m.pageId));
const series = async (m: PublicMeeting, method = "GET", actor: Actor = OWNER, others = true) => {
  const res = await world.call(method, `/meetings/${m.id}/series`, { actor, ...(method === "PUT" ? { body: { others } } : {}) });
  return { status: res.status, series: (res.body.data as SeriesResponse | undefined)?.series };
};
const moves = () => world.pages.calls.filter((c) => c.method === "PATCH").length;

it("the third is filed where the first was, once the member said so, made online or on a device", async () => {
  const place = await folder();
  const first = await make({ title: "Weekly sync", calendarEvent: event() });
  expect((await series(first)).series).toEqual({ title: "Weekly sync", here: null, place: null, state: "none" });
  moveTo(first, place);
  // Only offered until then: the second stays at the top.
  expect((await series(first)).series).toMatchObject({ state: "none", place: null, here: { pageId: place, title: "Team notes", others: true } });
  const second = await make({ title: "Weekly sync", calendarEvent: event() });
  expect(parentOf(second).parent_id).toBeNull();

  expect((await series(first, "PUT")).series).toMatchObject({ state: "here", place: { pageId: place, title: "Team notes" } });
  const third = await make({ title: "Weekly sync", calendarEvent: event() });
  expect(parentOf(third).parent_id).toBe(uuidOf(place));
  expect((await series(third)).series!.state).toBe("here");
  const loose = (await make({ title: "Made on a device" })).pageId;
  world.database.db.prepare("DELETE FROM kg_meetings WHERE page_id = ?").run(uuidOf(loose));
  const id = clientMeetingId();
  const fourth = await make({ id, pageId: loose, calendarEvent: event() });
  expect(parentOf(fourth).parent_id).toBe(uuidOf(place));
  // The same create again moves nothing back.
  moveTo(fourth, null);
  expect((await world.call("POST", "/meetings", { body: { id, pageId: loose, calendarEvent: event() } })).status).toBe(200);
  expect(parentOf(fourth).parent_id).toBeNull();
});

it("leaves alone another series, a single event, a colleague's, and one that was given a place", async () => {
  const place = await folder();
  const other = await folder("Elsewhere");
  const first = await make({ title: "Weekly", calendarEvent: event() });
  moveTo(first, place);
  await series(first, "PUT");
  const before = moves();
  expect(parentOf(await make({ title: "M", calendarEvent: event("monthly") })).parent_id).toBeNull();
  const single = await make({ title: "S", calendarEvent: event(null) });
  expect(parentOf(single).parent_id).toBeNull();
  expect((await series(single)).series).toBeNull();
  expect((await series(single, "PUT")).status).toBe(404);
  expect(parentOf(await make({ title: "W", calendarEvent: event() }, BUILDER)).parent_id).toBeNull();
  expect(parentOf(await make({ title: "W", calendarEvent: event(), parentId: other })).parent_id).toBe(uuidOf(other));
  expect(moves()).toBe(before);
});

it("goes to the top of a teamspace too, while it is one they can write in", async () => {
  const id = crypto.randomUUID();
  const space = { id: `prj_${id.replace(/-/g, "")}`, name: "Design", archivedAt: null, level: "edit" };
  world.pages.teamspaces.push(space);
  const first = await make({ title: "Weekly", calendarEvent: event() });
  world.database.db.prepare("UPDATE kp_pages SET teamspace_id = ? WHERE id = ?").run(id, uuidOf(first.pageId));
  expect((await series(first, "PUT")).series).toMatchObject({ state: "here", place: { pageId: null, teamspaceId: space.id, title: "Design", others: true } });
  expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).teamspace_id).toBe(id);
  space.level = "view";
  const later = await make({ title: "Weekly", calendarEvent: event() });
  expect((await series(later)).series).toMatchObject({ state: "gone", place: null });
});

describe("a place that is gone or no longer theirs to edit", () => {
  it.each([
    ["in the trash", (place: string) => world.database.db.prepare("UPDATE kp_pages SET trashed_at = '2026-01-01' WHERE id = ?").run(uuidOf(place))],
    ["closed to them", (place: string) => world.pages.unreadable.add(place)],
    ["theirs to read only", (place: string) => world.pages.viewOnly.add(place)],
  ])("%s: the meeting stays where it was made, and its page can say why without naming it", async (_, close) => {
    const place = await folder("Secret folder");
    const first = await make({ title: "Weekly", calendarEvent: event() });
    moveTo(first, place);
    await series(first, "PUT");
    close(place);
    const next = await make({ title: "Weekly", calendarEvent: event() });
    expect(parentOf(next)).toEqual({ parent_id: null, teamspace_id: null });
    const said = await series(next);
    expect(said.series).toEqual({ title: "Weekly sync", here: null, place: null, state: "gone" });
    expect((await series(next, "DELETE")).series).toMatchObject({ state: "none" });
    expect(world.database.count("kg_series")).toBe(0);
  });
});

it("says whether anyone else can open what is filed there", async () => {
  const place = await folder();
  const first = await make({ title: "Weekly", calendarEvent: event() });
  moveTo(first, place);
  world.pages.restricted.add(place);
  expect((await series(first)).series!.here!.others).toBe(false);
  world.pages.shared.add(place);
  expect((await series(first)).series!.here!.others).toBe(true);
});

describe("a place that was theirs alone and has been shared since", () => {
  /** Filed there while nobody else could read, as the member was shown. */
  async function alone() {
    const place = await folder("Mine");
    world.pages.restricted.add(place);
    const first = await make({ title: "Weekly", calendarEvent: event() });
    moveTo(first, place);
    expect((await series(first, "PUT", OWNER, false)).series).toMatchObject({ state: "here", place: { others: false } });
    expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).parent_id).toBe(uuidOf(place));
    return place;
  }

  it("takes no more until the member, told so, agrees; then whoever is added is its own business", async () => {
    const place = await alone();
    world.pages.shared.add(place);
    const next = await make({ title: "Weekly", calendarEvent: event() });
    expect(parentOf(next).parent_id).toBeNull();
    expect((await series(next)).series).toMatchObject({ state: "shared", here: null, place: { pageId: place, title: "Mine", others: true } });
    // Not without having been told.
    expect((await series(next, "PUT", OWNER, false)).status).toBe(409);
    expect(parentOf(next).parent_id).toBeNull();
    expect((await series(next, "PUT")).series).toMatchObject({ state: "here", here: { pageId: place } });
    expect(parentOf(next).parent_id).toBe(uuidOf(place));
    expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).parent_id).toBe(uuidOf(place));
  });

  it("nor where that can't be asked; a later one goes there again", async () => {
    const place = await alone();
    world.pages.failAccess = true;
    expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).parent_id).toBeNull();
    world.pages.failAccess = false;
    expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).parent_id).toBe(uuidOf(place));
  });

  it("holds them to what they were shown, though it was shared as they pressed", async () => {
    const place = await folder("Mine");
    const first = await make({ title: "Weekly", calendarEvent: event() });
    moveTo(first, place);
    expect((await series(first, "PUT", OWNER, false)).series).toMatchObject({ state: "here", place: { others: true } });
    expect(parentOf(await make({ title: "Weekly", calendarEvent: event() })).parent_id).toBeNull();
  });

  it("can be given up instead", async () => {
    const place = await alone();
    world.pages.shared.add(place);
    const next = await make({ title: "Weekly", calendarEvent: event() });
    expect((await series(next, "DELETE")).series).toMatchObject({ state: "none" });
  });
});

it("a meeting made on a colleague's page leaves the page where it is", async () => {
  const place = await folder();
  const first = await make({ title: "Weekly", calendarEvent: event() });
  moveTo(first, place);
  await series(first, "PUT");
  const theirs = (await make({ title: "A colleague's page" }, BUILDER)).pageId;
  world.database.db.prepare("DELETE FROM kg_meetings WHERE page_id = ?").run(uuidOf(theirs));
  const before = moves();
  const made = await make({ id: clientMeetingId(), pageId: theirs, calendarEvent: event() });
  expect(parentOf(made).parent_id).toBeNull();
  expect((await series(made)).series).toMatchObject({ state: "elsewhere" });
  expect((await series(made, "PUT")).status).toBe(409);
  expect(moves()).toBe(before);
});

it("a template is saved though the series' can't be", async () => {
  const m = await make({ title: "Weekly", calendarEvent: event() });
  world.database.intercept = (query) => {
    if (query.includes("UPDATE kg_series")) throw new Error("D1 is away");
  };
  const res = await world.call("PATCH", `/meetings/${m.id}`, { body: { templateId: "builtin:standup" } });
  world.database.intercept = null;
  expect([res.status, res.body.data.meeting.templateId]).toEqual([200, "builtin:standup"]);
});

it("is the maker's alone", async () => {
  const place = await folder();
  const first = await make({ title: "Weekly", calendarEvent: event() });
  moveTo(first, place);
  await series(first, "PUT");
  expect((await series(first, "GET", ADMIN)).series).toBeNull();
  for (const method of ["PUT", "DELETE"]) expect((await series(first, method, ADMIN)).status).toBe(404);
  expect((await series(first, "GET", OUTSIDER)).status).toBe(404);
  expect((await series(first, "GET", { ...OWNER, subjectType: "service_principal" })).status).toBe(404);
  expect((await series(first, "POST")).status).toBe(405);
  expect(world.database.count("kg_series", `user_id = '${OWNER.subjectId}' AND org_id = '${ORG_A}'`)).toBe(1);
});

it("the notes follow the series' template, behind a choice for the meeting or its event, and it goes by the last choice", async () => {
  const used = async (m: PublicMeeting) => {
    world.pages.blocks.set(m.pageId, [{ id: crypto.randomUUID(), type: "paragraph", props: {}, content: [{ type: "text", text: "note", styles: {} }] }]);
    const res = await world.call("POST", `/meetings/${m.id}/enhance`, { body: {} });
    return (res.body.data as { run: { templateId: string } }).run.templateId;
  };
  const place = await folder();
  const first = await make({ title: "Weekly", calendarEvent: event() });
  moveTo(first, place);
  await world.call("PATCH", `/meetings/${first.id}`, { body: { templateId: "builtin:standup" } });
  await series(first, "PUT");
  const second = await make({ title: "Weekly", calendarEvent: event() });
  expect(await used(second)).toBe("builtin:standup");
  const own = event();
  await world.call("PUT", `/meeting-prefs/events/${encodeURIComponent(`google:${own.eventId}`)}`, { body: { autoRecord: null, templateId: "builtin:interview" } });
  expect(await used(await make({ title: "Weekly", calendarEvent: own }))).toBe("builtin:interview");
  await world.call("PATCH", `/meetings/${second.id}`, { body: { templateId: "builtin:interview" } });
  expect(await used(await make({ title: "Weekly", calendarEvent: event() }))).toBe("builtin:interview");
});
