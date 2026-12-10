// KP-6 — the app's rules for the workspace basics: the role the API states,
// renaming, the invitation's address, signing in to accept one, and what the
// invitation screen says.
import { isFirstRun, landingPath } from "@web-console-next/lib/landing";
import { inviteView, joinFailure } from "@web-console-next/lib/invite";
import { buildSidebarNav } from "@web-console-next/lib/nav";
import { loginPathFor, safeRedirectTarget, signInIntentFor } from "@web-console-next/lib/redirect";
import { resolveLanding } from "@web-console-next/lib/resolve-landing";
import { canManageMembers, canRenameWorkspace } from "@web-console-next/lib/roles";
import { invitePath, isInvitePath, isInviteToken } from "@web-console-next/lib/routes";
import { workspaceRename } from "@web-console-next/lib/workspace";

const TOKEN = "ab".repeat(32);
const INVITE = `/invite/${TOKEN}`;

describe("what a role may do, from the role the API states", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["builder", false],
    ["viewer", false],
    ["billing_admin", false],
    [null, false],
    [undefined, false],
  ])("%p may rename and manage members: %p", (role, may) => {
    expect(canRenameWorkspace(role)).toBe(may);
    expect(canManageMembers(role)).toBe(may);
  });

  it("offers Invite members in the sidebar by that role, with nothing asked", () => {
    const ids = (role: string | null) =>
      buildSidebarNav("acme", { canInvite: canManageMembers(role) }).bottom.map((i) => i.id);
    expect(ids("owner")).toEqual(["settings", "invite"]);
    expect(ids("admin")).toEqual(["settings", "invite"]);
    expect(ids("viewer")).toEqual(["settings"]);
    expect(ids(null)).toEqual(["settings"]);
  });
});

describe("workspaceRename", () => {
  it("sends the trimmed name when it changed", () => {
    expect(workspaceRename("Acme", "  Acme & Sons ")).toEqual({ name: "Acme & Sons" });
  });

  it("sends nothing when the name is the saved one", () => {
    expect(workspaceRename("Acme", "Acme")).toBe("unchanged");
    expect(workspaceRename("Acme", " Acme  ")).toBe("unchanged");
  });

  it("refuses what membership would: empty, or over 100 characters", () => {
    expect(workspaceRename("Acme", "")).toBe("invalid");
    expect(workspaceRename("Acme", "   ")).toBe("invalid");
    expect(workspaceRename("Acme", "n".repeat(101))).toBe("invalid");
    expect(workspaceRename("Acme", "n".repeat(100))).toEqual({ name: "n".repeat(100) });
  });
});

describe("an invitation's address", () => {
  it("is /invite/<token>", () => {
    expect(invitePath(TOKEN)).toBe(INVITE);
  });

  it("knows a token: 64 lowercase hex characters", () => {
    expect(isInviteToken(TOKEN)).toBe(true);
    for (const bad of ["", "abc", TOKEN.toUpperCase(), TOKEN + "0", TOKEN.slice(1), "zz".repeat(32), null, undefined]) {
      expect(isInviteToken(bad)).toBe(false);
    }
  });

  it("knows its own path, with a query or a trailing slash, and nothing else", () => {
    expect(isInvitePath(INVITE)).toBe(true);
    expect(isInvitePath(`${INVITE}?x=1`)).toBe(true);
    expect(isInvitePath(`${INVITE}/`)).toBe(true);
    for (const other of ["/invite", "/invite/", "/invite/abc", `${INVITE}/more`, `/w/acme${INVITE}`, `/invited/${TOKEN}`, "/login", null]) {
      expect(isInvitePath(other)).toBe(false);
    }
  });

  it("is a place sign-in may return to", () => {
    expect(safeRedirectTarget(INVITE)).toBe(INVITE);
    expect(loginPathFor(INVITE)).toBe(`/login?next=${encodeURIComponent(INVITE)}`);
    const login = new URL(loginPathFor(INVITE), "http://app.test");
    expect(safeRedirectTarget(login.searchParams.get("next"))).toBe(INVITE);
  });

  it("is still refused when it would leave the origin", () => {
    expect(safeRedirectTarget(`//evil.example${INVITE}`)).toBeNull();
    expect(safeRedirectTarget(`https://evil.example${INVITE}`)).toBeNull();
    expect(safeRedirectTarget(`/\\evil.example${INVITE}`)).toBeNull();
  });
});

