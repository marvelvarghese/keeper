/**
 * KU-3 (keeper-automation design §3): every event type Keeper appends for a
 * workspace, for the webhook event picker and docs/api/events.md, which
 * `pnpm --filter @saas/contracts events-doc` writes from this list. A test in
 * tests/pages-worker fails when a worker appends a type that is not here.
 * Dependency-free: the app and the workers both read it.
 */

export const KEEPER_EVENT_AREAS = {
  page: "Pages",
  database: "Databases",
  meeting: "Meetings",
  comment: "Comments",
  file: "Files",
  template: "Templates",
  import: "Imports",
  automation: "Automations",
  agent: "Agents",
  slack: "Slack",
} as const;
export type KeeperEventArea = keyof typeof KEEPER_EVENT_AREAS;

export interface KeeperEvent {
  type: `${KeeperEventArea}.${string}`;
  /** When it is appended, in one line. */
  when: string;
  /** What `data` holds besides `orgId` and the area's own fields. */
  data: readonly string[];
}

/** What every event of an area carries in `data`, besides `orgId`. */
export const KEEPER_EVENT_AREA_DATA: Record<KeeperEventArea, readonly string[]> = {
  page: ["pageId", "title"],
  database: ["pageId", "title"],
  meeting: ["meetingId", "pageId", "title"],
  comment: ["commentId", "threadId", "pageId", "blockId"],
  file: ["fileId", "pageId", "name", "mime", "size", "kind"],
  template: ["pageId", "title"],
  import: ["importId", "source", "parentId", "fileName"],
  automation: ["automationId", "databaseId", "name"],
  agent: ["connectionId", "userId", "name", "access", "rootPageId", "via"],
  slack: ["destinationId", "name"],
};

export const KEEPER_EVENTS = [
  { type: "page.created", when: "A page, database or row was created", data: ["parentId", "databaseId"] },
  { type: "page.moved", when: "A page got another parent", data: ["fromParentId", "toParentId"] },
  { type: "page.trashed", when: "A page and its sub-pages went to the trash", data: ["trashedCount"] },
  { type: "page.restored", when: "A page came back from the trash", data: ["restoredCount"] },
  { type: "page.purged", when: "A page was deleted for good", data: ["purgedCount"] },
  { type: "page.shared", when: "Someone was given access to a page", data: ["principal", "role"] },
  { type: "page.unshared", when: "Someone's access to a page was removed", data: ["principal", "role"] },
  { type: "page.restricted", when: "A page was limited to the people it is shared with", data: [] },
  { type: "page.unrestricted", when: "A page was opened to the workspace again", data: [] },
  { type: "page.access.reclaimed", when: "An owner took back a page nobody could manage", data: [] },
  { type: "page.published", when: "A page was published to the web", data: ["indexable"] },
  { type: "page.unpublished", when: "A page was taken off the web", data: [] },
  { type: "page.exported", when: "A page was exported", data: ["format", "pages"] },
  { type: "database.row.created", when: "A form was submitted", data: ["databaseId", "viewId", "via"] },
  { type: "database.row.updated", when: "A row's properties changed", data: ["rowId", "databaseId", "changedPropertyIds", "changes"] },
  { type: "database.property.created", when: "A property was added", data: ["property", "type"] },
  { type: "database.property.updated", when: "A property was renamed or reconfigured", data: ["property"] },
  { type: "database.property.deleted", when: "A property was deleted", data: ["property"] },
  { type: "database.form.published", when: "A form's link was turned on", data: ["viewId"] },
  { type: "database.form.unpublished", when: "A form's link was turned off", data: ["viewId"] },
  { type: "meeting.created", when: "A meeting was made, or a transcript was brought in as one", data: [] },
  { type: "meeting.recording_stopped", when: "A recording ended; its transcript may take a few minutes more", data: ["durationMs"] },
  { type: "meeting.notes_ready", when: "Enhance wrote a meeting's notes into its page, each time it does", data: ["runId"] },
  { type: "meeting.shared", when: "A meeting's notes were shared with people who were there", data: ["count"] },
  { type: "comment.created", when: "A comment or a reply was added", data: [] },
  { type: "comment.resolved", when: "A thread was resolved", data: [] },
  { type: "comment.reopened", when: "A thread was reopened", data: [] },
  { type: "comment.deleted", when: "A comment was deleted", data: [] },
  { type: "file.uploaded", when: "A file was uploaded to a page", data: [] },
  { type: "file.deleted", when: "A file was deleted with its page", data: [] },
  { type: "template.marked", when: "A page became a template", data: [] },
  { type: "template.unmarked", when: "A page stopped being a template", data: [] },
  { type: "template.used", when: "A page was made from a template", data: ["templateId", "parentId", "copied"] },
  { type: "import.started", when: "An import started", data: [] },
  { type: "import.finished", when: "An import finished or failed", data: ["state", "total", "errorCount", "reason"] },
  { type: "automation.created", when: "An automation was added to a database", data: [] },
  { type: "automation.updated", when: "An automation was changed, or turned on or off", data: ["enabled"] },
  { type: "automation.deleted", when: "An automation was deleted", data: [] },
  { type: "automation.disabled", when: "Keeper turned an automation off", data: ["reason"] },
  { type: "automation.fired", when: "An automation's own \"Send an event\" step ran", data: ["label", "rowId", "title"] },
  { type: "agent.connected", when: "An agent was connected", data: [] },
  { type: "agent.revoked", when: "An agent's connection was revoked", data: [] },
  { type: "slack.channel_added", when: "A Slack channel was added", data: [] },
  { type: "slack.channel_changed", when: "A Slack channel's name or URL was changed", data: ["newUrl"] },
  { type: "slack.channel_removed", when: "A Slack channel was removed", data: [] },
  { type: "slack.channel_turned_off", when: "Slack said a channel's webhook is gone, and Keeper turned it off", data: ["reason"] },
  { type: "slack.notes_started", when: "Meeting notes began to be posted to a channel, for a teamspace or a recurring meeting", data: ["teamspaceId"] },
  { type: "slack.notes_stopped", when: "Meeting notes stopped being posted to a channel", data: ["teamspaceId"] },
] as const satisfies readonly KeeperEvent[];

export type KeeperEventType = (typeof KEEPER_EVENTS)[number]["type"];

export function keeperEventArea(type: string): KeeperEventArea | null {
  const area = type.split(".")[0]!;
  return area in KEEPER_EVENT_AREAS ? (area as KeeperEventArea) : null;
}

/** Whether a subscription (`page.created`, `page.*` or `*`) takes an event type. */
export function subscriptionMatches(subscription: string, type: string): boolean {
  if (subscription === "*" || subscription === type) return true;
  return subscription.endsWith(".*") && type.startsWith(subscription.slice(0, -1));
}
