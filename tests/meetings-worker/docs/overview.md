# meetings-worker-tests

meetings-worker's tests — create, read and list meetings, upload audio, stop, transcribe, sweep and read the transcript with the real router and repository on a real SQLite engine, pages-worker stood in for — run on dev

A workspace package built by the turbo pipeline. It deploys nothing on its own — its lane tests, builds and type-checks it.

Unlike most test components, it subscribes with profile `verify`, not `quick-check`: its jest suite actually runs in CI.

## Depends on

- (none)

## Depended on by

- (none)
