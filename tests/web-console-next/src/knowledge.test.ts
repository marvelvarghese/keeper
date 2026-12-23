import type { KnowledgeResponse, PublicKnowledgeRole } from "@saas/contracts/knowledge";
import { addTasksLabel, fillingLine, linkedDay, offersKnowledge, offersPast, pastQuestion, roleLine, startLabel, thereLine } from "@web-console-next/lib/knowledge";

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
