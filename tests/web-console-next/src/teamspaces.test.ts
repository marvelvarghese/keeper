import type { PublicTeamspace } from "@saas/contracts/pages";
import {
  ADDABLE_SHOWN,
  accessHint,
  accessLabel,
  addablePeople,
  canAddPages,
  canMakeTeamspaces,
  directoryAction,
  directoryTeamspaces,
  moveTargets,
  settingsTeamspaces,
  showWorkspaceSection,
  sidebarTeamspaces,
  teamspaceErrorMessage,
  teamspaceRoleLabel,
} from "@web-console-next/lib/teamspaces";

// keeper-teams KT-3: what the sidebar, the directory, Settings and "Move to" show.

function teamspace(name: string, over: Partial<PublicTeamspace> = {}): PublicTeamspace {
  return {
    id: `prj_${name.toLowerCase()}`,
    name,
    icon: null,
    access: "open",
    defaultRole: "project_builder",
    position: "a0",
    createdAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
    joined: true,
    level: "edit",
    canManage: false,
    ...over,
  };
}
const names = (list: readonly { name: string }[]) => list.map((t) => t.name);

const ALL = [
  teamspace("Zeta", { position: "Zz" }),
  teamspace("Design", { position: "a1", level: "view" }),
  teamspace("Beta", { position: "a0" }),
  teamspace("Sales", { joined: false, level: "view" }),
  teamspace("Legal", { joined: false, access: "closed", level: "none" }),
  teamspace("Old", { archivedAt: "2026-12-10T00:00:00.000Z" }),
];

describe("which teamspaces show where", () => {
  it("the sidebar holds the member's own, in the server's order, archived ones left out", () => {
    expect(names(sidebarTeamspaces(ALL))).toEqual(["Zeta", "Beta", "Design"]);
    expect(sidebarTeamspaces(undefined)).toEqual([]);
  });
  it("the directory holds every live one the server named, by name", () => {
    expect(names(directoryTeamspaces(ALL))).toEqual(["Beta", "Design", "Legal", "Sales", "Zeta"]);
  });
  it("Settings holds them all, archived ones last", () => {
    expect(names(settingsTeamspaces(ALL))).toEqual(["Beta", "Design", "Legal", "Sales", "Zeta", "Old"]);
  });
  it("the workspace's own section is there until a teamspace is, then while it holds pages", () => {
    expect(showWorkspaceSection(0, [])).toBe(true);
    expect(showWorkspaceSection(2, [])).toBe(false);
    expect(showWorkspaceSection(2, [{}])).toBe(true);
    // Loading, or it failed: say so in the section rather than hide it.
    expect(showWorkspaceSection(2, undefined)).toBe(true);
  });
});

describe("the directory's offer", () => {
  it("is Join for an open one, and an owner to ask otherwise", () => {
    expect(directoryAction({ joined: true, access: "private" }, true)).toBe("joined");
    expect(directoryAction({ joined: false, access: "open" }, true)).toBe("join");
    expect(directoryAction({ joined: false, access: "closed" }, true)).toBe("ask");
    expect(directoryAction({ joined: false, access: "open" }, false)).toBe("ask");
  });
  it("follows the policy: viewers neither make nor join", () => {
    expect(["owner", "admin", "builder"].every((r) => canMakeTeamspaces(r))).toBe(true);
    for (const role of ["viewer", "billing_admin", null, undefined]) expect(canMakeTeamspaces(role)).toBe(false);
  });
});

