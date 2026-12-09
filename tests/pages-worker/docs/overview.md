# pages-worker-tests

pages-worker's tests — the page tree, the merge function and the block projection against a real SQLite engine — run on dev

A workspace package built by the turbo pipeline. It deploys nothing on its own — its lane tests, builds and type-checks it.

Unlike the other test components, it subscribes with profile `verify`, not `quick-check`: its jest suite actually runs in CI.

## Depends on

- (none)

## Depended on by

- (none)
