// KT-5: Settings → Audit log and Security: what a line says, the filters, the
// CSV, and the words for what a workspace has turned off.

import type { PublicAuditEntry } from "@saas/contracts/events";
import { NO_AUDIT_FILTERS, addSeen, actorLabel, actorNames, auditCsv, auditQuery, auditText, collectAudit, hasFilters } from "@web-console-next/lib/audit";
import { publishErrorMessage } from "@web-console-next/lib/public-page";
import { shareErrorMessage } from "@web-console-next/lib/sharing";
import { teamspaceErrorMessage } from "@web-console-next/lib/teamspaces";
import { publishedLine } from "@web-console-next/lib/workspace-settings";

const PAGE = `pg_${"a".repeat(32)}`;
const entry = (more: Partial<PublicAuditEntry> = {}): PublicAuditEntry =>
  ({
    id: "aud_1",
    actorType: "user",
    actorId: "usr_1",
    actorName: "Rae",
    eventType: "page.shared",
    description: "Shared Plan",
    occurredAt: "2026-05-01T10:00:00.000Z",
    subject: { kind: "page", id: "x", name: "Plan" },
    payload: { pageId: PAGE },
    requestId: "req_1",
    ...more,
  }) as PublicAuditEntry;

describe("who an entry names", () => {
  const names = actorNames([{ id: "agc_1", name: "Claude" }], [{ label: "Deploys", servicePrincipal: { subjectId: "sp_1" } }]);
  test.each<[string, Partial<Omit<PublicAuditEntry, "actorType">> & { actorType?: string }, string]>([
    ["a person", {}, "Rae"],
    ["a person identity no longer knows", { actorName: null }, "Someone who left"],
    ["an agent by its connection's name", { actorType: "agent", actorId: "agc_1", actorName: null }, "Claude"],
    ["an agent nobody can name", { actorType: "agent", actorId: "agc_2", actorName: null }, "An agent"],
    ["an API key by its label", { actorType: "service_principal", actorId: "sp_1", actorName: null }, "Deploys"],
    ["SCIM", { actorType: "scim", actorId: `scim_${"a".repeat(32)}`, actorName: null }, "SCIM"],
    ["Keeper itself", { actorType: "system", actorId: "pages-worker", actorName: null }, "Automation"],
  ])("%s", (_name, more, expected) => expect(actorLabel({ ...entry(), ...more }, names)).toBe(expected));
});

describe("what an entry says", () => {
  const said = (more: Partial<PublicAuditEntry> = {}) => auditText(entry(more), "acme");
  test("the page's name is the link, at the last place it is written", () => {
    expect(said()).toMatchObject({ before: "shared ", link: { text: "Plan" }, after: "" });
    expect(said().link!.href).toContain(PAGE);
    expect(said({ description: "Moved Moved boxes", subject: { kind: "page", id: "x", name: "Moved boxes" } })).toMatchObject({ before: "moved ", link: { text: "Moved boxes" }, after: "" });
    expect(said({ description: "Bug form: a new answer", subject: { kind: "page", id: "x", name: "Bug form" } }).before).toBe("Bug form: a new answer ");
  });
  test("a page not named keeps the words and is still opened", () => {
    expect(said({ description: "In a teamspace: page shared", subject: { kind: "page", id: "x", name: "In a teamspace" } })).toMatchObject({ before: "In a teamspace: page shared ", link: { text: "Open page" } });
  });
  test("no link to a purged page, to what is not a page, or to an id that is not one", () => {
    for (const more of [{ eventType: "page.purged" }, { subject: { kind: "group", id: "g", name: "Plan" } }, { payload: { pageId: "../../evil" } }, { payload: {} }]) expect(said(more as Partial<PublicAuditEntry>).link).toBeNull();
  });
});

describe("the filters", () => {
  test("nothing chosen asks for everything", () => {
    expect(auditQuery(NO_AUDIT_FILTERS)).toEqual({});
    expect(hasFilters(NO_AUDIT_FILTERS)).toBe(false);
  });
  test("days are the reader's own, both ends whole, over a clock change too", () => {
    const q = auditQuery({ person: "usr_1", kind: "sharing", from: "2026-03-29", to: "2026-03-29" });
    expect([q.actorId, q.kind]).toEqual(["usr_1", "sharing"]);
    expect(q.from).toBe(new Date(2026, 2, 29).toISOString());
    expect(q.to).toBe(new Date(new Date(2026, 2, 30).getTime() - 1).toISOString());
  });
  test("a half-typed date is no filter", () => expect(auditQuery({ ...NO_AUDIT_FILTERS, from: "2026-" })).toEqual({}));
});

