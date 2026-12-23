import type { KnowledgeResponse, PublicKnowledgeRole } from "@saas/contracts/knowledge";
import { offersKnowledge, roleLine, startLabel } from "@web-console-next/lib/knowledge";

const role = (more: Partial<PublicKnowledgeRole> = {}): PublicKnowledgeRole => ({ state: "none", databaseId: null, title: "", columns: {}, shared: false, ...more });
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
