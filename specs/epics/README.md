# Keeper roadmap: the epics

Keeper reaches Notion parity epic by epic (keeper-core risk KP-B). This is the
index: every epic, in roadmap order, with its key, status, what it depends on,
and the rows of the parity ledger
([`keeper-core/parity-check.md`](keeper-core/parity-check.md)) it owns. A row
is ticked in the ledger only after it was done on prod, by the epic that owns
it. How a task lands is in [`docs/keeper/STATE.md`](../../docs/keeper/STATE.md) §5.

## The epics

| # | Epic | Key | Thesis | Status | Depends on | Parity rows |
|---|---|---|---|---|---|---|
| 1 | [keeper-core](keeper-core/) | KP | An open-source workspace of pages on Cloudflare where every page is one Yjs document written through one merge; the app, the page tree and the block editor. | In progress | cirrus `baseline-v29` | 1–5, 7, 9, 11–14 (and the icon half of 6) |
| 2 | [keeper-files](keeper-files/) | KF | Files, images, covers and callouts, stored in R2 behind a Terraform root and a brokered token. | Draft | KP | 6 (covers), 8 (callouts), 10 |
| 3 | [keeper-mcp](keeper-mcp/) | KM | MCP as a first-class door: OAuth or a token, scoped connections, page tools whose writes are restorable versions, served as a path on the edge. | Draft | KP | 15, 16, 17 |
| 4 | [keeper-collab](keeper-collab/) | KC | A live room per page (cursors, typing), history with restore, block comments, mentions and Keeper's own inbox. | Draft | KP; KM (agent writes reach an open room) | 18, 19, 20, 21 |
| 5 | [keeper-databases](keeper-databases/) | KD | Databases whose rows are pages, typed properties with indexed copies, and table, board, list and calendar views; agents query them. | Draft | KP; KM (tools); KC (rows get comments and history) | 22–27 |
| 6 | [keeper-sharing](keeper-sharing/) | KS | One effective-access function for every read path: page grants, guests, restricted pages, publish to web, full-text search, backlinks. | Draft | KP, KM, KC, KD (it touches every read path, so it lands after they exist) | 28–33 |
| 7 | [keeper-release](keeper-release/) | KR | Sign-in on prod, Notion and Markdown import, export, templates, the licence and the public repository. | Draft | KS (before the code goes public); its prod sign-in task needs the owner | 34–37, and row 1 on prod |
| 8 | [keeper-databases-plus](keeper-databases-plus/) | KA | Relations, rollups and a sandboxed formula language, materialized so views still sort and filter in SQL; timeline, gallery and chart views; forms. | Draft | KD, KS; KM for tool schemas | 38, 39 |
| 9 | [keeper-blocks](keeper-blocks/) | KB | One block schema shared by the browser and the server, then columns, contents, equations, synced blocks, safe embeds, buttons and reminders. | Draft | KP; KF, KC, KD, KS for individual blocks | 40 |
| 10 | [keeper-offline](keeper-offline/) | KN | Documents in IndexedDB, an outbox for tree changes, a service worker, a PWA, and a Tauri desktop app; the server still decides access. | Draft | KB (KB-1), KS; KC for live reconnect, KD for cell edits | 41 |
| 11 | [keeper-teams](keeper-teams/) | KT | Teamspaces on the baseline's projects, groups, the audit log screen, security settings, OIDC and SAML SSO, SCIM. | Draft | KS; KR (prod sign-in) for KT3 | 42 |
| 12 | [keeper-automation](keeper-automation/) | KU | A documented REST API with API keys, webhooks in Settings, database automations, Slack and GitHub, a web clipper. | Draft | KM, KS, KD, KB (KB-6, KB-7), KC | 43 |
| 13 | [keeper-meetings](keeper-meetings/) | KG | A meeting is a page with a recording: no bot in the call, a transcript beside the page, Enhance writes AI notes through the one merge; web first, then offline, the desktop (system audio) and phones. | Draft | KP, KF, KM; KN-2/KN-3 for KG4, KN-6 for KG5–KG6; KS for KG8 | 44 (meetings), 45 (calendar), 46 |
| 14 | [keeper-transcripts](keeper-transcripts/) | KV | A transcript says who spoke, in the right language and spelling, can be searched, copied and deleted, and turns into notes on the page without a button. | Draft | KG; KU-8 for KV-9, KN-7 for KV-10 | 47 |
| 15 | [keeper-chat](keeper-chat/) | KH | One chat over notes, databases and meetings: it answers with sources, only from what you can open, and edits only when you ask. | Draft | KG, KS, KD, KM | 44 (asking and editing), 48 |
| 16 | [keeper-knowledge](keeper-knowledge/) | KE | People, companies and tasks from meetings land in ordinary databases you own, linked to their meetings and notes, private until you share them. | Draft | KD, KA, KS, KT-2, KG; KV-2 for good owners in KE-4 | 49, 50 |
| 17 | [keeper-followup](keeper-followup/) | KX | Notes reach the people who need them: a draft you approve, a share with attendees, and Slack, Zapier or a CRM when notes are ready. | Draft | KG, KU (KU-3; KU-6 for KX-6), KS | 51 |
| 18 | [keeper-consent](keeper-consent/) | KW | People in a meeting can know it is being recorded and stop it, and a workspace can say what must not be recorded. | Draft | KG; KT-5 for KW2; KU-8 for KW-6 | 52 |
| 19 | [keeper-capture](keeper-capture/) | KY | Slides shown in a call land beside the transcript and in the notes, and you can speak instead of type. | Draft | KG, KF; KV-5 for KY-2; KN-7 for KY-5 | 53 |
| 20 | [keeper-phones](keeper-phones/) | KZ | On a phone the side menu follows the finger, Home, Meetings and Ask are one button, and long pages are easy to cross; on the web first, then two native apps. | In progress | KP, KG, KH, KN; KB (KB-1's guard) for KZ3 | none new: the rows of KP and KG, on a phone |
| 21 | [keeper-desktop](keeper-desktop/) | KL | On a wide screen one page and one card beside it, where another page, a row, Ask, comments, history or a transcript opens; then the menu, Home, search and meetings to match, and the desktop app's window without a title bar. | In progress | KP, KH, KC, KD, KG, KN (KN-6), KZ | none new: the rows of those epics, on a wide screen |
| 22 | [keeper-apps](keeper-apps/) | KQ | A page that works like an app, made of Keeper's own blocks over ordinary databases and arranged by AI or by hand; then Diary and CRM, turned on in Settings. No outside code runs in a page. | In progress | KD, KA, KB, KH | none yet |

Rows 44 (built-in AI) and 45 (calendar, mail, custom-domain sites) were not
planned; keeper-meetings takes the meeting half of 44 and the calendar half of
45, and adds row 46. keeper-chat (KH) takes the rest of 44, reversing "built-in
AI: not planned" (KH-A). A mail client and custom-domain sites stay not planned;
keeper-followup only sends a draft the member approves. Rows 38 and 39 are labelled "later: keeper-databases" in the ledger;
they belong to keeper-databases-plus (KA), the later half of that work.

Keys are reserved per epic (KP, KF, KM, KC, KD, KS, KR, KA, KB, KN, KT, KU, KG, KV, KH, KE, KX, KW, KY, KZ, KL, KQ);
no other epic or console mint may use them. Migrations take the next free
number in tens when their task lands; no epic reserves a band.

## How they depend on each other

Solid arrows are hard dependencies (the epic cannot start its first milestone
without the other); dotted arrows are dependencies of a single task or
milestone inside it.

```mermaid
graph LR
  KP[KP keeper-core] --> KF[KF files]
  KP --> KM[KM mcp]
  KP --> KC[KC collab]
  KM -.-> KC
  KP --> KD[KD databases]
  KM -.-> KD
  KC -.-> KD
  KM --> KS[KS sharing]
  KC --> KS
  KD --> KS
  KS --> KR[KR release]
  KD --> KA[KA databases-plus]
  KS --> KA
  KP --> KB[KB blocks]
  KF -.-> KB
  KC -.-> KB
  KD -.-> KB
  KS -.-> KB
  KB --> KN[KN offline]
  KC -.-> KN
  KS --> KN
  KS --> KT[KT teams]
  KR -.-> KT
  KM --> KU[KU automation]
  KS --> KU
  KD --> KU
  KB --> KU
  KC -.-> KU
  KP --> KG[KG meetings]
  KM --> KG
  KN -.-> KG
  KS -.-> KG
  KG --> KV[KV transcripts]
  KG --> KH[KH chat]
  KS --> KH
  KG --> KE[KE knowledge]
  KA --> KE
  KT --> KE
  KV -.-> KE
  KG --> KX[KX follow-up]
  KU --> KX
  KG --> KW[KW consent]
  KT -.-> KW
  KU -.-> KW
  KG --> KY[KY capture]
  KV -.-> KY
  KN -.-> KY
  KP --> KZ[KZ phones]
  KG --> KZ
  KN -.-> KZ
  KD --> KQ[KQ apps]
  KA --> KQ
  KB --> KQ
  KH -.-> KQ
  KP --> KL[KL desktop]
  KG --> KL
  KH --> KL
  KZ -.-> KL
  KU -.-> KV
  KN -.-> KV
```

The same, as text:

```
KP ─┬─> KF ··················································> KB (bookmark, files origin)
    ├─> KM ─┬──────────────> KS ─┬─> KR ··············> KT3 (prod sign-in)
    ├─> KC ─┤                    ├─> KA (with KD)
    └─> KD ─┘                    ├─> KT
                                 ├─> KU (with KM, KD, KB)
KP ─> KB ─┬─> KN (with KC, KS)
          └─> KU (KB-6 actions, KB-7 scheduler)
KG ─┬─> KV ··> KE (owners' names), KY (images in notes)
    ├─> KH (with KS, KD, KM)
    ├─> KE (with KA, KT)
    ├─> KX (with KU)
    ├─> KW ··· KT-5
    └─> KY ··· KN-7
```

## The order to run them in

An autonomous agent runs one milestone at a time, in this order, finishing
each epic before starting the next unless a note says otherwise:

1. **KF** keeper-files: closes keeper-core's KP1 and its parity rows (KF-10). It needs the R2 token (KP-J); if the owner has not
   widened it, start KM and come back.
2. **KM** keeper-mcp: from here on every epic ships its tools with its screens.
3. **KC** keeper-collab.
4. **KD** keeper-databases. Before its migration lands, keep type columns free
   of CHECK constraints (keeper-databases-plus risk KA-A).
5. **KS** keeper-sharing.
6. **KR** keeper-release. Its first task, sign-in on prod, needs the owner (a
   sending domain or OAuth credentials) and should be raised with the owner as
   early as possible, because no parity row can be verified on prod before it.
7. **KA** keeper-databases-plus: the next most-used Notion features, on the
   databases just built.
8. **KB** keeper-blocks: KB-1 (the shared schema) is a prerequisite of KN and
   of every later custom block, and KB-6 and KB-7 are prerequisites of KU2.
9. **KU** keeper-automation: KU1 (API and webhooks) is cheap and could move
    ahead to right after KS if an owner asks for the API sooner; KU2 needs KB.
10. **KT** keeper-teams: matters once workspaces pass a few dozen people; KT3
    waits on the owner's IdP test accounts.
11. **KN** keeper-offline: last, as keeper-core decided (KP-M); it is the
    largest change to the app and depends on the schema guard from KB; KN-7
    waits on signing certificates.

**KG** keeper-meetings runs beside this order rather than inside it: KG1–KG3
need only what is built (KP, KF, KM) and can start once its spec is adopted;
KG4 waits on KN-2 and KN-3, KG5 and KG6 on KN-6, and KG8 on KS. Pulling KG
forward is the owner's call; its vendor keys (KG-B, KG-C) are needed before
KG-4 is verified.

**The knowledge epics** (KV, KH, KE, KX, KW, KY) take what Granola does around a
meeting and put the result in the member's own pages and databases. They share
four rules, listed in each README. Before any of them, prove what KG built: set
the model key on stage, connect a calendar, record one real call. Then:

1. **KV1 and KV2**: who spoke, language, and notes without a click.
2. **KH1**: chat over notes, databases and meetings. **KE1** can run beside it.
3. **KE2**, then **KH2**: tasks in one place; edits on request.
4. **KW1**, then **KX1**: people know and can stop it; the follow-up.
5. The rest as their dependencies land: KE3, KH3, KX2, KW2 (KT-5), KY1, KV3,
   KW3, KY2 (KN-7). KX3 waits until someone asks for Zapier or HubSpot.

Apple Watch, phone calls and phone keyboards are not planned.

**KZ** keeper-phones runs beside this order (the owner, 2026-12-31): the website's
phone layout first, then an editor trial on both phones, then the native apps.

Owner-gated steps that do not block the order: the model key and calendar
clients (KG-C, KG-G), mail scope verification (KX-A), Turnstile for public forms
(KA-E), Slack app and GitHub App registration (KU-E, KU-F), extension and app
store listings (KU-G, KN-F), desktop signing certificates (KN-G), plans and
billing (KT-H), and the licence (KP-E, on which KB-A depends).
