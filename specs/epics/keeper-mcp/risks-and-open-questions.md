# keeper-mcp — risks and open questions

States: **RISK** (open, with a mitigation), **RESOLVED** (decided; what and
why), **ACCEPTED** (a cost carried knowingly), **SETTLED** (decided for now;
revisit on a stated cadence), **OPEN** (the owner's call; says who decides).

## KM-A — where the scope is enforced (RESOLVED)

In `pages-worker`, on every route, from the connection row, not in the tool
code. If it lived in `mcp-worker`, any future caller of `pages-worker` with an
agent header (the room, an automation) would have to re-implement it, and a
missed check in one tool would be a leak. The tools also hide what a read
connection cannot do, but that is presentation.

## KM-B — an agent token must never be a session (RESOLVED)

Agent tokens (`kpa_…`) and OAuth access tokens are checked only by
`mcp-worker`. The edge never sends them to identity-worker, and `/mcp` is the
only edge path that accepts them. A test asserts a `kpa_` token on a
`/v1/organizations/…` route answers 401.

## KM-C — pages that try to steer an agent (RISK, carried from keeper-core KP-P)

Page text is returned inside an escaped `<keeper-page … untrusted-content>`
envelope and the tool descriptions say it is data. No server can make a
client's model obey that. The real limits are server-side and do not depend
on the model: a read connection cannot write, a confined connection cannot
see outside its tree, no tool deletes permanently, every write is a version
that one restore undoes. Settings → Agents says nothing more than "Read" or
"Can edit"; the self-host guide (KP6) will say plainly that a write
connection on a page others edit can be steered by what they write.

## KM-D — OAuth on top of a bearer-in-localStorage app (RESOLVED)

keeper-core's KP-H asked how OAuth hands off to identity-worker. It does not:
the consent screen is the app, which already holds the member's session, and
approval is a normal authenticated call through the edge. The authorization
server (`workers-oauth-provider`) never sees a password or a session token;
it only sees the member's id after the edge resolved it.

## KM-E — `workers-oauth-provider` versions and the MCP auth spec (RISK)

The MCP authorization spec has moved (protected-resource metadata, resource
indicators). The library may lag. KM-8 pins a version, checks the metadata
endpoints Claude and the MCP inspector actually request, and serves any
missing document from `mcp-worker` itself. A spec change later is a library
bump plus a test against the same clients.

## KM-F — dynamic registration is open to anyone (ACCEPTED, limited)

Any client can register. Registration grants nothing without a member's
Allow, but it writes KV. The `oauth` rate family caps it per IP; clients
unused for 30 days are not cleaned up in this epic (the provider keeps them).

## KM-G — revocation takes one call to bite, OAuth grants linger (ACCEPTED)

Revoking marks the row; `pages-worker` checks the row on every call, so the
next call fails. The OAuth grant stays in KV until its refresh token expires
and is useless meanwhile. Deleting grants from Settings would need
`pages-worker` to call `mcp-worker`, which already calls it: a binding cycle
for no security gain.

## KM-H — the before-state version doubles version writes for agents (ACCEPTED)

An agent write can add two version rows. Retention keeps 100 per page, so a
busy agent pushes out older human versions sooner. The before-state row is
skipped when the newest version already holds that state, so a run of agent
writes adds one row each, not two. Revisit if history fills with agent rows:
one version per connection per ten minutes is the obvious next rule.

## KM-I — Markdown loses colour and underline (ACCEPTED)

Markdown has no colour. `get_page` drops colours and `update_block` writes the
block without them. Untouched blocks keep theirs. The tool description says so.

## KM-J — MCP on prod before review (RESOLVED)

Every merge deploys stage and prod. `MCP_ENABLED` is `"false"` in prod until
KM-9's independent review passes, so the agent door is open only on stage
while it is built.

## KM-K — who reviews (OPEN, the owner decides)

KM-9 needs an independent reviewer: someone (or an agent session) that did not
write KM-1 to KM-8 and is handed the code, not the conclusions. The owner
decides who, and whether a finding may be accepted rather than fixed.

## KM-L — prod sign-in does not exist yet (RISK)

Nobody can sign in on prod until keeper-release's first task sets an email
domain or OAuth credentials (STATE.md §2). KM-10 cannot verify rows 15–17 on
prod before that; it verifies on stage and leaves them unticked with the
reason, and the rows are ticked when prod sign-in lands.
