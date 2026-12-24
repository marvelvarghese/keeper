# zapier: runbook

## Try it

`pnpm --filter @saas/zapier-tests test` runs the triggers and actions against
the real pages-worker on SQLite. Against stage: bundle `src/index.ts`, give it a
`Send` over `fetch`, stage's addresses as `places`, and the key of a throwaway
workspace.

## What is left before anyone can use it

1. **The owner's yes to Zapier's terms.** The app needs Zapier's own packages,
   which come under Zapier's licence and its platform agreement. Until then none
   of them is installed here.
2. The app on Zapier's platform: a thin layer that turns these functions into
   its triggers and actions, `KeeperProblem` into its errors, and asks for
   `meetingNotes` only when a Zap runs.
3. The two lists named in [architecture](architecture.md) in the public API's
   document.
4. A Zapier account, Zapier's checks and its review: the owner's steps.
