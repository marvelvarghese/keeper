# keeper-mcp — implementation plan

Milestones land in order. Each task is one pull request on an
`orun/KM-<n>-<slug>` branch with the `Orun-Task: KM-<n>` trailer, following
`docs/keeper/STATE.md` §5. Every task in this epic touches who may do what, so
every PR gets an independent review before merge (STATE.md §5.5); KM-9 is the
whole-door review before prod.

## KM1 — agent connections

The grant, and `pages-worker` learning to act for an agent. Nothing speaks MCP
yet, but everything an MCP tool will call exists and is tested against
`pages-worker`'s real router on `node:sqlite`: a confined token, a read token,
block-level writes, versions under the connection's name.

**Done when**
- the connections migration is applied on stage and prod
- a member creates, lists and revokes connections through the edge and the SDK; the token appears once and is stored hashed
- `pages-worker` tests show a read connection refused on every non-GET route and a confined one refused outside its tree, on every route
- a write as a connection leaves two versions: the state before (unless already kept) and the state after, under `agc_…`
- `POST/PATCH/DELETE …/blocks` change only the target block, and leave a block type the server does not know untouched
- Settings → Agents lists, creates and revokes tokens on stage

**Tasks**
- KM-1: `kp_agent_connections`, token issue and resolve, the connection routes at the edge and in the SDK
- KM-2: the agent actor in `pages-worker`: access, tree confinement and version attribution on every route
- KM-3: block-level writes, page content as blocks, and title search in `pages-worker`
- KM-4: Settings → Agents in the app

## KM2 — the tools, over a token

Markdown in and out, the MCP server, and the stage door.

**Done when**
- `packages/blocks/markdown` round-trips every row of design §5 and a 200-block page
- `mcp-worker` deploys internal on stage and prod; its suite runs in CI under `profile: verify`
- `/mcp` answers on the stage edge and 404 on prod (`MCP_ENABLED`)
- from Claude Code with a stage token: "make a page called Trip plan with a packing checklist" makes it, with to-do blocks, in the member's sidebar
- a read token's `tools/list` has five tools, and a forced write call is refused

**Tasks**
- KM-5: Markdown ↔ blocks on mdast in `packages/blocks`
- KM-6: `apps/mcp-worker`: the ten tools over bearer tokens, the data envelope, idempotency, the manifest test
- KM-7: `/mcp` at the edge behind `MCP_ENABLED`, its rate family, and the stage check with Claude Code

## KM3 — OAuth, reviewed, on prod

OAuth end to end, an independent review of the whole agent door, then prod.

**Done when**
- adding the stage URL to Claude registers the client, opens `/connect`, and after Allow the client is connected
- a consent request works once, expires in ten minutes, and PKCE without S256 is refused
- the review report is linked from `IMPLEMENTATION-STATUS.md`, every finding is fixed or recorded as accepted by the owner, and each fix has a test
- `MCP_ENABLED` is true on prod, and rows 15–17 are verified on prod with Claude
- keeper-core's status reads KP2 shipped

**Tasks**
- KM-8: OAuth 2.1 with registration and PKCE in `mcp-worker`, its edge paths, and the consent screen
- KM-9: independent security review of the agent door, fixes, and prod enabled
- KM-10: close-out: rows 15–17 verified on prod, keeper-core KP2 shipped

## Sequencing note

Needs keeper-files KF-4 (`packages/blocks` and Keeper's server schema) before
KM-3 and KM-5. KM-1 → KM-2 → KM-3 in order (each builds on the last's actor
code); KM-4 needs KM-1; KM-5 can run beside KM1. KM-6 must deploy before KM-7
adds the edge's `MCP_WORKER` binding (a binding to a missing Worker fails the
deploy). KM-6 adds the `keeper-mcp-<env>` KV namespace to `cloudflare-kv`
(idempotency now, OAuth state in KM-8), with an enforced `dependsOn` so
the namespace applies before the worker that binds it. KM-10 needs sign-in on prod, which is the first task
of keeper-release; until then KM-10 verifies on stage and leaves the rows
unticked with the reason.

keeper-collab (KC) depends on this epic: its version and comment tools are
registered in `mcp-worker`, and its room broadcast hooks the agent writes
`pages-worker` makes here.
