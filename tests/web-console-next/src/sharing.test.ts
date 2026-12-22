// KS-8: the Share dialog's access list, as data (src/lib/sharing.ts).

import {
  accessRows,
  guestRows,
  invitee,
  peopleRows,
  restrictedHere,
  roleLabel,
  shareErrorMessage,
  suggestMembers,
  workspaceChange,
  workspaceRow,
  type AccessEntryLike,
  type AccessLike,
} from "@web-console-next/lib/sharing";

const ADA = { userId: "usr_a", name: "Ada Lovelace", email: "ada@acme.test" };
const BO = { userId: "usr_b", name: "Bo", email: "bo@acme.test" };
const members = [ADA, BO];

const entry = (over: Partial<AccessEntryLike>): AccessEntryLike => ({
  grantId: "grt_1",
  principal: { userId: ADA.userId },
  role: "edit",
  from: "pg_here",
  fromTitle: "Plans",
  inherited: false,
  ...over,
});

const access = (over: Partial<AccessLike> = {}): AccessLike => ({
  level: "full",
  canShare: true,
  restricted: null,
  entries: [],
  ...over,
});

describe("role labels", () => {
  it("names each role, no access and by-role", () => {
    expect(["full", "edit", "comment", "view", "none", "inherit"].map((v) => roleLabel(v as never))).toEqual([
      "Full access",
      "Can edit",
      "Can comment",
      "Can view",
      "No access",
      "By role",
    ]);
  });
});

describe("the workspace row", () => {
  it("inherits on an unrestricted page; its menu restricts with No access", () => {
    const row = workspaceRow(access(), "Acme");
    expect(row).toMatchObject({ label: "Everyone at Acme", value: "inherit", from: null });
    expect(row.menu).toEqual({ kind: "change", options: ["inherit", "none"], remove: false });
    expect(workspaceChange(row, false, "none")).toEqual({ kind: "restrict" });
    expect(workspaceChange(row, false, "inherit")).toBeNull();
  });

  it("reads No access on a page restricted here with no workspace grant; a role grants it, By role unrestricts", () => {
    const a = access({ restricted: { pageId: "pg_here", title: "Plans", inherited: false } });
    const row = workspaceRow(a, "Acme");
    expect(row.value).toBe("none");
    expect(row.menu).toEqual({ kind: "change", options: ["full", "edit", "comment", "view", "none", "inherit"], remove: false });
    expect(restrictedHere(a)).toBe(true);
    expect(workspaceChange(row, true, "view")).toEqual({ kind: "grant", role: "view" });
    expect(workspaceChange(row, true, "inherit")).toEqual({ kind: "unrestrict" });
    expect(workspaceChange(row, true, "none")).toBeNull();
  });

  it("shows the workspace's grant on a restricted page; No access removes it", () => {
    const a = access({
      restricted: { pageId: "pg_here", title: "Plans", inherited: false },
      entries: [entry({ grantId: "grt_ws", principal: { workspace: true }, role: "comment" })],
    });
    const row = workspaceRow(a, "Acme");
    expect(row.value).toBe("comment");
    expect(workspaceChange(row, true, "none")).toEqual({ kind: "revoke", grantId: "grt_ws" });
  });

  it("restricted above: inherited, and its menu names where to change it", () => {
    const a = access({ restricted: { pageId: "pg_top", title: "Secret", inherited: true } });
    const row = workspaceRow(a, "Acme");
    expect(row).toMatchObject({ value: "none", from: "from Secret" });
    expect(row.menu).toEqual({ kind: "inherited", fromPageId: "pg_top", fromTitle: "Secret" });
    expect(restrictedHere(a)).toBe(false);
  });
});

