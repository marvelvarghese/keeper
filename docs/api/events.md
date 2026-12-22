# Events

What a webhook endpoint can subscribe to. A delivery's `data` holds the fields
below; ids are the API's own. Text from a page or a comment is never in an
event: read it with the API.

Every page and database event carries `pageId`, `orgId` and `title`; a comment's
carries `commentId`, `threadId`, `pageId`, `blockId` and `orgId`.

| Type | When | Also carries |
|---|---|---|
| `page.created` | A page, database or row was created | `databaseId` for a row |
| `page.moved` | A page got another parent | |
| `page.trashed` | A page and its sub-pages went to the trash | |
| `page.restored` | A page came back from the trash | |
| `page.purged` | A page was deleted for good | |
| `page.shared` | Someone was given access to a page | |
| `page.unshared` | Someone's access to a page was removed | |
| `page.restricted` | A page was limited to the people it is shared with | |
| `page.unrestricted` | A page was opened to the workspace again | |
| `page.access.reclaimed` | An owner took back a page nobody could manage | |
| `page.published` | A page was published to the web | |
| `page.unpublished` | A page was taken off the web | |
| `database.property.created` | A property was added | |
| `database.property.updated` | A property was renamed or reconfigured | |
| `database.property.deleted` | A property was deleted | |
| `database.form.published` | A form's link was turned on | |
| `database.form.unpublished` | A form's link was turned off | |
| `database.row.created` | A form was submitted | |
| `comment.created` | A comment or a reply was added | |
| `comment.resolved` | A thread was resolved | |
| `comment.reopened` | A thread was reopened | |
| `comment.deleted` | A comment was deleted | |
