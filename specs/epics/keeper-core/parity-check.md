# keeper-core — parity check

The ledger behind `design.md` §6. One row per thing a Notion user does, and
the epic that owns it (`specs/epics/README.md` lists them). A row is ticked
only after it was done on a deployed environment, in a browser or through an
MCP client, on the date written. Until prod has a working sign-in
(keeper-release, KR1), rows are verified on **stage** and re-checked on prod
when KR1 lands. A milestone is not ✅ until its rows are ticked, and the pull
request that closes the milestone updates this file.

| # | A Notion user can… | Owner | Verified (stage, then prod) |
|---|---|---|---|
| 1 | sign up and sign in with an email code, and sign out | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 2 | land on a Home with recent pages and favourites | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 3 | switch workspace, create another, invite a member | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 4 | create a page inside a page, any depth | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 5 | reorder and re-parent pages by drag in the sidebar | KP1 → KF | stage 2026-12-11 (KF-9) · prod blocked (owner sign-in, KR1) |
| 6 | give a page an icon and a cover | KP1 → KF | stage 2026-12-11 (icon 2026-12-10; covers KF-7) · prod blocked (owner sign-in, KR1) |
| 7 | write text, headings, bulleted, numbered and to-do lists | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 8 | use toggles, quotes, callouts and dividers | KP1 → KF | stage 2026-12-10 (callout KF-4) · prod blocked (owner sign-in, KR1) |
| 9 | write code with highlighting, and a simple table | KP1 → KF | stage 2026-12-11 (code KF-8; table KF-10) · prod blocked (owner sign-in, KR1) |
| 10 | drop in an image or a file, paste a link as a bookmark | KP1 → KF | stage 2026-12-11 (files KF-5; bookmark KF-6) · prod blocked (owner sign-in, KR1) |
| 11 | make any block from the slash menu and by Markdown shortcut | KP1 → KF | stage 2026-12-11 (slash 2026-12-10; shortcuts KF-10) · prod blocked (owner sign-in, KR1) |
| 12 | drag blocks, turn one block type into another, colour text | KP1 → KF | stage 2026-12-11 (drag KF-9; turn-into & colour KF-10) · prod blocked (owner sign-in, KR1) |
| 13 | favourite a page, see recent pages | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 14 | trash a page and restore it | KP1 | stage 2026-12-10 · prod blocked (owner sign-in, KR1) |
| 15 | connect an AI client to the workspace over MCP with OAuth | KM |  |
| 16 | have an agent search, read, create and edit pages | KM |  |
| 17 | limit an agent to read-only or to one page tree, and revoke it | KM |  |
| 18 | edit a page with someone else at the same time, with cursors | KC |  |
| 19 | see a page's history and restore a version | KC |  |
| 20 | comment on a block, reply, resolve | KC |  |
| 21 | mention a person or a page, and get an inbox notification | KC |  |
| 22 | create a database with typed properties | KD | built (KD-1–KD-5) · stage check pending (signed-in browser) · prod blocked (owner sign-in, KR1) |
| 23 | view it as a table, a board, a list and a calendar | KD | built (KD-5, KD-7, KD-8) · stage check pending (signed-in browser) · prod blocked (owner sign-in, KR1) |
| 24 | filter, sort and group a view, and keep several views | KD | built (KD-6, KD-7) · stage check pending (signed-in browser) · prod blocked (owner sign-in, KR1) |
| 25 | open a row as a page with its own body | KD | built (KD-9) · stage check pending (signed-in browser) · prod blocked (owner sign-in, KR1) |
| 26 | put a database inline inside a page | KD | built (KD-10; slash item after its second deploy) · stage check pending (signed-in browser) · prod blocked (owner sign-in, KR1) |
| 27 | have an agent query a database and add or change rows | KD | built (KD-12) · stage check pending (an MCP client on the deployed tools) · prod blocked (owner sign-in, KR1) |
| 28 | share a page with a member or a guest at view, comment or edit | KS |  |
| 29 | restrict a page so other members cannot find it | KS |  |
| 30 | publish a page to the web and unpublish it | KS |  |
| 31 | search the full text of every page they can read | KS |  |
| 32 | see which pages link to this one | KS |  |
| 33 | open quick find with cmd-K | KS |  |
| 34 | import a Notion export or Markdown files | KR |  |
| 35 | export a page to Markdown or HTML | KR |  |
| 36 | start a page from a template | KR |  |
| 37 | read the source, self-host it | KR |  |
| 38 | relations, rollups, formulas | KA |  |
| 39 | timeline and gallery views, forms, charts | KA |  |
| 40 | synced blocks, columns, equations, embeds, table of contents, buttons | KB |  |
| 41 | work offline; desktop and phone apps | KN |  |
| 42 | teamspaces, groups, SAML, SCIM | KT |  |
| 43 | automations, a public REST API, integrations, web clipper | KU |  |
| 44 | ask a built-in AI to write or answer | meeting notes: KG; asking and editing across everything: KH |  |
| 45 | calendar, mail and custom-domain sites | calendar (read-only, for meetings): KG7; mail and custom-domain sites: not planned |  |
| 46 | record a meeting and get a transcript and AI notes on the page | KG |  |
| 47 | see who said what, search and delete a transcript, and get notes without a click | KV |  |
| 48 | chat about notes, databases and meetings together, with sources | KH | stage 2026-12-23, in part (sources, access, edits and prompts, with a script for the model; no real answer yet: no model key) · prod blocked (owner sign-in, KR1) |
| 49 | open a person or company and see their meetings, notes and tasks | KE | stage 2026-12-23 (a company's tasks on its page; a person's in Tasks, by person) · prod blocked (owner sign-in, KR1) |
| 50 | find meeting action items among all other tasks | KE | stage 2026-12-23 (added from the meeting's page; by Enhance not yet) · prod blocked (owner sign-in, KR1) |
| 51 | send a follow-up and share notes with attendees | KX |  |
| 52 | let participants see and stop a recording; set workspace recording rules | KW | stage 2026-12-23 (KW-2, KW-3) · prod blocked (owner sign-in, KR1) |
| 53 | keep slides shown in a call; type by voice | KY | stage 2026-12-23, in part (slides of a shared tab, kept, shown and deleted; in notes written by AI not yet: no model key; voice typing only with a stand-in for the desktop app, not with a microphone) · prod blocked (owner sign-in, KR1) |

## Against the references

| | AFFiNE has it | AppFlowy has it | Keeper after KF–KR |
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
| Built-in AI | yes | yes | no (later epic: KH) |
