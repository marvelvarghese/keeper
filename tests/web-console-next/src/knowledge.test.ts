import type { KnowledgeResponse, PublicKnowledgeRole } from "@saas/contracts/knowledge";
import { addTasksLabel, draftProblem, fillingLine, hasOthers, inviteSignature, linkedDay, mergeProblem, offersKnowledge, offersPast, pastQuestion, roleLine, startingFields, startLabel, thereLine, unchosen, hasOpen, mayStillBe, namedByHand } from "@web-console-next/lib/knowledge";

const role = (more: Partial<PublicKnowledgeRole> = {}): PublicKnowledgeRole => ({ state: "none", databaseId: null, title: "", columns: {}, shared: false, waiting: false, ...more });
const data = (more: Partial<KnowledgeResponse> = {}): KnowledgeResponse => ({ pageId: null, canSetUp: true, roles: { people: role(), companies: role(), tasks: role() }, ...more });

describe("Home's offer (KE-1)", () => {
  it("is made once: to someone who may, who has none and has not said no", () => {
    expect(offersKnowledge(data(), false)).toBe(true);
    expect(offersKnowledge(data(), true)).toBe(false);
    expect(offersKnowledge(data({ canSetUp: false }), false)).toBe(false);
    expect(offersKnowledge(undefined, false)).toBe(false);
  });
  it("is not made again after a database was deleted or turned off", () => {
    expect(offersKnowledge(data({ roles: { people: role({ state: "off" }), companies: role(), tasks: role() } }), false)).toBe(false);
  });
});

describe("what Settings says of each", () => {
  it("names the columns in use, or why there is none", () => {
    expect(roleLine("people", role())).toBe("Not made yet");
    expect(roleLine("people", role({ state: "off" }))).toContain("gone");
    expect(roleLine("people", role({ state: "off", databaseId: "pg_1" }))).toBe("Off");
    expect(roleLine("people", role({ state: "on", databaseId: "pg_1", columns: { lastMet: "prop_2", email: "prop_1" } }))).toBe("Uses Email, Last met");
    expect(startLabel(role({ state: "off", databaseId: "pg_1" }))).toBe("Turn on");
    expect(startLabel(role({ state: "off" }))).toBe("Make it");
  });
});

describe("past meetings (KE-2)", () => {
  const on = data({ roles: { people: role({ state: "on" }), companies: role(), tasks: role() } });
  it("are offered when there are some and somewhere for people to go", () => {
    expect(offersPast(on, { enabled: true, past: 3, waiting: 0 })).toBe(true);
    expect(offersPast(on, { enabled: true, past: 0, waiting: 3 })).toBe(false);
    expect(offersPast(data(), { enabled: true, past: 3, waiting: 0 })).toBe(false);
    expect(offersPast(on, { enabled: false, past: 3, waiting: 0 })).toBe(false);
    expect([pastQuestion(1), pastQuestion(3)]).toEqual(["Add the people from your past meeting", "Add the people from your 3 past meetings"]);
  });
  it("Settings says what is kept, and nothing where nothing is", () => {
    expect(fillingLine(on, undefined)).toBeNull();
    expect(fillingLine(data(), { enabled: true, past: 0, waiting: 0 })).toBeNull();
    expect(fillingLine(data({ roles: { people: role({ state: "on", databaseId: "pg_1", waiting: true }), companies: role(), tasks: role() } }), { enabled: true, past: 0, waiting: 0 })).toBeNull();
    expect(fillingLine(on, { enabled: false, past: 0, waiting: 0 })).toBeNull();
    expect(fillingLine(on, { enabled: true, past: 0, waiting: 2 })).toBe("Reading 2 past meetings for people.");
    expect(fillingLine(on, { enabled: true, past: 0, waiting: 0 })).toContain("name, address and company");
  });
});

describe("a linked page's day (KE-3)", () => {
  it("has its year only when it is another", () => {
    const now = new Date("2026-12-22T12:00:00Z");
    expect(linkedDay("2026-12-01T12:00:00Z", now)).not.toContain("2026");
    expect(linkedDay("2025-12-01T12:00:00Z", now)).toContain("2025");
  });
});

describe("action items as tasks (KE-4)", () => {
  it("the button says how many go where", () => {
    expect([addTasksLabel(0, "Tasks"), addTasksLabel(2, "To do"), addTasksLabel(1, "")]).toEqual(["Add to Tasks", "Add 2 to To do", "Add 1 to Tasks"]);
  });
  it("says how many are tasks already, and nothing for none", () => {
    expect([thereLine(0), thereLine(1), thereLine(4)]).toEqual([null, "1 is there already", "4 are there already"]);
  });
});

