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
| 14 | [keeper-ink](keeper-ink/) | KI | Memorize in its own colours: the 2026-12-17 canvas's layouts on every screen, drawn or undrawn, beside the restyled sidebar the owner kept; AA contrast held by a test. | Draft | KP (KP-11 and KP-12 gave the app the canvas palette and the restyled sidebar) | none (the look of every row) |

Rows 44 (built-in AI) and 45 (calendar, mail, custom-domain sites) were not
planned; keeper-meetings takes the meeting half of 44 and the calendar half of
45, and adds row 46. General writing AI, mail and custom-domain sites stay not
planned. Rows 38 and 39 are labelled "later: keeper-databases" in the ledger;
they belong to keeper-databases-plus (KA), the later half of that work.

Keys are reserved per epic (KP, KF, KM, KC, KD, KS, KR, KA, KB, KN, KT, KU, KG, KI);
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
  KP --> KI[KI ink: the UI]
  KM --> KG
  KN -.-> KG
  KS -.-> KG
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
```

## The order to run them in

An autonomous agent runs one milestone at a time, in this order, finishing
each epic before starting the next unless a note says otherwise:

1. **KF** keeper-files: closes keeper-core's KP1 and its parity rows (KF-10). It needs the R2 token (KP-J); if the owner has not
   widened it, start KM and come back.
2. **KI** keeper-ink: the UI change to the owner's 2026-12-17 canvas, before
   any other epic adds screens, so nothing new is built in the retired look.
   KI-1 finishes the palette first; from then on every new screen follows
   `docs/keeper/ui-brief.md`. KG may keep going beside it, adopting the card and
   tokens as each lands.
3. **KM** keeper-mcp: from here on every epic ships its tools with its screens.
4. **KC** keeper-collab.
5. **KD** keeper-databases. Before its migration lands, keep type columns free
   of CHECK constraints (keeper-databases-plus risk KA-A).
6. **KS** keeper-sharing.
7. **KR** keeper-release. Its first task, sign-in on prod, needs the owner (a
   sending domain or OAuth credentials) and should be raised with the owner as
   early as possible, because no parity row can be verified on prod before it.
8. **KA** keeper-databases-plus: the next most-used Notion features, on the
   databases just built.
9. **KB** keeper-blocks: KB-1 (the shared schema) is a prerequisite of KN and
   of every later custom block, and KB-6 and KB-7 are prerequisites of KU2.
10. **KU** keeper-automation: KU1 (API and webhooks) is cheap and could move
    ahead to right after KS if an owner asks for the API sooner; KU2 needs KB.
11. **KT** keeper-teams: matters once workspaces pass a few dozen people; KT3
    waits on the owner's IdP test accounts.
12. **KN** keeper-offline: last, as keeper-core decided (KP-M); it is the
    largest change to the app and depends on the schema guard from KB; KN-7
    waits on signing certificates.

**KG** keeper-meetings runs beside this order rather than inside it: KG1–KG3
need only what is built (KP, KF, KM) and can start once its spec is adopted;
KG4 waits on KN-2 and KN-3, KG5 and KG6 on KN-6, and KG8 on KS. Pulling KG
forward is the owner's call; its vendor keys (KG-B, KG-C) are needed before
KG-4 is verified.

Owner-gated steps that do not block the order: Turnstile for public forms
(KA-E), Slack app and GitHub App registration (KU-E, KU-F), extension and app
store listings (KU-G, KN-F), desktop signing certificates (KN-G), plans and
billing (KT-H), and the licence (KP-E, on which KB-A depends).