describe("signInIntentFor", () => {
  it("is invite when sign-in returns to an invitation", () => {
    expect(signInIntentFor(INVITE)).toBe("invite");
    expect(signInIntentFor(`${INVITE}?x=1`)).toBe("invite");
  });

  it("is nothing for anywhere else, and for a next that would not be followed", () => {
    for (const next of [null, undefined, "", "/", "/w/acme/home", "/invite/abc", `//evil.example${INVITE}`, `https://evil.example${INVITE}`, `/login?next=${INVITE}`]) {
      expect(signInIntentFor(next)).toBeUndefined();
    }
  });
});

describe("landing with an invitation", () => {
  const base = { profileLastSlug: null, localLastSlug: null, welcomed: false };

  it("goes to the invitation even with no workspace: it is how they get one", () => {
    expect(landingPath({ ...base, workspaces: [], next: INVITE })).toBe(INVITE);
  });

  it("goes to the invitation rather than the welcome screen or Home", () => {
    const own = { slug: "ada", createdAt: "2026-01-01T00:00:00Z", role: "owner" };
    expect(landingPath({ ...base, workspaces: [own], next: INVITE })).toBe(INVITE);
    expect(landingPath({ ...base, workspaces: null, next: INVITE })).toBe(INVITE);
  });

  it("still sends an account with no workspace and no invitation to create one", () => {
    expect(landingPath({ ...base, workspaces: [], next: null })).toBe("/create-workspace");
    expect(landingPath({ ...base, workspaces: [], next: "/w/acme/home" })).toBe("/create-workspace");
  });

  it("does not welcome somebody into a workspace they were invited to", () => {
    const ws = (role: string | null | undefined) => [{ slug: "acme", createdAt: "2026-01-01T00:00:00Z", ...(role === undefined ? {} : { role }) }];
    expect(isFirstRun({ ...base, workspaces: ws("owner") })).toBe(true);
    expect(isFirstRun({ ...base, workspaces: ws(undefined) })).toBe(true);
    expect(isFirstRun({ ...base, workspaces: ws("builder") })).toBe(false);
    expect(isFirstRun({ ...base, workspaces: ws("admin") })).toBe(false);
    expect(isFirstRun({ ...base, workspaces: ws(null) })).toBe(false);
    expect(landingPath({ ...base, workspaces: ws("viewer"), next: null })).toBe("/w/acme/home");
  });

  it("resolves to the invitation for a new person who belongs to nothing", async () => {
    const client = {
      auth: { getProfile: async () => ({ user: { id: "usr_1", lastOrgSlug: null } }) },
      organizations: { list: async () => ({ organizations: [] }) },
    };
    expect(await resolveLanding(client, INVITE)).toBe(INVITE);
    expect(await resolveLanding(client, null)).toBe("/create-workspace");
  });
});

