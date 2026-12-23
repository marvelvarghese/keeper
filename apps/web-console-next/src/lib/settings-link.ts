/**
 * Settings is a dialog over the app, and its open section is in the address:
 * `?settings=members`. A reload keeps it open, and a link can point at it.
 * Dependency-free.
 */

export const SETTINGS_PARAM = "settings";

export const SETTINGS_SECTIONS = ["account", "meetings", "knowledge", "workspace", "members", "groups", "teamspaces", "security", "recording", "audit", "agents", "integrations", "api", "webhooks", "import"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const SETTINGS_LABELS: Record<SettingsSection, string> = {
  account: "My account",
  meetings: "Meetings and calendars",
  knowledge: "People and tasks",
  workspace: "Workspace",
  members: "Members",
  groups: "Groups",
  teamspaces: "Teamspaces",
  security: "Security",
  recording: "Recording and AI",
  audit: "Audit log",
  agents: "Agents",
  integrations: "Integrations",
  api: "API keys",
  webhooks: "Webhooks",
  import: "Import",
};

/** Sections only owners and admins see (KU-2, KU-3, KT-3, KT-4, KT-5, KU-6, KW-3). */
const MANAGER_SECTIONS: ReadonlySet<SettingsSection> = new Set(["api", "audit", "groups", "integrations", "recording", "security", "teamspaces", "webhooks"]);

/** The sections this workspace role sees, in order. */
export function settingsSectionsFor(role: string | null | undefined): SettingsSection[] {
  const manages = role === "owner" || role === "admin";
  return SETTINGS_SECTIONS.filter((s) => manages || !MANAGER_SECTIONS.has(s));
}

/**
 * The section a `settings` value names: null when the parameter is absent
 * (the dialog is closed), the named section, or My account for a value the app
 * does not know (the dialog still opens).
 */
export function parseSettingsParam(value: string | null | undefined): SettingsSection | null {
  if (value === null || value === undefined) return null;
  const wanted = value.trim().toLowerCase();
  return (SETTINGS_SECTIONS as readonly string[]).includes(wanted)
    ? (wanted as SettingsSection)
    : "account";
}

/**
 * The address with Settings open on `section`, or closed for null. Every
 * other query parameter is kept.
 */
export function settingsHref(
  pathname: string,
  search: string,
  section: SettingsSection | null,
): string {
  const params = new URLSearchParams(search);
  if (section) params.set(SETTINGS_PARAM, section);
  else params.delete(SETTINGS_PARAM);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
