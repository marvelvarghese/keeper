import { buildSidebarNav, isNavActive, screenTitle } from "@web-console-next/lib/nav";
import {
  CREATE_WORKSPACE_PATH,
  LOGIN_PATH,
  WELCOME_PATH,
  workspaceHomePath,
  workspacePath,
} from "@web-console-next/lib/routes";

describe("routes", () => {
  it("puts a workspace's screens under /w/<slug>", () => {
    expect(workspacePath("acme")).toBe("/w/acme");
    expect(workspaceHomePath("acme")).toBe("/w/acme/home");
  });
  it("keeps the screens before the app at the root", () => {
    expect([LOGIN_PATH, WELCOME_PATH, CREATE_WORKSPACE_PATH]).toEqual(["/login", "/welcome", "/create-workspace"]);
  });
});

describe("buildSidebarNav", () => {
  const nav = buildSidebarNav("acme", { canInvite: true });

  it("is New note, Search, Chat (KH-3), Home, Inbox, New meeting and Meetings above the page tree, Settings and Invite members below it", () => {
    expect(nav.top.map((i) => i.label)).toEqual(["New note", "Search", "Chat", "Home", "Inbox", "New meeting", "Meetings"]);
    expect(nav.bottom.map((i) => i.label)).toEqual(["Settings", "Invite members"]);
  });

  it("has two addresses, Home and Meetings (KG-24), in this workspace", () => {
    const links = [...nav.top, ...nav.bottom].filter((i) => i.kind === "link");
    expect(links).toEqual([
      { id: "home", kind: "link", label: "Home", icon: "home", href: "/w/acme/home" },
      { id: "meetings", kind: "link", label: "Meetings", icon: "meetings", href: "/w/acme/meetings" },
    ]);
  });

  it("makes a new note, search, the inbox (KC-9), a new meeting, settings and inviting things the frame does", () => {
    const actions = [...nav.top, ...nav.bottom].filter((i) => i.kind === "action").map((i) => i.id);
    expect(actions).toEqual(["note", "search", "chat", "inbox", "meeting", "settings", "invite"]);
  });

  it("offers Invite members only to somebody who may invite", () => {
    const viewer = buildSidebarNav("acme", { canInvite: false });
    expect(viewer.bottom.map((i) => i.label)).toEqual(["Settings"]);
    expect(viewer.top).toEqual(nav.top);
  });

  it("has no trace of the baseline's console", () => {
    const text = JSON.stringify(nav).toLowerCase();
    for (const gone of ["project", "billing", "usage", "webhook", "api key", "audit", "/orgs"]) {
      expect(text).not.toContain(gone);
    }
  });
});

describe("isNavActive", () => {
  it("is the link itself, and anything inside it", () => {
    expect(isNavActive("/w/acme/home", "/w/acme/home")).toBe(true);
    expect(isNavActive("/w/acme/home/", "/w/acme/home")).toBe(true);
    expect(isNavActive("/w/acme/home/sub", "/w/acme/home")).toBe(true);
  });
  it("is not a neighbour or another workspace", () => {
    expect(isNavActive("/w/acme/homework", "/w/acme/home")).toBe(false);
    expect(isNavActive("/w/other/home", "/w/acme/home")).toBe(false);
  });
});

describe("screenTitle", () => {
  it("names Home", () => {
    expect(screenTitle("/w/acme/home")).toBe("Home");
  });
  it("is empty for an address it does not know", () => {
    expect(screenTitle("/w/acme")).toBe("");
    expect(screenTitle("/w/acme/p_123")).toBe("");
    expect(screenTitle("/login")).toBe("");
  });
});
