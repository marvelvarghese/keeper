# Contributing

Thank you for helping. This page says how a change lands here, how to run
the tests, and where to report a security problem. The longer, as-built
version for maintainers is [docs/keeper/STATE.md](docs/keeper/STATE.md); a
coding agent starts at [AGENTS.md](AGENTS.md).

## How a change lands

Work is planned as epics under [`specs/epics/`](specs/epics/README.md). Each
epic lists its tasks, and each task has a contract in
`tasks/<KEY>.TaskContract.yaml` saying what it changes (`affects`) and what
"done" means (`doneWhen`).

1. **One task, one pull request.** Pick a task, or open an issue first for
   anything that has none.
2. **The branch** is `orun/<KEY>-<short-slug>`, the key in capitals as
   issued (`orun/KR-6-export`).
3. **Every commit** ends with the trailer `Orun-Task: <KEY>`.
4. **The pull request** says what changed, why, what you checked with exact
   commands and counts, and what is known not to work. Its body ends with
   the manifest line CI reads:
   `<!-- orun:manifest {"version":1,"task":"<KEY>","epic":"<epic-slug>"} -->`.
5. **Review.** Anything touching sign-in, invitations, sharing, imports of
   untrusted files, or anything that could cross workspaces gets an
   independent review before it merges. Fix what it finds on the same branch,
   with a test that fails before the fix.
6. **Merge** when every check is green: squash, never force-push a shared
   branch (merge `main` into it instead). A merge to `main` deploys the
   changed components to stage, then prod.

Database changes are a new numbered directory under
`packages/db/src/migrations/` (the next free number in tens on `main`) with
an `up.sql` registered with its SHA-256 in `packages/db/src/manifest.ts`.
Never edit a migration that has been applied.

Do not hand-edit `pnpm-lock.yaml` (let pnpm write it), a rendered
`wrangler.jsonc` (edit `wrangler.template.jsonc`), or
`ai/context/deployment.md` (it is regenerated).

## Running the suites

Node.js 20 or later and pnpm 10.

```bash
pnpm install
pnpm typecheck
pnpm lint
pnpm test
```

One component's tests are in `tests/<component>`, run with jest:

```bash
cd tests/pages-worker && pnpm test
```

Suites that read a rendered Worker config need it first, once per checkout,
for example `pnpm --filter @saas/api-edge wire:fixture`. The SDK uses vitest
in its own package. With the `orun` CLI, `orun validate --intent intent.yaml`
and `orun plan --changed --intent intent.yaml` show what CI will run.

## The interface

The app's language — type, spacing, colour, copy — is
[docs/keeper/ui-brief.md](docs/keeper/ui-brief.md). Keep screens quiet: one
action that matters, plain words, no decoration that carries no meaning.

## Reporting a security problem

Please do not open a public issue for a vulnerability. Write to the private
address the maintainers publish here:

> **Security contact: to be named by the owner before the repository is public.**

Include what you found, how to reproduce it and what it lets someone do.
You will get an answer before anything about it is made public.

## Licence

By contributing you agree that your contribution is licensed under the
licence in [`LICENSE`](LICENSE) (GNU AGPL-3.0, once the owner has added it).
