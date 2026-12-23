# meetings-worker-tests — architecture

A `turbo-package` component: TypeScript built by the turbo pipeline from
`tests/meetings-worker`.

- **Runner**: jest with ts-jest in ESM mode, like every other `tests/*`
  package.
- **Database**: a real SQLite engine (`node:sqlite`, Node 22.5 or newer) with
  every migration applied through the migration runner's own statement
  splitter, presented to the worker as a D1 binding, as `tests/pages-worker`
  does. An `intercept` hook runs before each statement, so a test can make
  one fail.
- **Sibling workers**: membership-worker answers role facts from a table of
  test members; policy-worker evaluates the real `@saas/policy-engine`.
  pages-worker is a recording stub: it writes a `kp_pages` row on create,
  answers reads from a set of pages the test marks unreadable, and trashes on
  delete.
- **Entry point**: the worker's real `route`, called with the public path and
  the actor headers the edge sets, and a `ctx` whose `waitUntil` work a test
  awaits with `world.settle()`.
- **Audio and speech-to-text (KG-3)**: R2 is an in-memory `AudioStore`
  (`Env.AUDIO_STORE`) that records deletes; the transcriber is the worker's
  fake (`Env.TRANSCRIBER`), which reads the "audio" as text and answers one
  one-second segment per `|`-separated part, and can be made to fail. The
  sweeper is called directly (`sweep(env)`), with row times moved back to
  age chunks and meetings.

## Boundaries

A test package, not a runtime: it holds no credentials and opens no
connections.
