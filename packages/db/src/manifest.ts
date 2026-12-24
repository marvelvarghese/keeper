import type { MigrationManifest } from "./types.js";

export const manifest: MigrationManifest = {
  version: 1,
  migrations: [
    {
      id: "000_control_baseline",
      context: "control",
      path: "000_control/up.sql",
      checksum:
        "c7f11499fa82d6fd2baa1af7fc75eeb73cd7be252af2e56841509c66001d638b",
      description:
        "Baseline control migration — creates the migration tracking schema",
    },
    {
      id: "010_identity_core",
      context: "identity",
      path: "010_identity_core/up.sql",
      checksum:
        "e8275904e2c60c42c6c977c208acd857086c6b93b35f552fd10e41ca16607872",
      description:
        "Identity persistence foundation — users, auth identities, login challenges, sessions",
    },
    {
      id: "020_membership_core",
      context: "membership",
      path: "020_membership_core/up.sql",
      checksum:
        "857bbac3e351b71a2549e6639127611e0918a16a6efe94fe0edb8d12dc7392d5",
      description:
        "Membership persistence foundation — organizations, members, invitations, role assignments",
    },
    {
      id: "030_events_audit_core",
      context: "events",
      path: "030_events_audit_core/up.sql",
      checksum:
        "13c451ca150371f301a85c3a00b36689a6108f31da05c8d1a3fa64b3b1b6bfb4",
      description:
        "Events/audit persistence foundation — canonical event log and audit entry projections",
    },
    {
      id: "040_projects_core",
      context: "projects",
      path: "040_projects_core/up.sql",
      checksum:
        "f40bd14d98f399f0a0cfb6f82a5ac7be31792c74950e597bc90ffe6a6ead3949",
      description:
        "Projects persistence foundation — projects and environments tables with tenant isolation",
    },
    {
      id: "050_identity_security_events",
      context: "identity",
      path: "050_identity_security_events/up.sql",
      checksum:
        "e97f0dc7d4e7f3e246bbdd80f041a64a178949281e30c9e94ceb8a64d9472009",
      description:
        "Identity-owned security-event source facts — pre-organization user activity log",
    },
    {
      id: "060_identity_api_keys",
      context: "identity",
      path: "060_identity_api_keys/up.sql",
      checksum:
        "9adceb6281c2f88449415dceba7f387e16591ffbc115d6199a5efce4acf92aff",
      description:
        "Identity-owned service principals and API keys — org-bound automation actors and credential persistence",
    },
    {
      id: "070_config_settings_flags",
      context: "config",
      path: "070_config_settings_flags/up.sql",
      checksum:
        "0996c9c8e483b1aff84a2b17e4176eaa21316f3c9834070eaee78c23c0b18a48",
      description:
        "Config persistence foundation — scoped settings, feature flags, and secret metadata",
    },
    {
      id: "080_webhooks_core",
      context: "webhooks",
      path: "080_webhooks_core/up.sql",
      checksum:
        "c9157f4836d229b73dd3918b0b090fc776e0ba73727a876e37a2b6c1b098a38a",
      description:
        "Webhook persistence foundation — endpoints, subscriptions, and delivery attempts",
    },
    {
      id: "090_webhooks_delivery",
      context: "webhooks",
      path: "090_webhooks_delivery/up.sql",
      checksum:
        "79ea5500c1e5dff36f70ad6a3f63f4335c1423c4695ca0ac5b60942d6f20cce4",
      description:
        "Webhook delivery runtime — fixes event_id type, adds dispatch cursor and delivery indexes",
    },
    {
      id: "100_metering_foundation",
      context: "metering",
      path: "100_metering_foundation/up.sql",
      checksum:
        "f5448db51935ade1fab8670a27c1104d20b07d0003608550d1749a013f0ac6b9",
      description:
        "Metering persistence foundation — usage records, rollups, quota definitions, and quota violations",
    },
    {
      id: "110_billing_foundation",
      context: "billing",
      path: "110_billing_foundation/up.sql",
      checksum:
        "446e002fada272b2488c745eb855f49685e7f9899297c8df7e39f25ad591e06f",
      description:
        "Billing persistence foundation — provider-neutral plans, billing customers, subscriptions, invoices, and entitlements",
    },
    {
      id: "120_notifications_core",
      context: "notifications",
      path: "120_notifications_core/up.sql",
      checksum:
        "ca99fc52528d2697885776096ee0d0b2b46cab6c18ca37cfc6e46ed4cf0b4d59",
      description:
        "Notifications persistence foundation — preferences, notifications, attempts, suppressions",
    },
    {
      id: "130_webhook_secret_rotation_grace",
      context: "webhooks",
      path: "130_webhook_secret_rotation_grace/up.sql",
      checksum:
        "de5929da0705b34ae3ac94ce978705c857d232997f553ed4abd92996b9ba8134",
      description:
        "Dual-secret rotation window — adds previous_secret_{ciphertext,version,expires_at} for grace-period delivery signing",
    },
    {
      id: "140_support_action_records",
      context: "support",
      path: "140_support_action_records/up.sql",
      checksum:
        "4379358a3692ebc734c1125c3d21c00c023185f42572351d7366f3292388b4b3",
      description:
        "Support persistence foundation — append-only audited support-action ledger owned by the admin-support worker",
    },
    {
      id: "150_entitlement_decision_observations",
      context: "billing",
      path: "150_entitlement_decision_observations/up.sql",
      checksum:
        "51950b97f41b5b03107cf1414a068e5d2a82901331f00687aa647139f40043d5",
      description:
        "Entitlement-decision observability — append-only, counts-only observation table (org × entitlement key × outcome) owned by the billing context",
    },
    {
      id: "160_identity_user_last_org",
      context: "identity",
      path: "160_identity_user_last_org/up.sql",
      checksum:
        "ebfead333c9a5ccfdc782744eef2911ae9c63c70358a8fccecbd8b545a851806",
      description:
        "Per-user last-viewed organization preference (nullable slug hint on identity_users) backing the console's cross-device default landing",
    },
    {
      id: "170_membership_org_parent",
      context: "membership",
      path: "170_membership_org_parent/up.sql",
      checksum:
        "33e280e66b1752832a434fb122d41733e1c325faa443e819a8b402ca63995581",
      description:
        "Optional parent-organization pointer (nullable parent_org_id on membership_organizations) — the dormant seam for the saas-multi-org-billing epic; NULL = standalone, no behavior change",
    },
    {
      id: "180_integrations_foundation",
      context: "integrations",
      path: "180_integrations_foundation/up.sql",
      checksum:
        "f0a65edf90d7d63349628335ca80ddf825555b1686c4873aa4f75ab633b8f2bd",
      description:
        "Integrations persistence foundation (IG0, dormant) — provider-agnostic connections, GitHub installation facts, repo links with branch→environment maps, the durable inbound-delivery inbox, and the encrypted installation-token cache",
    },
    {
      id: "190_integrations_delivery_attribution",
      context: "integrations",
      path: "190_integrations_delivery_attribution/up.sql",
      checksum:
        "b5ffe67f60e3486b9c733146c375341e757145b5d4381475256f1399328d81a0",
      description:
        "Connection pointer on the inbound-delivery inbox (nullable connection_id + partial index) — lets the per-connection delivery log scope precisely; attributed by the IG2 cron drain",
    },
    {
      id: "200_pages_core",
      context: "pages",
      path: "200_pages_core/up.sql",
      checksum:
        "c62f437d3875375900294d2d08b6cf1335948d43aa76995ea5ab5ce5ba3790c1",
      description:
        "Pages persistence foundation — pages in a tree with fractional positions (unique among siblings) and a subtree-aware trash, each page's Yjs document as base64 text with a seq, the block projection rebuilt on every merge, versions, and per-member favorites and recents",
    },
    {
      id: "210_pages_files",
      context: "pages",
      path: "210_pages_files/up.sql",
      checksum:
        "036fdf100028e9357f8df002250d5e92d346419afd820b0521605235d415930a",
      description:
        "Uploaded files owned by pages-worker — kp_files table storing object keys, metadata, and soft-delete timestamps scoped to org and page",
    },
    {
      id: "220_pages_agent_connections",
      context: "pages",
      path: "220_pages_agent_connections/up.sql",
      checksum:
        "2aefb5fcd12791b3b472a96f3af5864cd323a582a7eea13ff4e8e3455b173bb9",
      description:
        "Agent connections owned by pages-worker — kp_agent_connections table storing scoped read/write grants, optional root page confinement, hashed bearer tokens, and revocation metadata",
    },
    {
      id: "230_meetings_core",
      context: "meetings",
      path: "230_meetings_core/up.sql",
      checksum:
        "c30f1fee7c03aec41a790169ad998a38e324ac798828147151eb6d7abb01be68",
      description:
        "Meetings foundation owned by meetings-worker — kg_meetings (one row per meeting page, unique on page_id), kg_transcript_segments, kg_audio_chunks awaiting transcription, and kg_enhance_runs",
    },
    {
      id: "240_pages_version_via",
      context: "pages",
      path: "240_pages_version_via/up.sql",
      checksum:
        "d469b7309044050744e0510ae409f3e5decfbb84b3c69d418b1ca96685124bf1",
      description:
        "Page versions name the internal caller a write came through (kp_page_versions.via) — meetings-worker for Enhance, NULL otherwise — so the history shows Enhance and the version before it can be restored",
    },
    {
      id: "250_meetings_enhance_blocks",
      context: "meetings",
      path: "250_meetings_enhance_blocks/up.sql",
      checksum:
        "051b14d12e1cbd5c29c2d7a8eb668f55fa9f8d702ab894291894fdfb9e8e4f78",
      description:
        "Enhance runs record the blocks they wrote (kg_enhance_runs.block_ids and block_hashes) so a re-run replaces its own blocks and notices ones the member edited, plus an index for the one-running-run guard",
    },
    {
      id: "260_meetings_templates",
      context: "meetings",
      path: "260_meetings_templates/up.sql",
      checksum:
        "2da616d53635923679bf398b3b7da00a9fe7e8e281c5b56b9780c5b42ab80fab",
      description:
        "Workspace meeting templates (kg_templates: a name and Markdown instructions, soft-deleted) that Enhance follows; the built-in templates live in meetings-worker's code",
    },
    {
      id: "270_pages_schema_version",
      context: "pages",
      path: "270_pages_schema_version/up.sql",
      checksum:
        "25a29e511617ada3918e8228c1af710e71e9d61a865320e31d1de1d81d66e5e4",
      description:
        "Page documents record the highest editor schema version that wrote them (kp_page_docs.schema_version, default 1), so pages-worker can refuse a save from an older app (409 schema_too_new) before it deletes a block type it does not know",
    },
    {
      id: "280_integrations_calendar_accounts",
      context: "integrations",
      path: "280_integrations_calendar_accounts/up.sql",
      checksum:
        "a8a50e0dc7300796cf8791bf3aad80e003f3b1b5bed8cc416d3977af01a743fc",
      description:
        "A member's read-only calendar connection per workspace and provider (integrations_calendar_accounts): pending with a single-use state hash during OAuth, then active with the refresh token encrypted (keeper-meetings KG-15)",
    },
    {
      id: "290_meetings_calendar_event",
      context: "meetings",
      path: "290_meetings_calendar_event/up.sql",
      checksum:
        "8676ece3ccb62325f53bb1838f4a21cb4356850845efc4813257d0def417caca",
      description:
        "Meetings remember the calendar event they were made from (kg_meetings.calendar_event_key, provider:eventId, one live meeting per member) so Take notes on the same event opens the same page (keeper-meetings KG-15)",
    },
    {
      id: "300_meetings_prefs",
      context: "meetings",
      path: "300_meetings_prefs/up.sql",
      checksum:
        "d789d7fd920cb872fa7e907fd8df038f754174ccdab9f424beb1bd2a6573eeb5",
      description:
        "A member's meeting settings (kg_member_prefs: record automatically, the default template, the day brief) and their choices per calendar event (kg_event_prefs) (keeper-meetings KG-25)",
    },
    {
      id: "310_meetings_todos",
      context: "meetings",
      path: "310_meetings_todos/up.sql",
      checksum:
        "f53cd8995d9535f145e63126f7a19f14840583ac88578fc4f4989231d02b27bb",
      description:
        "A member's to-dos (kg_todos): their own, and the action items Enhance finds naming them, each due on a day, once per meeting and text (keeper-meetings KG-27)",
    },
    {
      id: "320_meetings_day",
      context: "meetings",
      path: "320_meetings_day/up.sql",
      checksum:
        "bf69a4a940711dad3312874ed0f43896e7d76e20157257fb01deca7724cdd637",
      description:
        "A member's day on Home (kg_day_briefs: the brief last written and a hash of what it was written from; kg_day_changes: what changed since) (keeper-meetings KG-28)",
    },
    {
      id: "330_pages_comments",
      context: "pages",
      path: "330_pages_comments/up.sql",
      checksum:
        "c951c1d1111d22de55a584e39d74f24f195f27b3406ec8a079e68d7450ce139b",
      description:
        "Comments on a page's blocks, in threads (kp_comments: the thread's first comment carries resolved_at; a deleted comment keeps its row) (keeper-collab KC-6)",
    },
    {
      id: "340_pages_mentions",
      context: "pages",
      path: "340_pages_mentions/up.sql",
      checksum:
        "7089f566ead90f6f9301f0d1a59f58cee785427cacbc04b94c99f7eb1ac4ee70",
      description:
        "Who and what each block mentions (kp_mentions: people from the mention inline type, pages from pageLink), rebuilt with kp_blocks on every merge (keeper-collab KC-8)",
    },
    {
      id: "350_pages_inbox",
      context: "pages",
      path: "350_pages_inbox/up.sql",
      checksum:
        "7dd8e1a919af615badb3290e0e434ebf3dc7ea5633b58fe7e415a818c7aa9af4",
      description:
        "Keeper's own inbox (kp_inbox_items: mentions in pages and comments, replies in threads; once per person, block and day for page mentions) (keeper-collab KC-9)",
    },
    {
      id: "360_pages_databases",
      context: "pages",
      path: "360_pages_databases/up.sql",
      checksum:
        "3671910628db87bbe2da74eefea3ed0f4096de7fe3a131ed934b2298d3280ed9",
      description:
        "Databases whose rows are pages (kp_databases, kp_db_properties, kp_row_values with typed sort copies, kp_row_people, kp_db_views, and the rows index on kp_pages) (keeper-databases KD-1)",
    },
    {
      id: "370_pages_search",
      context: "pages",
      path: "370_pages_search/up.sql",
      checksum:
        "725abe2dc07802f343c324840ee70f388d5053a9bbbe09e9eafc8992242645fd",
      description:
        "Full-text search, one FTS5 row per page (kp_search_docs, kp_search_fts), and the links between pages (kp_links), backfilled from titles and kp_blocks (keeper-sharing KS-1)",
    },
    {
      id: "380_pages_sharing",
      context: "pages",
      path: "380_pages_sharing/up.sql",
      checksum:
        "ae99c31229186686269e738b3a54738e6c4040db60ba14e82a5c20fe2ae22fb6",
      description:
        "Page access beyond the workspace rule: grants to members, guests and the workspace (kp_page_grants), restrictions that stop inheritance (kp_page_restrictions), and public links (kp_public_links) (keeper-sharing KS-4)",
    },
    {
      id: "390_pages_relations",
      context: "pages",
      path: "390_pages_relations/up.sql",
      checksum:
        "ed4591d3db5b0f44f9f7fa0c71f90abe8a09839ce5abc80fc542a5bd918cbff1",
      description:
        "Relations between database rows (kp_row_relations, with the reverse index), what computed properties read (kp_formula_deps), and computed, stale and error on kp_row_values (keeper-databases-plus KA-2)",
    },
    {
      id: "400_pages_imports",
      context: "pages",
      path: "400_pages_imports/up.sql",
      checksum:
        "ea03df98fca040dffdaa2837f0d1f5cc2a0f41ee1ff3052bf389a2cc884e6e53",
      description:
        "Import jobs: one row per uploaded zip (kp_import_jobs) and one per entry planned from it (kp_import_items), advanced by the ImportJob Durable Object (keeper-release KR-4)",
    },
    {
      id: "410_pages_computed_stale",
      context: "pages",
      path: "410_pages_computed_stale/up.sql",
      checksum:
        "c2fb93071606b2a089ca9f74b57d377ff7f4f4d89ba242590184291b9f36233d",
      description:
        "A partial index on kp_row_values for the rows whose rollups and formulas wait to be recomputed (keeper-databases-plus KA-3)",
    },
    {
      id: "420_blocks_synced",
      context: "pages",
      path: "420_blocks_synced/up.sql",
      checksum:
        "313224fd906de0ca96fff2974ad6bddd17af8701e1556b18f809cdae8a0b97f4",
      description:
        "Synced blocks: one document shown on several pages (kp_synced_blocks) and the pages that show it (kp_synced_refs) (keeper-blocks KB-4)",
    },
    {
      id: "430_blocks_reminders",
      context: "pages",
      path: "430_blocks_reminders/up.sql",
      checksum:
        "99f63172069076ed4d9d758ed172a9ba5c304ef368888df1ab02a55bcd880fa8",
      description:
        "Reminders on date mentions, derived from page documents and sent by the workspace scheduler (kp_reminders) (keeper-blocks KB-7)",
    },
    {
      id: "450_pages_forms",
      context: "pages",
      path: "450_pages_forms/up.sql",
      checksum:
        "d622a8840b70687a4feadaeb9cff043d0c6b7691a2942ac10bf3d1926d7de890",
      description:
        "Public links to database forms (kp_form_links: the slug, its view and database, revocation, and the daily submission count) (keeper-databases-plus KA-7)",
    },
    {
      id: "460_pages_templates",
      context: "pages",
      path: "460_pages_templates/up.sql",
      checksum:
        "754a43c65451b5a5ed4dbd424b3e742ba5059d303ea8ed035130bedbeaad11c8",
      description:
        "Templates: one row per page marked as a template (kp_page_templates), copied with its sub-pages and databases when used (keeper-release KR-7)",
    },
    {
      id: "470_billing_teamspaces",
      context: "billing",
      path: "470_billing_teamspaces/up.sql",
      checksum:
        "914099c1fedfb10a4f4df3110f5cace88eb651b558bb8deb4fd5d651f254d820",
      description:
        "Teamspaces are projects and every plan allows any number of them: the plan-derived limit.projects rows become unlimited (keeper-teams KT-1)",
    },
    {
      id: "480_meetings_search",
      context: "meetings",
      path: "480_meetings_search/up.sql",
      checksum:
        "ce2450bae6a99a64d97a5a4cc4efe0997ce1e1ce5eab64432dfd68c2cefff4a7",
      description:
        "Full-text search over finished meetings' transcripts (kg_search_docs, kg_search_fts), for questions across meetings (keeper-meetings KG-17)",
    },
    {
      id: "490_pages_teamspaces",
      context: "pages",
      path: "490_pages_teamspaces/up.sql",
      checksum:
        "3c88a87d2bf53cc2fa6b8b49ee87db33d312cdf180983eb0ae72341a1f3ced61",
      description:
        "Teamspaces: Keeper's settings for a project (kp_teamspaces), the teamspace each page is in, and sibling positions unique per section (keeper-teams KT-2)",
    },
    {
      id: "500_webhooks_delivery_repair",
      context: "webhooks",
      path: "500_webhooks_delivery_repair/up.sql",
      checksum:
        "4bf1e8af2b61f323ed6070b7c867926618b3add2117a96c9a39180fae9b9f446",
      description:
        "When an endpoint and a subscription were turned on, replays of a delivery that worked, and rows whose outcome was never written (keeper-automation KU-3)",
    },
    {
      id: "510_membership_groups",
      context: "membership",
      path: "510_membership_groups/up.sql",
      checksum:
        "a21b7b52438fea0dfd75309473cbf35d76c547197818323d37fc10eba9fd0d8e",
      description:
        "Groups: named sets of a workspace's members (membership_groups, membership_group_members) and a group's role in a teamspace (membership_group_project_roles) (keeper-teams KT-4)",
    },
    {
      id: "520_pages_automations",
      context: "pages",
      path: "520_pages_automations/up.sql",
      checksum:
        "4ab6d3df5f76f6c9afc783c361cb30af5eadbdcc495bbc7acaa3385b1e618b3d",
      description:
        "Database automations and their runs (kp_automations, kp_automation_runs), and an inbox item's own words (keeper-automation KU-4)",
    },
    {
      id: "530_pages_slack",
      context: "pages",
      path: "530_pages_slack/up.sql",
      checksum:
        "8eb8ebd519e8e6e2bb7e627cac281b7003e6a1123bacc9527cb596d46b00abb2",
      description:
        "Slack channels an automation can post to, their URLs encrypted (kp_slack_destinations) (keeper-automation KU-6)",
    },
    {
      id: "540_pages_github",
      context: "pages",
      path: "540_pages_github/up.sql",
      checksum:
        "c4cd3348fa856f7a8b36b4f62d111b4abe99597651679df31bc0314d6ff63534",
      description:
        "The GitHub pull request a row's URL property points at (kp_github_links) (keeper-automation KU-7)",
    },
    {
      id: "550_pages_workspace_settings",
      context: "pages",
      path: "550_pages_workspace_settings/up.sql",
      checksum:
        "19057bdb1ac61b019f86575b9eb07af2279b9e399309d393cc640c64e25b3659",
      description:
        "What a workspace lets its people do with pages: guests, publishing, export and who makes teamspaces (kp_workspace_settings), and indexes to count and remove its public links (keeper-teams KT-5)",
    },
    {
      id: "560_identity_sso",
      context: "identity",
      path: "560_identity_sso/up.sql",
      checksum:
        "5344a7b5c5ff70c7216812824c68cec0b1d58532279691dff2ae761067874c99",
      description:
        "Email domains a workspace has verified, its identity provider connections and one-time sign-in keys (identity_org_domains, identity_sso_connections, identity_sso_once) (keeper-teams KT-6)",
    },
    {
      id: "570_meetings_chat",
      context: "meetings",
      path: "570_meetings_chat/up.sql",
      checksum:
        "88423db54ea1fc4d746b6321d8d022196b1d64fc11a79b922dd9d5dfd40034e5",
      description:
        "A member's conversations with the chat over their workspace, and their messages (kh_conversations, kh_messages) (keeper-chat KH-1)",
    },
    {
      id: "580_pages_knowledge",
      context: "pages",
      path: "580_pages_knowledge/up.sql",
      checksum:
        "63fc34b625db906df8adc1f43f822bf6c8a951df56cbcad738062d4ec151ada9",
      description:
        "Which databases hold a member's people, companies and tasks, and which columns Keeper fills (kp_role_databases) (keeper-knowledge KE-1)",
    },
    {
      id: "590_meetings_vocabulary",
      context: "meetings",
      path: "590_meetings_vocabulary/up.sql",
      checksum:
        "8582e20eeaa4e3c3d58b02d0b170336e64f31d865742efb1368a8b130a99ee91",
      description:
        "Terms the speech model spells as given (kg_vocabulary), a member's language, automatic notes and transcript retention (kg_member_prefs), and who recorded a meeting (kg_meetings.recorded_by) (keeper-transcripts KV-3)",
    },
    {
      id: "600_meetings_speakers",
      context: "meetings",
      path: "600_meetings_speakers/up.sql",
      checksum:
        "b15abc30816bd88a47749fbc4d77ecf95824045228821c2a67a9bcacb6ffceac",
      description:
        "Names for a transcript's speakers (kg_meeting_speakers) and when a transcript was deleted (kg_meetings.transcript_deleted_at) (keeper-transcripts KV-4)",
    },
    {
      id: "610_meetings_retention",
      context: "meetings",
      path: "610_meetings_retention/up.sql",
      checksum:
        "0c4a6f466eb0d80c22115c6304c0cd70c2757a722ba9dcc62ba37d0a97509876",
      description:
        "How many days a workspace keeps its transcripts (kg_workspace_prefs) (keeper-transcripts KV-6)",
    },
    {
      id: "620_meetings_final_pass",
      context: "meetings",
      path: "620_meetings_final_pass/up.sql",
      checksum:
        "2a15833d5989944ba6a94c95f0959978834e6393ae41c7eb827b739837b5c1f3",
      description:
        "Audio of a one-source recording kept until its speakers are told apart (kg_audio_chunks.final_pass, kg_meetings.final_pass_tries) (keeper-transcripts KV-8)",
    },
    {
      id: "630_meetings_notice",
      context: "meetings",
      path: "630_meetings_notice/up.sql",
      checksum:
        "fe07a2ae3ac7b7f6bd3e10daf9263c5225d04944322735cc009a67fa35c951f0",
      description:
        "The notice a member can paste when they record: whether it is offered or required, and its text (kg_member_prefs, kg_workspace_prefs) (keeper-consent KW-1)",
    },
    {
      id: "640_meetings_participant_links",
      context: "meetings",
      path: "640_meetings_participant_links/up.sql",
      checksum:
        "0061f86fd191f6c7a39edc826343d7a70725f8b1e49f3503887b6beb3278cd83",
      description:
        "Links with which the people in a meeting see who records it and stop it (kw_session_links) (keeper-consent KW-2)",
    },
    {
      id: "650_meetings_recording_rules",
      context: "meetings",
      path: "650_meetings_recording_rules/up.sql",
      checksum:
        "0520b14b84c4b20577afde4d3dd1a65a079708a940fd483c21a049ae524d1f41",
      description:
        "Which meetings a workspace lets its people record (kw_rules), and what was confirmed before one was (kw_rule_confirmations) (keeper-consent KW-3)",
    },
    {
      id: "660_meetings_workspace_ai",
      context: "meetings",
      path: "660_meetings_workspace_ai/up.sql",
      checksum:
        "3eda72f684e761d9b0c2960b2ef226d3f55246c6a883a9bf25b1bcefe52a4fdb",
      description:
        "What AI may do in a workspace and who reads its transcripts (kg_workspace_prefs) (keeper-consent KW-4)",
    },
    {
      id: "670_meetings_hide_numbers",
      context: "meetings",
      path: "670_meetings_hide_numbers/up.sql",
      checksum:
        "e89e4e3938d5b2a89f27ab2840f94b0c843878c86e5775cdbb3e94424aa34437",
      description:
        "Whether card, bank and ID numbers are taken out of transcripts before they are stored (kg_member_prefs, kg_workspace_prefs) (keeper-consent KW-5)",
    },
    {
      id: "680_pages_row_fills",
      context: "pages",
      path: "680_pages_row_fills/up.sql",
      checksum:
        "b924754a2b6d853c299b5315b1305706486bb1d7ef96a2924efa08a289b26c8a",
      description:
        "What Keeper filled into a member's rows, as hashes (kp_row_fills), and the pages a row is linked to (kp_row_page_links) (keeper-knowledge KE-2)",
    },
    {
      id: "690_meetings_fills",
      context: "meetings",
      path: "690_meetings_fills/up.sql",
      checksum:
        "4d8ad0deb4ca6c97f39dca6ac8d46f73a459b7c92992fff1923eb5e6c881496a",
      description:
        "Which meetings have filled their member's people and companies (kg_meeting_fills) (keeper-knowledge KE-2)",
    },
    {
      id: "700_identity_delegated_sessions",
      context: "identity",
      path: "700_identity_delegated_sessions/up.sql",
      checksum:
        "2a5a5a587afd199e237a20e316cc0694ed454a092650fd6895445c2eca2c717a",
      description:
        "A session made for an app of the person's, such as the web clipper: its label (keeper-automation KU-8)",
    },
    {
      id: "710_identity_scim",
      context: "identity",
      path: "710_identity_scim/up.sql",
      checksum:
        "014e62b1b8d90a10a95a3fd7388c6252c5ffacd0af8d33c3532e5611b92d2b1b",
      description:
        "SCIM tokens, and the people an identity provider provisioned",
    },
    {
      id: "720_meetings_spoken_names",
      context: "meetings",
      path: "720_meetings_spoken_names/up.sql",
      checksum:
        "05f69edd097348e6e1fc86a45d26733dde706cd70e4bb5e895fcfcd6193c23e1",
      description:
        "Who a call showed as speaking, held until its transcript is finished (kg_spoken_names) (keeper-transcripts KV-9)",
    },
    {
      id: "730_pages_row_shares",
      context: "pages",
      path: "730_pages_row_shares/up.sql",
      checksum:
        "f922e49a3d09dc9fa3629afdea1daa635f73edbb423a71a1b923649dab3fe961",
      description:
        "Rows shared with a teamspace (kp_row_shares) and rows merged into another (kp_row_merges) (keeper-knowledge KE-7)",
    },
    {
      id: "740_meetings_briefs",
      context: "meetings",
      path: "740_meetings_briefs/up.sql",
      checksum:
        "e8accef5ac6a0fdd686808ffe6d7452a1da27568befa78ebd4118b66941824d7",
      description:
        "The points written for a member before a meeting (kg_meeting_briefs) (keeper-knowledge KE-6)",
    },
    {
      id: "750_meetings_chat_prompts",
      context: "meetings",
      path: "750_meetings_chat_prompts/up.sql",
      checksum:
        "f2eff83b1a1cb583bb61942c91e2e53da9429dbe240da64b2de4ef3f02c6aaf5",
      description:
        "Prompts members save for the chat, their own or the workspace's (kh_prompts) (keeper-chat KH-5)",
    },
    {
      id: "760_identity_sign_in_history",
      context: "identity",
      path: "760_identity_sign_in_history/up.sql",
      checksum:
        "d2c8be79d1d0c82968c961d32ac940c10df9145d5fce0761a80e36bbee4a702d",
      description:
        "Indexes that find the oldest security events, sessions and sign-in codes, for their deletion after 12 months (keeper-release KR-11)",
    },
    {
      id: "770_identity_key_makers",
      context: "identity",
      path: "770_identity_key_makers/up.sql",
      checksum:
        "8640c01226e044b403b8d21ea20c5150a7dcc473eefa844185e04227bcd457c8",
      description:
        "Finds the API keys somebody made, to end them when they leave the workspace (keeper-teams KT-7)",
    },
    {
      id: "780_identity_login_attempts",
      context: "identity",
      path: "780_identity_login_attempts/up.sql",
      checksum:
        "66a10ffc2f0e515927f9eed4fe4e9b6a80dacd5af8242c9ce95006b0817ed581",
      description:
        "How many wrong codes were tried on a sign-in code (keeper-release KR-13)",
    },
    {
      id: "790_identity_code_sends",
      context: "identity",
      path: "790_identity_code_sends/up.sql",
      checksum:
        "65d01225431a60bda249ff17abcfd6b824351a04058fb3cd7bfcc782a0bf6d5d",
      description:
        "How long a sign-in code is and which client network asked for it, to limit the codes sent (keeper-release KR-14)",
    },
    {
      id: "800_meetings_chat_depth",
      context: "meetings",
      path: "800_meetings_chat_depth/up.sql",
      checksum:
        "1e8f1c258d8e2766aad2c7abc14ab741b05280dba6e7fd63d1b5b49cf16fd29c",
      description:
        "Whether a workspace fixed the chat to Fast or Deep (kg_workspace_prefs.chat_depth) (keeper-chat KH-7)",
    },
    {
      id: "810_meetings_follow_ups",
      context: "meetings",
      path: "810_meetings_follow_ups/up.sql",
      checksum:
        "31c8c79d341dd78e9a171fb9aba67976a89962d1c1df393b6b47ffabe0373f67",
      description:
        "Drafts of the message that follows a meeting (kx_drafts), each its member's alone and kept 30 days (keeper-followup KX-2)",
    },
    {
      id: "820_meetings_guest_transcripts",
      context: "meetings",
      path: "820_meetings_guest_transcripts/up.sql",
      checksum:
        "d98fbcf090ca86247ceca472d2f32ac66334cca67076f6ce0b315c946e390b60",
      description:
        "Whether a meeting's transcript is open to guests of its page, off by default, and when it was last shared with attendees (keeper-followup KX-4)",
    },
    {
      id: "830_meetings_series",
      context: "meetings",
      path: "830_meetings_series/up.sql",
      checksum:
        "888720007ab778cbd42508588f9cdb39498cf362e9834525c7858b4180138aa4",
      description:
        "Where a member files a recurring meeting, and the template its notes follow (kg_series) (keeper-followup KX-5)",
    },
    {
      id: "840_pages_note_posts",
      context: "pages",
      path: "840_pages_note_posts/up.sql",
      checksum:
        "2a5da5f5ff4371ae3369e2ac720f9543c57d584061b5f955642709ee197bd34b",
      description:
        "Which Slack channel the meeting notes of a teamspace or of a member's recurring meeting are posted to (kx_note_rules), and each post (kx_note_posts) (keeper-followup KX-6)",
    },
    {
      id: "850_meetings_follow_up_sending",
      context: "meetings",
      path: "850_meetings_follow_up_sending/up.sql",
      checksum:
        "f435b10662abc413411a4d39d7c4a69adbbe170463f74a585a1db989b4bd5566",
      description:
        "A follow-up's sending: when, from which of the member's addresses, and what became of it (kx_drafts) (keeper-followup KX-3)",
    },
    {
      id: "860_integrations_mail_accounts",
      context: "integrations",
      path: "860_integrations_mail_accounts/up.sql",
      checksum:
        "5d4cd18b5894190ff9840616e3191b685cec8b0d168faffbcbf442234afac20c",
      description:
        "A member's own Gmail or Outlook, to send with and not to read (integrations_mail_accounts) (keeper-followup KX-3)",
    },
    {
      id: "870_meetings_snapshots",
      context: "meetings",
      path: "870_meetings_snapshots/up.sql",
      checksum:
        "2577ae8b57440bfe01f4445683c67474af63e09c0b7068dc6f16dfe9cacdb525",
      description:
        "Pictures of what a shared tab or window showed while a meeting was recorded (kg_snapshots) (keeper-capture KY-1)",
    },
    {
      id: "880_meetings_todos_moved",
      context: "meetings",
      path: "880_meetings_todos_moved/up.sql",
      checksum:
        "91e9a0a6e744a283c3529480644570a9b5cc77df3bebbeb0d9ef8f0d1ebc2e42",
      description:
        "When a to-do was copied to its member's Tasks database (kg_todos.moved_at) (keeper-knowledge KE-5)",
    },
    {
      id: "881_pages_tasks_sharing_asked_again",
      context: "pages",
      path: "881_pages_tasks_sharing_asked_again/up.sql",
      checksum:
        "f4d92c6256eb166183e0d3d737b771421500bb7d298822105ec60ab0591b7d0e",
      description:
        "Asks again before a shared Tasks database is filled, now that to-dos go there too (kp_role_databases.shared_ok) (keeper-knowledge KE-5)",
    },
  ],
};
