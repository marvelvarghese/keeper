import {
  SETTINGS_LABELS,
  SETTINGS_SECTIONS,
  parseSettingsParam,
  settingsHref,
  settingsSectionsFor,
} from "@web-console-next/lib/settings-link";

describe("the sections of Settings", () => {
  it("are My account, Meetings and calendars (KG-25), Workspace, Members, Agents and Import (KR-5)", () => {
    expect(SETTINGS_SECTIONS.map((s) => SETTINGS_LABELS[s])).toEqual([
      "My account",
      "Meetings and calendars",
      "People and tasks",
      "Workspace",
      "Members",
      "Groups",
      "Teamspaces",
      "Security",
      "Recording and AI",
      "Audit log",
      "Agents",
      "Integrations",
      "API keys",
      "Webhooks",
      "Import",
    ]);
  });
});

describe("settingsSectionsFor (KU-2)", () => {
  it("keeps API keys, Groups (KT-4), Teamspaces (KT-3), Security and the audit log (KT-5) to owners and admins", () => {
    expect(settingsSectionsFor("owner")).toEqual([...SETTINGS_SECTIONS]);
    for (const section of ["api", "audit", "groups", "recording", "security", "teamspaces", "webhooks"]) {
      expect(settingsSectionsFor("admin")).toContain(section);
      for (const role of ["builder", "viewer", "billing_admin", null, undefined]) expect(settingsSectionsFor(role)).not.toContain(section);
    }
  });
});

describe("parseSettingsParam", () => {
  it("is closed when the parameter is absent", () => {
    expect(parseSettingsParam(null)).toBeNull();
    expect(parseSettingsParam(undefined)).toBeNull();
  });
  it("opens the named section", () => {
    expect(parseSettingsParam("account")).toBe("account");
    expect(parseSettingsParam("workspace")).toBe("workspace");
    expect(parseSettingsParam("members")).toBe("members");
    expect(parseSettingsParam(" Members ")).toBe("members");
  });
  it("opens My account for a value it does not know", () => {
    expect(parseSettingsParam("")).toBe("account");
    expect(parseSettingsParam("billing")).toBe("account");
    expect(parseSettingsParam("<script>")).toBe("account");
  });
});

describe("settingsHref", () => {
  it("opens Settings on a section", () => {
    expect(settingsHref("/w/acme/home", "", "members")).toBe("/w/acme/home?settings=members");
  });
  it("switches section in place", () => {
    expect(settingsHref("/w/acme/home", "?settings=account", "workspace")).toBe("/w/acme/home?settings=workspace");
  });
  it("closes Settings and leaves a clean address", () => {
    expect(settingsHref("/w/acme/home", "?settings=members", null)).toBe("/w/acme/home");
  });
  it("keeps every other parameter", () => {
    expect(settingsHref("/w/acme/p_1", "?v=table&settings=members", null)).toBe("/w/acme/p_1?v=table");
    expect(settingsHref("/w/acme/p_1", "?v=table", "account")).toBe("/w/acme/p_1?v=table&settings=account");
  });
  it("round-trips with parseSettingsParam", () => {
    for (const section of SETTINGS_SECTIONS) {
      const url = new URL(settingsHref("/w/acme/home", "", section), "http://app.test");
      expect(parseSettingsParam(url.searchParams.get("settings"))).toBe(section);
    }
  });
});