describe("who can be picked", () => {
  test("people in the entries who are no longer, or never were, members; each once, and nobody else", () => {
    const first = addSeen([], [entry({ actorId: "usr_9", actorName: "Gone" }), entry({ actorId: "usr_9", actorName: "Gone" }), entry({ actorId: "system", actorType: "system" as never })]);
    expect(first).toEqual([{ id: "usr_9", name: "Gone" }]);
    expect(addSeen(first, [entry({ actorId: "usr_9", actorName: "Gone" })])).toBe(first);
  });
  test("support is named as support", () => {
    expect(actorLabel({ ...entry({ actorName: null }), category: "support" }, new Map())).toBe("Keeper support");
  });
});

describe("the export", () => {
  test("a cell a spreadsheet would run is text, and quotes and lines hold", () => {
    const csv = auditCsv([entry({ description: '=HYPERLINK("http://evil")', actorName: "@Rae" }), entry({ description: "a\nb, c" })], new Map());
    expect(csv.startsWith('\uFEFF"Time","Actor",')).toBe(true);
    expect(csv).toContain(`,"'@Rae","usr_1","page.shared","'=HYPERLINK(""http://evil"")","page","Plan","${PAGE}","req_1"\r\n`);
    expect(csv).toContain('"a\nb, c"');
  });
  test("a line break, a full-width sign or a semicolon does not start a formula either", () => {
    const csv = auditCsv([entry({ description: "\n=1+1" }), entry({ description: "\uFF1D1+1" }), entry({ description: "x;=1+1" })], new Map());
    expect(csv).toContain(`"'\n=1+1"`);
    expect(csv).toContain(`"'\uFF1D1+1"`);
    expect(csv).toContain('"x;=1+1"');
  });
  test("walks the pages, waits when told too many, and carries on from the same page", async () => {
    const asked: Array<string | null> = [];
    const waited: number[] = [];
    let refused = false;
    const got = await collectAudit(
      async (cursor) => {
        asked.push(cursor);
        if (cursor === "2" && !refused) {
          refused = true;
          throw Object.assign(new Error("slow down"), { status: 429, retryAfterSeconds: 7 });
        }
        return { entries: [entry({ id: `aud_${cursor}` })], cursor: cursor === null ? "2" : null };
      },
      { wait: async (s) => void waited.push(s) },
    );
    expect([asked, waited, got.entries.length, got.more]).toEqual([[null, "2", "2"], [7], 2, false]);
  });
  test("stops at the most it takes, and says there is more", async () => {
    let n = 0;
    const got = await collectAudit(async () => ({ entries: [entry(), entry()], cursor: String(++n) }), { max: 3 });
    expect([got.entries.length, got.more, n]).toEqual([3, true, 2]);
  });
  test("another failure, or being refused without end, is an error, never a short file", async () => {
    await expect(collectAudit(async () => Promise.reject(Object.assign(new Error("x"), { status: 503 })))).rejects.toThrow("x");
    await expect(collectAudit(async () => Promise.reject(Object.assign(new Error("y"), { status: 429 })), { wait: async () => undefined })).rejects.toThrow("y");
  });
});

describe("what a workspace has turned off", () => {
  const code = "turned_off_by_workspace";
  test("is said where it is met, not as a missing permission", () => {
    expect(shareErrorMessage(403, code)).toContain("outside it");
    expect(publishErrorMessage(403, code)).toContain("publishing to the web");
    expect(teamspaceErrorMessage({ status: 403, code }, "No")).toContain("Only owners and admins");
    expect(publishErrorMessage(403)).toContain("Only members");
  });
  test("what is public is counted in words", () => {
    expect(publishedLine({ pages: 0, forms: 0 })).toBeNull();
    expect(publishedLine({ pages: 1, forms: 0 })).toBe("1 page is public.");
    expect(publishedLine({ pages: 3, forms: 1 })).toBe("3 pages and 1 form are public.");
  });
});