describe("people rows", () => {
  it("names members, keeps emails, puts the page's own first and marks inherited ones with their page", () => {
    const rows = peopleRows(
      access({
        entries: [
          entry({ grantId: "grt_up", principal: { userId: BO.userId }, role: "view", from: "pg_top", fromTitle: "", inherited: true }),
          entry({ grantId: "grt_a", principal: { userId: ADA.userId }, role: "edit" }),
          entry({ grantId: "grt_g", principal: { email: "guest@example.com" }, role: "comment" }),
          entry({ grantId: "grt_ws", principal: { workspace: true }, role: "view" }),
        ],
      }),
      members,
    );
    expect(rows.map((r) => [r.label, r.detail, r.value, r.from])).toEqual([
      ["Ada Lovelace", "ada@acme.test", "edit", null],
      ["guest@example.com", null, "comment", null],
      ["Bo", "bo@acme.test", "view", "from Untitled"],
    ]);
    expect(rows[0]!.menu).toEqual({ kind: "change", options: ["full", "edit", "comment", "view"], remove: true });
    expect(rows[2]!.menu).toEqual({ kind: "inherited", fromPageId: "pg_top", fromTitle: "Untitled" });
  });

  it("never shows a raw id: a grant to someone no longer listed reads as a former member", () => {
    const rows = peopleRows(access({ entries: [entry({ principal: { userId: "usr_gone" } })] }), members);
    expect(rows[0]!.label).toBe("A former member");
  });

  it("is read-only for a caller who cannot share: no row offers a menu", () => {
    const a = access({
      canShare: false,
      level: "edit",
      entries: [entry({}), entry({ grantId: "grt_up", inherited: true, from: "pg_top" })],
    });
    expect(accessRows(a, "Acme", members).map((r) => r.menu.kind)).toEqual(["none", "none", "none"]);
  });

  it("lists the workspace first", () => {
    expect(accessRows(access({ entries: [entry({})] }), "Acme", members).map((r) => r.kind)).toEqual(["workspace", "member"]);
  });
});

describe("inviting", () => {
  it("suggests members by name or email, leaving out those already on the page", () => {
    expect(suggestMembers("acme", members, null).map((m) => m.userId)).toEqual(["usr_a", "usr_b"]);
    expect(suggestMembers("ada", members, access({ entries: [entry({})] }))).toEqual([]);
    expect(suggestMembers("  ", members, null)).toEqual([]);
  });

  it("shares with the picked member, a member by their email, or an email; anything else is a line to show", () => {
    expect(invitee("Ada", ADA, members)).toEqual({ principal: { userId: "usr_a" } });
    expect(invitee(" BO@acme.test ", null, members)).toEqual({ principal: { userId: "usr_b" } });
    expect(invitee("Guest@Example.com", null, members)).toEqual({ principal: { email: "guest@example.com" } });
    expect(invitee("Ada", null, members)).toEqual({ error: "Pick a member, or type an email address" });
    expect(invitee("", null, members)).toEqual({ error: "Type an email or a name" });
  });

  it("explains the API's refusals", () => {
    expect(shareErrorMessage(409)).toBe("A restricted page keeps someone with full access");
    expect(shareErrorMessage(403)).toBe("Only a member can restrict a page");
    expect(shareErrorMessage(500)).toBe("Couldn't change who has access");
  });
});

describe("guests in Settings → Members", () => {
  it("sorts by email and counts pages", () => {
    expect(guestRows([{ email: "z@x.co", pages: 1 }, { email: "a@x.co", pages: 3 }])).toEqual([
      { email: "a@x.co", pages: "3 pages" },
      { email: "z@x.co", pages: "1 page" },
    ]);
  });
});

// ── The independent review of KS-8 ───────────────────────────

import { keysAfterSharingChange } from "@/lib/sharing";

describe("KS-8 review", () => {
  const guestAccess = {
    level: "full" as const,
    canShare: true,
    restricted: null,
    entries: [
      { grantId: "grt_1", principal: { userId: "usr_someone" }, role: "edit" as const, from: "pg_1", fromTitle: "P", inherited: false },
      { grantId: "grt_2", principal: { email: "g@example.com" }, role: "full" as const, from: "pg_1", fromTitle: "P", inherited: false },
    ],
  };

  test("a guest with full access gets no workspace choices, and members they cannot list are not called former", () => {
    const rows = accessRows(guestAccess, "Acme", [], { guest: true });
    expect(rows[0]!.menu).toEqual({ kind: "none" });
    expect(rows[1]!.label).toBe("A workspace member");
    // A member still gets the workspace's choices, and an unknown id is a former member.
    const memberRows = accessRows(guestAccess, "Acme", []);
    expect(memberRows[0]!.menu.kind).toBe("change");
    expect(memberRows[1]!.label).toBe("A former member");
  });

  test("a sharing change refreshes the pages and the guests list", () => {
    expect(keysAfterSharingChange("org_1")).toEqual([["pages", "org_1"], ["guests", "org_1"]]);
  });
});
