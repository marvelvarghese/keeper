# keeper-core — risks and open questions

Each entry is a letter, a title, and a state: **RISK** (open, with a
mitigation), **RESOLVED** (decided; say what and why), **ACCEPTED** (a cost we
carry knowingly), **SETTLED** (decided for now; revisit on a stated cadence).

## KP-A — block ↔ Yjs conversion inside a Worker (RESOLVED by spike, 2026-12-10)

MCP writes and the projection need the server to turn blocks into a Yjs update
and back. Spiked in the Workers runtime before the build (BlockNote 0.57.1,
yjs 13.6): `blocksToYDoc` and `yXmlFragmentToBlocks` from
`@blocknote/server-util` work in a Worker, keeping block ids and nesting.
The Markdown and HTML helpers do not: they need a DOM. Decision: the server
uses BlockNote only for blocks ↔ Yjs, and Markdown ↔ blocks is our own
converter on mdast in `packages/blocks`, which needs no DOM. Cost carried: the
conversion bundle is about 1.7 MB gzipped, so it lives in `pages-worker` and
`sync-worker` only, never in the edge.

## KP-B — "all feature parity" (RESOLVED)

The request was full parity with Notion. Notion is about ten years of work,
and AFFiNE and AppFlowy, each with a funded team and several years, are not at
parity either. Decision: this epic is the core a person uses every day, and
`design.md` §6 maps every remaining feature to a named later epic or to "not
planned". Parity is the direction, reached epic by epic.

## KP-C — build on AFFiNE or AppFlowy code (RESOLVED)

Rejected. AppFlowy is Flutter and Rust on Postgres under AGPL. AFFiNE is a
NestJS server on Postgres and Redis. Neither runs on Workers and D1, and a
fork would mean operating their stack, not Orun's. They are references for
features and feel.

## KP-D — the editor (RESOLVED)

BlockNote: React, a Notion-style block model with slash menu and drag handles
built in, Yjs collaboration supported, MPL-2.0. Rejected: BlockSuite (AFFiNE's
editor; web components, a larger surface, tied to AFFiNE's own store), Tiptap
alone (everything block-like would be ours to build), Plate (no first-class
block ids). Note that BlockNote's `xl-` packages (columns, PDF export, AI) are
GPL-3.0 or paid; under KP-E's licence the GPL ones are usable, and this epic
uses none.

## KP-E — the licence (SETTLED, the owner's call)

AGPL-3.0, as AppFlowy chose: anyone may run and change it, and a hosted fork
must publish its changes. MIT would get more casual adoption and let anyone
close it. The baseline repository carries no licence file; publishing
baseline-derived code needs sourceplane's say-so, which is the owner's to
give. Revisit before KP6 makes the repository public.

## KP-F — D1 limits (RISK, mitigated)

A D1 row holds about 2 MB and a database 10 GB. A page document over 1 MB
moves to R2 (`r2_key`), versions always live in R2, and a document over 5 MB is
refused. `kp_blocks` is the table that grows; at roughly 1 KB a block, 10 GB is
on the order of ten million blocks across all workspaces. Past that the answer
is a database per workspace, which is a later epic's work and does not change
the routes.

## KP-G — the live room (RISK, mitigated)

A Durable Object per open page. Hibernation keeps idle rooms free of memory
charges; the done-when list for KP3 checks it. A room that crashes loses at
most two seconds of edits, which the clients resend on reconnect because Yjs
sync is state-based. HTTP autosave stays as the fallback path.

## KP-H — OAuth for MCP on top of the baseline's identity (RISK)

The MCP worker must act as an OAuth server whose login is the baseline's
session. Cloudflare's OAuth provider library does the protocol; the unknown is
the hand-off to `identity-worker`. Mitigation: bearer tokens land first inside
KP2, so the tools are usable and tested before OAuth is; OAuth is its own task.

## KP-I — an agent can wreck a page (RESOLVED)

Every agent write is a version that one click restores. A connection is read
or write, can be confined to one page tree, never exceeds its member, and can
be revoked. `trash_page` moves to trash; no tool deletes permanently.

## KP-J — R2 on the Cloudflare connection (RISK)

The inherited Cloudflare connection is known to cover Workers, KV and D1. R2
and Durable Objects have not been used through it. Check in KP1's first
infrastructure task; if the token lacks R2, the owner widens it. No fallback:
files need object storage.

## KP-K — the baseline may run in solo mode (RISK)

An earlier cirrus build had `SOLO_MODE` on, hiding members and invites.
Keeper needs them. Verify against baseline-v29 after the bootstrap and
switch it off in KP1 if set.

## KP-L — page permissions (RISK, mitigated)

Inherited grants are where Notion clones go wrong. One rule: a page's
effective access is its nearest ancestor's grants, own grants included; a page
either inherits or is restricted, with no deny entries. One function computes
it and every read path, the room and every MCP tool call that function. KP5's
done-when list tests the three leaks that matter: the tree, search, and MCP.

## KP-M — web only (ACCEPTED)

No offline mode and no native apps in this epic. AFFiNE and AppFlowy lead with
both, and it cost them their collaboration and sharing. Because the document
is already Yjs, offline is an addition later (a local store and a sync on
reconnect), not a rewrite.

## KP-N — database queries on D1 (RISK, mitigated)

Filtering JSON values does not scale. Each value is also written to a typed
column (`sort_text`, `sort_num`) with an index, and a view query is built only
from those. A view pages at 100 rows. KP4 is done only when 5,000 rows open in
under a second.

## KP-O — Notion import fidelity (ACCEPTED)

Import reads Notion's Markdown and CSV export, not its API. Databases arrive as
tables with text, number, select and date properties; relations, formulas,
comments and history do not survive. Good enough to move a workspace; a
fuller importer over Notion's API can follow.

## KP-P — pages that try to steer an agent (RISK)

Page text returned by `get_page` may contain instructions planted by another
editor or an imported document. The server marks returned content as data and
the tool descriptions say so, but no server can make a client's model obey
that. Confined, read-only connections are the real limit, and the docs will
say so plainly.

## KP-Q — the name (RESOLVED, with a flag)

The owner named the product Keeper on 2026-12-10. The first build under a
working name was discarded and the product re-bootstrapped as `keeper`, so the
repository, Workers, database and URLs all carry the name. Flag: Keeper
Security sells a well-known password manager called Keeper, a software
trademark. That matters when the repository goes public in KP6, not before.
Revisit then; a distinct public name (for example "Keeper Notes") is the cheap
way out.

## KP-R — the baseline UI is deleted, not kept (ACCEPTED)

Removing the console's screens means there is no UI for billing, usage, API
keys, webhooks or projects. Billing is off and nothing in this epic needs the
others. If a later epic needs one, it gets a Keeper screen then.

## KP-S — CI did not run the baseline's tests (RISK, mitigated)

The baseline's test components use a profile that only installs. Every test
component this epic adds uses the `verify` profile so its suite gates the PR,
and each pull request records the local runs of the suites it touched.
