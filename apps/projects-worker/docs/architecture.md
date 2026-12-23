# projects-worker — architecture

A `cloudflare-worker-turbo` component: TypeScript built by the turbo pipeline
from `apps/projects-worker`, deployed per environment by its CI lane.

## Bindings and wiring

- **Service bindings** → `membership-worker`, `policy-worker`, `billing-worker` —
  in-process RPC to sibling Workers; no public hops between contexts.
- **Wired configuration** (resolved at deploy time from job-output
  secrets published by the infrastructure terraform; names only):
  `WIRING_CLOUDFLARE_D1_STAGE`, `WIRING_CLOUDFLARE_D1_PROD`.

## Boundaries

This Worker owns its bounded context: its data, its invariants, its
API surface (exposed to the fleet through the edge). Cross-context calls
go over service bindings; nothing else may reach into its storage.

## Teamspaces

A teamspace is a project (keeper-teams KT-2). `src/teamspaces.ts` (KR-20)
answers about one as its own routes do. A private teamspace is listed and read
by its people and by whoever manages every teamspace; for anyone else it is not
there. `DELETE` on a teamspace answers 409 with `details.reason = "teamspace"`:
pages-worker archives it, with its settings. A project whose teamspace could
not be made has no settings yet, and is put away as a project.
