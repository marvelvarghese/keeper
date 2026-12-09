# keeper-core — parity check

The ledger behind `design.md` §6. One row per thing a Notion user does. A row
is **Verified** only after it was done on prod, in the browser or through an
MCP client, on the date written. A milestone is not ✅ until its rows are
verified, and the pull request that closes the milestone updates this file.
"Later" rows name the epic that owns them; they are checked off there.

| # | A Notion user can… | Milestone | Verified on prod |
|---|---|---|---|
| 1 | sign up and sign in with an email code, and sign out | KP1 | |
| 2 | land on a Home with recent pages and favourites | KP1 | |
| 3 | switch workspace, create another, invite a member | KP1 | |
| 4 | create a page inside a page, any depth | KP1 | |
| 5 | reorder and re-parent pages by drag in the sidebar | KP1 | |
| 6 | give a page an icon and a cover | KP1 | |
| 7 | write text, headings, bulleted, numbered and to-do lists | KP1 | |
| 8 | use toggles, quotes, callouts and dividers | KP1 | |
| 9 | write code with highlighting, and a simple table | KP1 | |
| 10 | drop in an image or a file, paste a link as a bookmark | KP1 | |
| 11 | make any block from the slash menu and by Markdown shortcut | KP1 | |
| 12 | drag blocks, turn one block type into another, colour text | KP1 | |
| 13 | favourite a page, see recent pages | KP1 | |
| 14 | trash a page and restore it | KP1 | |
| 15 | connect an AI client to the workspace over MCP with OAuth | KP2 | |
| 16 | have an agent search, read, create and edit pages | KP2 | |
| 17 | limit an agent to read-only or to one page tree, and revoke it | KP2 | |
| 18 | edit a page with someone else at the same time, with cursors | KP3 | |
| 19 | see a page's history and restore a version | KP3 | |
| 20 | comment on a block, reply, resolve | KP3 | |
| 21 | mention a person or a page, and get an inbox notification | KP3 | |
| 22 | create a database with typed properties | KP4 | |
| 23 | view it as a table, a board, a list and a calendar | KP4 | |
| 24 | filter, sort and group a view, and keep several views | KP4 | |
| 25 | open a row as a page with its own body | KP4 | |
| 26 | put a database inline inside a page | KP4 | |
| 27 | have an agent query a database and add or change rows | KP4 | |
| 28 | share a page with a member or a guest at view, comment or edit | KP5 | |
| 29 | restrict a page so other members cannot find it | KP5 | |
| 30 | publish a page to the web and unpublish it | KP5 | |
| 31 | search the full text of every page they can read | KP5 | |
| 32 | see which pages link to this one | KP5 | |
| 33 | open quick find with cmd-K | KP5 | |
| 34 | import a Notion export or Markdown files | KP6 | |
| 35 | export a page to Markdown or HTML | KP6 | |
| 36 | start a page from a template | KP6 | |
| 37 | read the source, self-host it | KP6 | |
| 38 | relations, rollups, formulas | later: keeper-databases | |
| 39 | timeline and gallery views, forms, charts | later: keeper-databases | |
| 40 | synced blocks, columns, equations, embeds, table of contents, buttons | later: keeper-blocks | |
| 41 | work offline; desktop and phone apps | later: keeper-offline | |
| 42 | teamspaces, groups, SAML, SCIM | later: keeper-teams | |
| 43 | automations, a public REST API, integrations, web clipper | later: keeper-automation | |
| 44 | ask a built-in AI to write or answer | not planned: an agent over MCP does this | |
| 45 | calendar, mail and custom-domain sites | not planned | |

## Against the references

| | AFFiNE has it | AppFlowy has it | Keeper after this epic |
|---|---|---|---|
| Block editor with slash menu | yes | yes | yes |
| Real-time co-editing | yes | yes | yes |
| Database views | table, kanban | grid, board, calendar | table, board, list, calendar |
| Page-level sharing and guests | partly | partly | yes |
| Publish to web | yes | yes | yes |
| Page history | yes | yes | yes |
| MCP server | yes | no | yes, with scoped connections |
| Offline and native apps | yes | yes | no (later epic) |
| Whiteboard | yes | no | no |
| Built-in AI | yes | yes | no, by design |