describe("inviteView", () => {
  const preview = (over: Record<string, unknown> = {}) => ({
    organizationId: "org_1",
    organizationName: "Acme",
    emailHint: "b***@example.com",
    emailMatches: true,
    status: "pending",
    ...over,
  });
  const view = (over: Partial<Parameters<typeof inviteView>[0]>) =>
    inviteView({ tokenValid: true, loading: false, preview: null, error: null, ...over });

  it("offers to join the workspace by name", () => {
    expect(view({ preview: preview() })).toEqual({ kind: "join", organizationId: "org_1", organizationName: "Acme" });
  });

  it("is loading until the API has answered", () => {
    expect(view({ loading: true })).toEqual({ kind: "loading" });
  });

  it.each([
    ["expired", "This invitation has expired."],
    ["revoked", "This invitation was revoked."],
  ])("says one line for an invitation that is %s", (status, line) => {
    expect(view({ preview: preview({ status }) })).toEqual({ kind: "closed", heading: "Join Acme", line, organizationId: null });
  });

  it("says an accepted invitation is already joined, and points Home at that workspace", () => {
    expect(view({ preview: preview({ status: "accepted" }) })).toEqual({
      kind: "closed",
      heading: "Acme",
      line: "You've already joined this workspace.",
      organizationId: "org_1",
    });
  });

  it("says the invitation was sent to a different email, with the masked address", () => {
    expect(view({ preview: preview({ emailMatches: false }) })).toEqual({
      kind: "closed",
      heading: "Join Acme",
      line: "This invitation was sent to a different email (b***@example.com).",
      organizationId: null,
    });
  });

  it("says one line for a token the API does not know, whatever became of it", () => {
    const gone = { kind: "closed", heading: "Invitation", line: "This invitation is no longer valid.", organizationId: null };
    expect(view({ error: { code: "not_found" } })).toEqual(gone);
    expect(view({ error: { code: "validation_failed" } })).toEqual(gone);
    expect(view({ preview: preview({ status: "something-new" }) })).toMatchObject({ kind: "closed", line: gone.line });
  });

  it("says a link that cannot be a token isn't valid, without asking the API", () => {
    expect(view({ tokenValid: false, loading: true })).toEqual({
      kind: "closed",
      heading: "Invitation",
      line: "This invitation link isn't valid.",
      organizationId: null,
    });
  });

  it("lets a failed request be tried again", () => {
    expect(view({ error: { code: "network_error" } })).toEqual({ kind: "retry", line: "Couldn't load the invitation." });
    expect(view({ error: { code: "rate_limited" } })).toEqual({ kind: "retry", line: "Too many attempts. Wait a minute and try again." });
    expect(view({})).toEqual({ kind: "retry", line: "Couldn't load the invitation." });
  });

  it("keeps every line short and free of exclamation marks", () => {
    const lines = [
      view({ preview: preview({ status: "expired" }) }),
      view({ preview: preview({ status: "revoked" }) }),
      view({ preview: preview({ status: "accepted" }) }),
      view({ preview: preview({ emailMatches: false }) }),
      view({ error: { code: "not_found" } }),
    ].map((v) => (v.kind === "closed" ? v.line : ""));
    for (const line of lines) {
      expect(line.length).toBeGreaterThan(0);
      expect(line.length).toBeLessThan(80);
      expect(line).not.toContain("!");
      expect(line).not.toContain("\n");
    }
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe("joinFailure", () => {
  it("closes on an invitation that can no longer be joined", () => {
    expect(joinFailure({ code: "not_found" })).toEqual({ kind: "closed", line: "This invitation is no longer valid.", alreadyMember: false });
  });

  it("closes, pointing at the workspace, when the person is already a member", () => {
    expect(joinFailure({ code: "conflict" })).toEqual({ kind: "closed", line: "You're already a member of this workspace.", alreadyMember: true });
  });

  it("uses the API's sentence for a member limit", () => {
    expect(joinFailure({ code: "precondition_failed", message: "Member limit reached" })).toMatchObject({ kind: "closed", line: "Member limit reached" });
    expect(joinFailure({ code: "precondition_failed" })).toMatchObject({ kind: "closed", line: "This workspace can't take another member." });
  });

  it("lets a blip be tried again", () => {
    expect(joinFailure({ code: "network_error" }).kind).toBe("retry");
    expect(joinFailure({ code: "rate_limited" }).kind).toBe("retry");
    expect(joinFailure({ code: "internal_error" })).toEqual({ kind: "retry", line: "Couldn't join. Try again." });
  });
});