describe("Move to", () => {
  const targets = (page: { parentId: string | null; teamspaceId: string | null; kind: "page" | "database" | "row" }, all = ALL) => moveTargets(page, all).map((t) => t.label);
  it("offers the sections the member can write in, but where the page is", () => {
    expect(targets({ parentId: null, teamspaceId: null, kind: "page" })).toEqual(["Zeta", "Beta"]);
    expect(targets({ parentId: null, teamspaceId: "prj_beta", kind: "database" })).toEqual(["Zeta", "Workspace"]);
    // A page inside another can go to the top of its own section.
    expect(targets({ parentId: "pg_1", teamspaceId: "prj_beta", kind: "page" })).toEqual(["Zeta", "Beta", "Workspace"]);
  });
  it("offers nothing for a row, nor when there is only the workspace", () => {
    expect(targets({ parentId: "pg_1", teamspaceId: null, kind: "row" })).toEqual([]);
    expect(targets({ parentId: "pg_1", teamspaceId: null, kind: "page" }, [])).toEqual([]);
    expect(targets({ parentId: null, teamspaceId: null, kind: "page" }, [teamspace("Design", { level: "view" })])).toEqual([]);
  });
  it("a page's way out of a teamspace the member can only read stays the workspace", () => {
    expect(targets({ parentId: null, teamspaceId: "prj_design", kind: "page" }, [teamspace("Design", { level: "view" })])).toEqual(["Workspace"]);
  });
  it("adding at the top needs edit, and a teamspace that is not archived", () => {
    expect(canAddPages({ level: "edit", archivedAt: null })).toBe(true);
    expect(canAddPages({ level: "view", archivedAt: null })).toBe(false);
    expect(canAddPages({ level: "full", archivedAt: "2026-12-10T00:00:00.000Z" })).toBe(false);
  });
});

describe("people to add", () => {
  const person = (id: string, displayName: string | null, email: string | null, over = {}) => ({ subjectType: "user", subjectId: id, status: "active", displayName, email, ...over });
  const members = [
    person("usr_1", "Ada", "ada@example.test"),
    person("usr_2", "Alan", "alan@example.test"),
    person("usr_3", null, "ab@example.test"),
    person("usr_4", "Abel", "abel@example.test", { status: "removed" }),
    person("sp_1", "Agent", null, { subjectType: "service_principal" }),
  ];
  it("matches names and emails, leaving out who is in it, who left and who is no person", () => {
    expect(addablePeople("a", members, new Set(["usr_2"]))).toEqual([
      { subjectId: "usr_3", name: "ab@example.test", detail: null },
      { subjectId: "usr_1", name: "Ada", detail: "ada@example.test" },
    ]);
    expect(addablePeople(" ALAN@ ", members, new Set())).toHaveLength(1);
  });
  it("offers nobody before anything is typed, and a few at a time", () => {
    expect(addablePeople("  ", members, new Set())).toEqual([]);
    const many = Array.from({ length: 30 }, (_, i) => person(`usr_${i}`, `Person ${i}`, null));
    expect(addablePeople("person", many, new Set())).toHaveLength(ADDABLE_SHOWN);
  });
});

describe("words", () => {
  it("names access and roles, and shows an unknown value as it came", () => {
    expect([accessLabel("open"), accessLabel("closed"), accessLabel("private"), accessLabel("new")]).toEqual(["Open", "Closed", "Private", "new"]);
    expect(accessHint("private")).toMatch(/only its members/i);
    expect(accessHint("new")).toBe("");
    expect([teamspaceRoleLabel("project_admin"), teamspaceRoleLabel("project_builder"), teamspaceRoleLabel("project_viewer"), teamspaceRoleLabel("x")]).toEqual(["Owner", "Can edit", "Can view", "x"]);
  });
  it("says why a change was refused when the API said", () => {
    expect(teamspaceErrorMessage({ status: 409, details: { reason: "last_owner" } }, "No")).toMatch(/keeps an owner/);
    expect(teamspaceErrorMessage({ status: 404 }, "No")).toMatch(/can't change/);
    expect(teamspaceErrorMessage({ code: "rate_limited" }, "No")).toMatch(/moment/);
    expect(teamspaceErrorMessage(new Error("x"), "No")).toBe("No");
    expect(teamspaceErrorMessage(null, "No")).toBe("No");
  });
});
