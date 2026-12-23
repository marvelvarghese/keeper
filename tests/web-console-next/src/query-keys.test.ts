import { qk } from "@web-console-next/lib/query-keys";

describe("query cache keys (qk)", () => {
  it("produces a stable, equal key for the same resource+scope", () => {
    expect(qk.members("org_1")).toEqual(qk.members("org_1"));
    expect(qk.workspaces()).toEqual(qk.workspaces());
    expect(qk.profile()).toEqual(qk.profile());
  });

  it("scopes keys by workspace so two workspaces never share a cache entry", () => {
    expect(qk.members("org_1")).not.toEqual(qk.members("org_2"));
    expect(qk.invitations("org_1")).not.toEqual(qk.invitations("org_2"));
  });

  it("never collides across resources sharing the same scope id", () => {
    const org = "org_1";
    const keys = [qk.workspaces(), qk.profile(), qk.members(org), qk.invitations(org)].map((k) =>
      JSON.stringify(k),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("holds only what the app reads", () => {
    expect(Object.keys(qk).sort()).toEqual([
      "actionItems",
      "agents",
      "allMeetings",
      "allTeamspaces",
      "apiKeys",
      "audit",
      "auditActors",
      "automationRuns",
      "automations",
      "calendarAccounts",
      "calendarEvents",
      "calendarWeek",
      "chat",
      "chatPrompts",
      "chats",
      "connectedApps",
      "day",
      "enhanceRuns",
      "favorites",
      "followUp",
      "group",
      "groups",
      "guests",
      "imports",
      "invitationPreview",
      "invitations",
      "joinableWorkspaces",
      "knowledge",
      "landedMeetings",
      "library",
      "mailAccounts",
      "mayMakeTeamspaces",
      "meetingBrief",
      "meetingByCalendarEvent",
      "meetingByPage",
      "meetingPeople",
      "meetingPrefs",
      "meetingSearch",
      "meetingSeries",
      "meetingTemplates",
      "meetingVocabulary",
      "meetings",
      "meetingsWeek",
      "members",
      "notePosts",
      "orgDomains",
      "page",
      "pageAccess",
      "pageChildren",
      "pages",
      "profile",
      "recents",
      "recordingCheck",
      "recordingRules",
      "scimTokens",
      "sharedPages",
      "sharedWithMe",
      "slackDestinations",
      "snapshots",
      "ssoConnections",
      "teamspaceKnowledge",
      "teamspaceMembers",
      "teamspaces",
      "templates",
      "todos",
      "transcript",
      "trash",
      "webhookDeliveries",
      "webhookSubscriptions",
      "webhooks",
      "workspaceSettings",
      "workspaces",
    ]);
  });

  it("keys an invitation preview without keeping the whole token in the cache key", () => {
    const token = "ab".repeat(32);
    const key = JSON.stringify(qk.invitationPreview(token));
    expect(key).not.toContain(token);
    expect(qk.invitationPreview(token)).toEqual(qk.invitationPreview(token));
    expect(qk.invitationPreview(token)).not.toEqual(qk.invitationPreview("cd".repeat(32)));
  });

  it("puts every page key under the workspace's pages prefix", () => {
    const prefix = qk.pages("org_1");
    for (const key of [
      qk.pageChildren("org_1", null),
      qk.pageChildren("org_1", "pg_1"),
      qk.page("org_1", "pg_1"),
      qk.favorites("org_1"),
      qk.recents("org_1"),
      qk.trash("org_1"),
      qk.templates("org_1"),
      qk.library("org_1", "edited", false, "all"),
      qk.pageAccess("org_1", "pg_1"),
      qk.sharedPages("org_1"),
      qk.pageChildren("org_1", null, "prj_1"),
      qk.teamspaces("org_1"),
      qk.allTeamspaces("org_1"),
      qk.teamspaceMembers("org_1", "prj_1"),
    ]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix]);
    }
    expect(qk.pageChildren("org_1", null)).toEqual(["pages", "org_1", "children", "root"]);
    expect(qk.pages("org_2")).not.toEqual(prefix);
    // KT-3: one top level per section; under a parent the section says nothing new.
    expect(qk.pageChildren("org_1", null, "prj_1")).toEqual(["pages", "org_1", "children", "root:prj_1"]);
    expect(qk.pageChildren("org_1", "pg_1", "prj_1")).toEqual(qk.pageChildren("org_1", "pg_1"));
  });
});
