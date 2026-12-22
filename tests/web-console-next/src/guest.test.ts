// KS-8: guests — the share link, the guest frame and where a guest lands (src/lib/guest.ts, landing.ts).

import {
  guestLandingPath,
  guestRedirect,
  guestWorkspaceFor,
  guestWorkspaces,
  parseSharedPath,
  sharedLinkTarget,
  sharedPath,
} from "@web-console-next/lib/guest";
import { landingPath } from "@web-console-next/lib/landing";
import { resolveLanding } from "@web-console-next/lib/resolve-landing";

const ORG = "org_" + "a".repeat(32);
const OTHER = "org_" + "b".repeat(32);
const PAGE = "pg_" + "1".repeat(32);
const SUB = "pg_" + "2".repeat(32);

const acme = { orgId: ORG, name: "Acme", slug: "acme", pages: [{ id: PAGE, title: "Plans", icon: null, role: "comment" }] };
const mine = { id: OTHER, slug: "mine", createdAt: "2026-01-01T00:00:00Z" };

describe("the share link", () => {
  it("parses /shared/<org>/<page> and nothing else", () => {
    expect(parseSharedPath(sharedPath(ORG, PAGE))).toEqual({ orgId: ORG, pageId: PAGE });
    expect(parseSharedPath(`/shared/${ORG}/${PAGE}/`)).toEqual({ orgId: ORG, pageId: PAGE });
    expect(parseSharedPath(`/shared/${ORG}`)).toBeNull();
    expect(parseSharedPath(`/shared/acme/${PAGE}`)).toBeNull();
    expect(parseSharedPath(`/shared/${ORG}/${PAGE}/x`)).toBeNull();
  });

  it("sends a member to the page, a guest to the same page in the guest frame, anyone else nowhere", () => {
    const link = { orgId: ORG, pageId: SUB };
    expect(sharedLinkTarget(link, [{ id: ORG, slug: "acme" }], [acme])).toEqual({ kind: "member", path: `/w/acme/p/${SUB}` });
    expect(sharedLinkTarget(link, [mine], [acme])).toEqual({ kind: "guest", path: `/w/acme/p/${SUB}` });
    expect(sharedLinkTarget(link, [mine], [])).toEqual({ kind: "none" });
    expect(sharedLinkTarget(link, [mine], null)).toEqual({ kind: "none" });
  });
});

describe("the guest frame", () => {
  it("is for a workspace shared-with-me lists and the person is not a member of", () => {
    expect(guestWorkspaceFor("acme", [mine], [acme])).toBe(acme);
    expect(guestWorkspaceFor("acme", [{ id: ORG, slug: "acme" }], [acme])).toBeNull();
    expect(guestWorkspaceFor("other", [mine], [acme])).toBeNull();
    expect(guestWorkspaceFor("acme", [mine], [{ ...acme, pages: [] }])).toBeNull();
    expect(guestWorkspaceFor("acme", [mine], null)).toBeNull();
  });

  it("opens pages only: Home or Pages goes to the first shared page", () => {
    expect(guestRedirect(acme, null)).toBe(`/w/acme/p/${PAGE}`);
    expect(guestRedirect(acme, SUB)).toBeNull();
  });

  it("lists the switcher's guest workspaces, not the person's own", () => {
    expect(guestWorkspaces([mine], [acme, { ...acme, orgId: OTHER, slug: "mine" }])).toEqual([acme]);
  });
});

describe("where a guest lands", () => {
  const input = { profileLastSlug: null, localLastSlug: null, welcomed: true, next: null };

  it("with no workspace, the first page shared with them; with none shared, create one", () => {
    expect(guestLandingPath([acme])).toBe(`/w/acme/p/${PAGE}`);
    expect(guestLandingPath([])).toBeNull();
    expect(landingPath({ ...input, workspaces: [], guestPath: `/w/acme/p/${PAGE}` })).toBe(`/w/acme/p/${PAGE}`);
    expect(landingPath({ ...input, workspaces: [] })).toBe("/create-workspace");
  });

  it("a share link is followed even with no workspace; a member still goes Home", () => {
    expect(landingPath({ ...input, workspaces: [], next: sharedPath(ORG, PAGE) })).toBe(sharedPath(ORG, PAGE));
    expect(landingPath({ ...input, workspaces: [mine], guestPath: `/w/acme/p/${PAGE}` })).toBe("/w/mine/home");
  });

  it("resolveLanding asks what was shared only when the person has no workspace", async () => {
    let asked = 0;
    const client = (organizations: typeof mine[]) => ({
      auth: { getProfile: async () => ({ user: { id: "usr_1", lastOrgSlug: null } }) },
      organizations: { list: async () => ({ organizations }) },
      sharing: {
        sharedWithMe: async () => {
          asked += 1;
          return { workspaces: [acme] };
        },
      },
    });
    expect(await resolveLanding(client([]))).toBe(`/w/acme/p/${PAGE}`);
    expect(asked).toBe(1);
    expect(await resolveLanding(client([{ ...mine, role: "owner" } as typeof mine]))).not.toContain("/p/");
    expect(asked).toBe(1);
  });
});

// ── The independent review of KS-8 ───────────────────────────

import { guestHoldsScreen } from "@/lib/guest";

describe("KS-8 review", () => {
  test("a share link whose lookup failed says so instead of 'not shared'", () => {
    const link = { orgId: "org_1", pageId: "pg_1" };
    expect(sharedLinkTarget(link, [], null, { failed: true })).toEqual({ kind: "error" });
    expect(sharedLinkTarget(link, [], [])).toEqual({ kind: "none" });
  });

  test("the guest frame shows no screen while it is about to move the guest to a page", () => {
    const guest = { orgId: "org_1", name: "Acme", slug: "acme", pages: [{ id: "pg_1", title: "P", icon: null, role: "view" as const }] };
    expect(guestHoldsScreen(guest, null)).toBe(true);
    expect(guestHoldsScreen(guest, "pg_1")).toBe(false);
    expect(guestHoldsScreen(null, null)).toBe(false);
  });
});