describe("the brief before a meeting (KE-6)", () => {
  const event = { title: "Call", startsAt: "2027-01-10T10:00:00Z", attendees: [{ name: null, email: "b@x.example" }, { name: "A", email: "a@x.example" }] };
  it("is asked again when the invite changes, not when its people are listed in another order", () => {
    expect(inviteSignature({ ...event, attendees: [...event.attendees].reverse() })).toBe(inviteSignature(event));
    expect(inviteSignature({ ...event, attendees: event.attendees.slice(1) })).not.toBe(inviteSignature(event));
    expect(inviteSignature({ ...event, startsAt: "2027-01-10T11:00:00Z" })).not.toBe(inviteSignature(event));
  });
  it("needs someone besides the member, by either of their addresses", () => {
    expect(hasOthers(event, "B@x.example")).toBe(true);
    expect(hasOthers({ ...event, ownAddress: "a@x.example" }, "b@x.example")).toBe(false);
    expect(hasOthers({ attendees: [{ name: "Room", email: null }] }, null)).toBe(false);
  });
});

describe("what comes back before a meeting (KE-9)", () => {
  const brief = { people: [], promised: [], waiting: [], questions: [], unfinished: [], lastTime: { pageId: "pg_1", title: "", at: "", decisions: ["x"] }, tasks: [], points: [], writing: false };
  it("is worth showing early only when something was left open", () => {
    expect([hasOpen(undefined), hasOpen(null), hasOpen(brief)]).toEqual([false, false, false]);
    expect(hasOpen({ ...brief, unfinished: [{ pageId: "pg_2", title: "Plan", why: "" }] })).toBe(true);
    // An answer from a server that does not know the lists yet.
    expect(hasOpen({ people: [], lastTime: null, tasks: [], points: [], writing: false } as never)).toBe(false);
  });
  it("is for a meeting that may still be", () => {
    const now = new Date("2027-01-10T10:00:00Z");
    const invite = (endsAt: string) => mayStillBe({ calendarEvent: { endsAt }, createdAt: "2026-01-01T00:00:00Z" }, now);
    expect([invite("2027-01-09T11:00:00Z"), invite("2027-01-09T09:00:00Z")]).toEqual([true, false]);
    const byHand = (createdAt: string) => mayStillBe({ calendarEvent: null, createdAt }, now);
    expect([byHand("2027-01-08T10:00:00Z"), byHand("2027-01-07T09:00:00Z")]).toEqual([true, false]);
  });
  it("needs a title that says something", () => {
    expect(["Vijay", "Weekly sync"].map(namedByHand)).toEqual([true, true]);
    expect(["", "  ", "Meeting", "new meeting", "Untitled", "Untitled page"].map(namedByHand)).toEqual([false, false, false, false, false, false]);
  });
});

describe("sharing and merging (KE-7)", () => {
  const field = (key: string, over = {}) => ({ key, name: key, mine: "a", theirs: null, differs: false, ...over });
  const fields = [field("title", { theirs: "b", differs: true }), field("email", { fixed: true }), field("role"), field("lastMet")];
  it("the day they were last met is not ticked by itself, and what always goes is not a choice", () => {
    expect(startingFields(fields)).toEqual(["title", "role"]);
  });
  it("only a ticked value that differs needs a choice", () => {
    expect(unchosen(fields, new Set(["title", "role"]), {}).map((f) => f.key)).toEqual(["title"]);
    expect(unchosen(fields, new Set(["role"]), {})).toEqual([]);
    expect(unchosen(fields, new Set(["title"]), { title: "theirs" })).toEqual([]);
  });
  it("says why a merge was refused only when the server did", () => {
    expect(mergeProblem({ code: "cannot_merge", message: "Ada has pages inside it." })).toBe("Ada has pages inside it.");
    expect(mergeProblem({ code: "internal_error", message: "boom" })).toBe("Couldn't merge them. Try again.");
  });
});

describe("an About me draft (KE-8)", () => {
  it("says why there is none", () => {
    expect(draftProblem("llm_not_configured")).toContain("aren't set up");
    expect(draftProblem("nothing_to_enhance")).toContain("no notes");
    expect(draftProblem("turned_off_by_workspace")).toContain("turned AI notes off");
    expect(draftProblem("conflict")).toContain("Others can open");
    expect(draftProblem(null)).toContain("Try again");
  });
});
