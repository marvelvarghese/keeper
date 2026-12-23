<!-- Generated from packages/contracts/src/keeper-events.ts by `pnpm --filter @saas/contracts events-doc`. Do not edit. -->

# Events

What a webhook endpoint can subscribe to: one type, every type of an area
(`page.*`), or everything (`*`). A delivery's `data` holds `orgId` and the
fields below; ids are the API's own.

Text from a page, a comment or a transcript is never in an event, nor is an
attendee's address: read the page with the API, with your own access. For
a page that is restricted, or under one that is, `title`, a file's `name` and
a row's `changes` are null.

## Pages

Each carries `pageId`, `title`.

| Type | When | Also carries |
|---|---|---|
| `page.created` | A page, database or row was created | `parentId`, `databaseId` |
| `page.moved` | A page got another parent | `fromParentId`, `toParentId` |
| `page.trashed` | A page and its sub-pages went to the trash | `trashedCount` |
| `page.restored` | A page came back from the trash | `restoredCount` |
| `page.purged` | A page was deleted for good | `purgedCount` |
| `page.shared` | Someone was given access to a page | `principal`, `role` |
| `page.unshared` | Someone's access to a page was removed | `principal`, `role` |
| `page.restricted` | A page was limited to the people it is shared with |  |
| `page.unrestricted` | A page was opened to the workspace again |  |
| `page.access.reclaimed` | An owner took back a page nobody could manage |  |
| `page.published` | A page was published to the web | `indexable` |
| `page.unpublished` | A page was taken off the web |  |
| `page.exported` | A page was exported | `format`, `pages` |

## Databases

Each carries `pageId`, `title`.

| Type | When | Also carries |
|---|---|---|
| `database.row.created` | A form was submitted | `databaseId`, `viewId`, `via` |
| `database.row.updated` | A row's properties changed | `rowId`, `databaseId`, `changedPropertyIds`, `changes` |
| `database.property.created` | A property was added | `property`, `type` |
| `database.property.updated` | A property was renamed or reconfigured | `property` |
| `database.property.deleted` | A property was deleted | `property` |
| `database.form.published` | A form's link was turned on | `viewId` |
| `database.form.unpublished` | A form's link was turned off | `viewId` |

## Meetings

Each carries `meetingId`, `pageId`, `title`.

| Type | When | Also carries |
|---|---|---|
| `meeting.created` | A meeting was made, or a transcript was brought in as one |  |
| `meeting.recording_stopped` | A recording ended; its transcript may take a few minutes more | `durationMs` |
| `meeting.notes_ready` | Enhance wrote a meeting's notes into its page, each time it does | `runId` |
| `meeting.shared` | A meeting's notes were shared with people who were there | `count` |

## Comments

Each carries `commentId`, `threadId`, `pageId`, `blockId`.

| Type | When | Also carries |
|---|---|---|
| `comment.created` | A comment or a reply was added |  |
| `comment.resolved` | A thread was resolved |  |
| `comment.reopened` | A thread was reopened |  |
| `comment.deleted` | A comment was deleted |  |

## Files

Each carries `fileId`, `pageId`, `name`, `mime`, `size`, `kind`.

| Type | When | Also carries |
|---|---|---|
| `file.uploaded` | A file was uploaded to a page |  |
| `file.deleted` | A file was deleted with its page |  |

## Templates

Each carries `pageId`, `title`.

| Type | When | Also carries |
|---|---|---|
| `template.marked` | A page became a template |  |
| `template.unmarked` | A page stopped being a template |  |
| `template.used` | A page was made from a template | `templateId`, `parentId`, `copied` |

## Imports

Each carries `importId`, `source`, `parentId`, `fileName`.

| Type | When | Also carries |
|---|---|---|
| `import.started` | An import started |  |
| `import.finished` | An import finished or failed | `state`, `total`, `errorCount`, `reason` |

## Automations

Each carries `automationId`, `databaseId`, `name`.

| Type | When | Also carries |
|---|---|---|
| `automation.created` | An automation was added to a database |  |
| `automation.updated` | An automation was changed, or turned on or off | `enabled` |
| `automation.deleted` | An automation was deleted |  |
| `automation.disabled` | Keeper turned an automation off | `reason` |
| `automation.fired` | An automation's own "Send an event" step ran | `label`, `rowId`, `title` |

## Agents

Each carries `connectionId`, `userId`, `name`, `access`, `rootPageId`, `via`.

| Type | When | Also carries |
|---|---|---|
| `agent.connected` | An agent was connected |  |
| `agent.revoked` | An agent's connection was revoked |  |

## Slack

Each carries `destinationId`, `name`.

| Type | When | Also carries |
|---|---|---|
| `slack.channel_added` | A Slack channel was added |  |
| `slack.channel_changed` | A Slack channel's name or URL was changed | `newUrl` |
| `slack.channel_removed` | A Slack channel was removed |  |
| `slack.channel_turned_off` | Slack said a channel's webhook is gone, and Keeper turned it off | `reason` |
| `slack.notes_started` | Meeting notes began to be posted to a channel, for a teamspace or a recurring meeting | `teamspaceId` |
| `slack.notes_stopped` | Meeting notes stopped being posted to a channel | `teamspaceId` |

`changes`, on `database.row.updated`, is `{ [propertyId]: { from, to } }` for
select, status, checkbox, date and person properties. Any other property that
changed is only named in `changedPropertyIds`.
