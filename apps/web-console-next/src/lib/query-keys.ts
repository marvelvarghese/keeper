/**
 * Stable react-query cache keys.
 *
 * Dependency-free (no React, no react-query) so the key composition is
 * unit-testable in isolation. One factory per resource; the id args already
 * encode the workspace scope, so keys never collide across resources, and the
 * same resource+scope always produces an equal key (shared cache entry).
 */
export const qk = {
  /** The signed-in person's workspaces (organizations on the wire). */
  workspaces: () => ["workspaces"] as const,
  profile: () => ["profile"] as const,
  /** KU-8: the apps signed in as this person (My account). */
  connectedApps: () => ["connected-apps"] as const,
  members: (orgId: string) => ["members", orgId] as const,
  groups: (orgId: string) => ["groups", orgId] as const,
  group: (orgId: string, groupId: string) => ["groups", orgId, groupId] as const,
  invitations: (orgId: string) => ["invitations", orgId] as const,
  /** What an invitation link is for. Keyed by a short prefix, never the whole token. */
  invitationPreview: (token: string) => ["invitationPreview", token.slice(0, 12)] as const,
  /** Everything about a workspace's pages; invalidating it refreshes them all. */
  pages: (orgId: string) => ["pages", orgId] as const,
  /**
   * One parent's children, cursor-paged. The top level is one list per section
   * (KT-3): `"root"` for the workspace's own, `"root:prj_…"` for a teamspace.
   */
  pageChildren: (orgId: string, parentId: string | null, teamspaceId: string | null = null) =>
    ["pages", orgId, "children", parentId ?? (teamspaceId ? `root:${teamspaceId}` : "root")] as const,
  /** KT-3: the teamspaces the member sees. Under pages: a change to one changes which pages there are. */
  teamspaces: (orgId: string) => ["pages", orgId, "teamspaces"] as const,
  /** KT-3: Settings → Teamspaces, every teamspace of the workspace (owners and admins). */
  mayMakeTeamspaces: (orgId: string) => ["pages", orgId, "may-make-teamspaces"] as const,
  allTeamspaces: (orgId: string) => ["pages", orgId, "all-teamspaces"] as const,
  teamspaceMembers: (orgId: string, teamspaceId: string) => ["pages", orgId, "teamspace-members", teamspaceId] as const,
  /** One page and its breadcrumb. */
  page: (orgId: string, pageId: string) => ["pages", orgId, "page", pageId] as const,
  favorites: (orgId: string) => ["pages", orgId, "favorites"] as const,
  /** KS-8: who has access to a page and why (the Share dialog). */
  pageAccess: (orgId: string, pageId: string) => ["pages", orgId, "access", pageId] as const,
  /** KS-8: pages granted to the member whose parent they cannot open (the sidebar's Shared). */
  sharedPages: (orgId: string) => ["pages", orgId, "shared"] as const,
  /** KS-8: what was shared with the signed-in person, across workspaces (a guest's way in). */
  sharedWithMe: () => ["shared-with-me"] as const,
  /** KS-8: a workspace's guests (owners and admins). */
  guests: (orgId: string) => ["guests", orgId] as const,
  recents: (orgId: string) => ["pages", orgId, "recents"] as const,
  trash: (orgId: string) => ["pages", orgId, "trash"] as const,
  /** KR-7: the workspace's templates the member can open. Under pages: a rename refreshes it. */
  templates: (orgId: string) => ["pages", orgId, "templates"] as const,
  /** KG-23: the library, one key per sort, "created by me" and section. */
  library: (orgId: string, sort: string, mine: boolean, section: string) =>
    ["pages", orgId, "library", sort, mine ? "mine" : "all", section] as const,
  agents: (orgId: string) => ["agents", orgId] as const,
  apiKeys: (orgId: string) => ["api-keys", orgId] as const,
  /** KT-5: Settings → Audit log, by filters, and the names of agents and keys in it. */
  audit: (orgId: string, filters: object) => ["audit", orgId, filters] as const,
  auditActors: (orgId: string) => ["audit-actors", orgId] as const,
  /** KT-5: Settings → Security. */
  workspaceSettings: (orgId: string) => ["workspace-settings", orgId] as const,
  /** KT-6: Settings → Security, email domains and identity providers; and what the person may join by email. */
  orgDomains: (orgId: string) => ["org-domains", orgId] as const,
  scimTokens: (orgId: string) => ["scim-tokens", orgId] as const,
  ssoConnections: (orgId: string) => ["sso-connections", orgId] as const,
  joinableWorkspaces: () => ["joinable-workspaces"] as const,
  /** KE-1: the member's own People, Companies and Tasks. */
  knowledge: (orgId: string) => ["knowledge", orgId] as const,
  /** KE-4: a teamspace's own Tasks. */
  teamspaceKnowledge: (orgId: string, teamspaceId: string) => ["knowledge", orgId, "teamspace", teamspaceId] as const,
  /** KE-4: a meeting's action items, by when its notes were last written. */
  actionItems: (orgId: string, meetingId: string, notesAt: string | null) => ["meetings", orgId, "action-items", meetingId, notesAt ?? ""] as const,
  /** KE-6: the brief before a meeting, by its invite. */
  meetingBrief: (orgId: string, eventKey: string, invite: string, ask: boolean) => ["meetings", orgId, "brief", eventKey, invite, ask] as const,
  /** KX-2: the member's own draft of a follow-up to a page. Never kept on the device. */
  followUp: (orgId: string, pageId: string) => ["follow-ups", orgId, pageId] as const,
  /** KE-2: past meetings whose people could be added. */
  meetingPeople: (orgId: string) => ["knowledge", orgId, "past-meetings"] as const,
  /** KH-3: the member's own conversations with the chat, and one with its messages. */
  chats: (orgId: string) => ["chats", orgId] as const,
  /** KH-5: outside `chats`, which is read again after every answer. */
  chatPrompts: (orgId: string) => ["chat-prompts", orgId] as const,
  chat: (orgId: string, chatId: string) => ["chats", orgId, chatId] as const,
  webhooks: (orgId: string) => ["webhooks", orgId] as const,
  /** KU-6: the Slack channels automations can post to. */
  slackDestinations: (orgId: string) => ["slack-destinations", orgId] as const,
  /** KX-6: where the meeting notes of a teamspace, or of the member's own recurring meeting, are posted. */
  notePosts: (orgId: string, scope: string) => ["note-posts", orgId, scope] as const,
  webhookSubscriptions: (orgId: string, endpointId: string) => ["webhooks", orgId, endpointId, "subscriptions"] as const,
  webhookDeliveries: (orgId: string, endpointId: string) => ["webhooks", orgId, endpointId, "deliveries"] as const,
  /** KU-5: a database's automations, and one automation's runs. */
  automations: (orgId: string, databaseId: string) => ["automations", orgId, databaseId] as const,
  automationRuns: (orgId: string, databaseId: string, automationId: string) => ["automations", orgId, databaseId, automationId, "runs"] as const,
  /** KR-5: the signed-in member's imports in a workspace. */
  imports: (orgId: string) => ["imports", orgId] as const,
  /** Everything about a workspace's meetings (KG-5). */
  meetings: (orgId: string) => ["meetings", orgId] as const,
  /** The meeting a page holds, or null for an ordinary page. */
  meetingByPage: (orgId: string, pageId: string) => ["meetings", orgId, "page", pageId] as const,
  /** KP-16: a meeting's recent Enhance runs, newest first. */
  enhanceRuns: (orgId: string, meetingId: string) => ["meetings", orgId, "enhance-runs", meetingId] as const,
  /** The workspace's meeting templates, built-ins first (KG-8). */
  meetingTemplates: (orgId: string) => ["meetings", orgId, "templates"] as const,
  /** KX-5: where a recurring meeting is filed, asked again when its page is somewhere else. */
  meetingSeries: (orgId: string, meetingId: string, place: string) => ["meetings", orgId, "series", meetingId, place] as const,
  /** KG-15: the member's meeting for a calendar event (`provider:eventId`). */
  meetingByCalendarEvent: (orgId: string, key: string) => ["meetings", orgId, "calendar-event", key] as const,
  /** KG-28: the member's day (YYYY-MM-DD), keyed by the events it was asked with. */
  day: (orgId: string, day: string, events: string) => ["meetings", orgId, "day", day, events] as const,
  /** KG-27: the member's to-dos for one of their days (YYYY-MM-DD). */
  todos: (orgId: string, day: string) => ["meetings", orgId, "todos", day] as const,
  /** KG-25: the member's meeting settings, with the choices for these events (sorted keys, comma joined). */
  meetingVocabulary: (orgId: string) => ["meetings", orgId, "vocabulary"] as const,
  /** KW-3: the workspace's recording rules. */
  recordingRules: (orgId: string) => ["recording-rules", orgId] as const,
  /** KW-3: which of them applies to one meeting. */
  recordingCheck: (orgId: string, meetingId: string) => ["meetings", orgId, "recording-check", meetingId] as const,
  meetingPrefs: (orgId: string, eventKeys: string) => ["meetings", orgId, "prefs", eventKeys] as const,
  /** KG-24: the workspace's meetings in one week (`from` as ISO). */
  meetingsWeek: (orgId: string, from: string) => ["meetings", orgId, "week", from] as const,
  /** KG-32: every meeting, or only the member's own; without `show`, both lists. */
  allMeetings: (orgId: string, show?: "mine" | "everyone") => (show ? (["meetings", orgId, "all", show] as const) : (["meetings", orgId, "all"] as const)),
  /** KG-32: meetings by their title and notes; without `q`, every search. */
  meetingSearch: (orgId: string, q?: string) => (q === undefined ? (["meetings", orgId, "find"] as const) : (["meetings", orgId, "find", q] as const)),
  /** KG-32: meetings that landed while no list was loaded; nothing is asked. */
  landedMeetings: (orgId: string) => ["meetings", orgId, "landed"] as const,
  /** KG-24: the member's events of one week (`from` as ISO). */
  calendarWeek: (orgId: string, from: string) => ["calendar", orgId, "week", from] as const,
  /** KX-3: the member's own mail, to send with. */
  mailAccounts: (orgId: string) => ["mail", orgId, "accounts"] as const,
  /** KG-15: the member's own calendar connections. */
  calendarAccounts: (orgId: string) => ["calendar", orgId, "accounts"] as const,
  /** KG-15: the member's events of one day (`YYYY-MM-DD`, local). */
  calendarEvents: (orgId: string, day: string) => ["calendar", orgId, "events", day] as const,
  /** KY-1: pictures of what was shown in a meeting. */
  snapshots: (orgId: string, meetingId: string) => ["meetings", orgId, "snapshots", meetingId] as const,
  /** A meeting's transcript, cursor-paged. */
  transcript: (orgId: string, meetingId: string) => ["meetings", orgId, "transcript", meetingId] as const,
};
