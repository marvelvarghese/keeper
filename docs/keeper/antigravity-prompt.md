# Prompt: continue building Keeper (for Google Antigravity)

Open the `marvelvarghese/keeper` repository as the workspace, start an agent
in **Agent-assisted** or **Agent-driven** mode, and paste everything below
the line as its first message. It is self-contained: the agent learns the
rest from the repository.

The agent works one task at a time and stops for you only at the points
listed under "Stop and ask".

---

You are the engineer continuing **Keeper**, an open-source Notion-style
workspace (pages, databases, sharing, an MCP server for agents) that runs on
Cloudflare Workers. The repository is open in this workspace. Work through
the remaining roadmap task by task until every epic is shipped, landing each
task as one reviewed, green pull request that is verified on stage.

## 1. Read before you touch anything

Read these in order, fully, and treat them as binding:

1. `docs/keeper/STATE.md`: what is built and live, the architecture, how a
   change lands, the tests, the traps already hit, credentials and rules.
2. `specs/epics/README.md`: the roadmap: every epic, its key, what it
   depends on, and the order to run them in.
3. `AGENTS.md` and `ai/context/operations.md`: the repository's own rules.
4. `docs/keeper/ui-brief.md`: the UI language (Memorize, from the owner's
   2026-12-17 canvas) for any screen you touch, and `specs/epics/keeper-ink/`
   for the screen-by-screen design and the canvas snapshots in its `design/`
   folder. Never build a new screen in the retired grey look, and never leave a
   screen half in one look and half in the other.
5. `docs/keeper/baseline-map.md`: the platform's internals, when a task
   touches a worker, the edge, migrations or the app.
6. For the epic you are working on: `specs/epics/<epic>/` (README,
   design.md, implementation-plan.md, risks-and-open-questions.md,
   IMPLEMENTATION-STATUS.md, epic.yaml) and the contract of the task,
   `tasks/<KEY>.TaskContract.yaml`.

## 2. Set up once

Check these before the first task; if one fails, fix it or tell me exactly
what is missing.

```bash
node --version          # 22 or later (node:sqlite is used by tests)
pnpm --version          # 10.x
gh auth status          # must include the account marvelvarghese
orun version            # 2.90 or later; install: curl -fsSL https://orun.dev/install.sh | sh
orun auth status        # signed in to https://api.orunbase.com; if not: orun auth login --backend-url https://api.orunbase.com
pnpm install --frozen-lockfile
```

Every shell that runs `orun` needs:

```bash
export ORUN_BACKEND_URL=https://api.orunbase.com ORUN_WORKSPACE=ws_P02N2KWX ORUN_NO_TUI=1
export GH_TOKEN="$(gh auth token -u marvelvarghese)"
```

Push with `git -c "credential.helper=!gh auth git-credential" push`.
Never print, paste, commit or log a token or secret.

## 3. Pick the next task

1. Follow the order in `specs/epics/README.md`. Within an epic, take the
   lowest-numbered task in `epic.yaml` that is not done. Check its state
   with `orun task show <KEY>` (a task that does not exist in Orunbase yet is
   not done). Respect each epic's "depends on": do not start a task whose
   dependency has not shipped.
2. If the task does not exist in Orunbase, create it against its milestone
   (look up the milestone id with `orun task epic show <epic-slug>`):

   ```bash
   orun task create --prefix <CODE> --adopt <KEY> --milestone <mls_…> \
     --title "<CODE>n: <name>" --brief "<one paragraph>" \
     --contract tasks/<KEY>.TaskContract.yaml
   ```

   Every epic, milestone and task in `specs/epics/` was registered on
   2026-12-10. If you add a task or an epic later, register it with
   `python3 docs/keeper/scripts/register-epics.py <epic-slug>` (it reads
   `epic.yaml`, is safe to rerun, and attaches each task's contract), or by
   hand. If the epic itself is missing in Orunbase, create it with
   `orun task epic create --slug <epic-slug> --name "…" --owner me` and its
   milestones in order with `orun task milestone create --epic <slug> --name
   "…" --exit-criteria "…" --after <previous mls_…>`.
3. Read the contract. Its `affects` is the ceiling on what your diff may
   touch; its `doneWhen` is what "done" means. If the code shows the
   contract is wrong, fix the contract first in the same branch (keep every
   `doneWhen` line under 200 characters), re-attach it with
   `orun task attach <KEY>`, and say why in the PR.

## 4. Do the task

1. Branch from fresh `main`: `git switch -c orun/<KEY>-<slug> origin/main`.
2. Build it to the design. Follow the baseline's patterns exactly (worker
   anatomy, router, envelope, authorization via membership + policy, audit
   events, migrations), which `docs/keeper/baseline-map.md` shows with file
   paths. Where the design and the code disagree, the code's conventions
   win; record the departure in the epic's `IMPLEMENTATION-STATUS.md`.
3. Write tests beside the change: jest under `tests/<component>`; pure
   `.ts` logic for the app, tested in `tests/web-console-next`. A bug fix
   comes with a test that fails before and passes after.
4. Commit in small logical commits. **Every** commit message ends with:

   ```
   Orun-Task: <KEY>
   Co-Authored-By: <your agent and model name>
   ```

5. Before the PR, run and keep the exact output counts for the PR body:
   - the jest suites of every component you touched (`cd tests/<component>
     && pnpm test`; some need `pnpm --filter @saas/<worker> wire:fixture`
     first),
   - `pnpm --filter <package> typecheck` and `lint` for each touched package,
   - `pnpm --filter @saas/web-console-next build` when the app changed,
   - `orun catalog refresh` once, then `orun task check <KEY> --base origin/main`
     (it must say every changed component is inside the contract).
6. If you changed a shared package (`packages/contracts`, `policy-engine`,
   `db`, `sdk`), bump the last-line `# orun: redeploy <KEY> <UTC stamp>`
   marker in the `component.yaml` of every Worker whose behaviour depends on
   it. CI only redeploys components whose own files changed.

## 5. Open, review, merge

1. Open the PR: `orun pr open --task <KEY> --epic <epic-slug> --title
   "<CODE>n: <name>" --body-file body.md`. The body says what changed, why,
   what you checked (commands and counts), and what is known not to work.
   End it with a line naming the agent that wrote it.
2. **Review.** For anything that touches sign-in, sessions, invitations,
   access control, sharing, guests, public pages, MCP auth, file access, or
   crosses workspaces, do an independent review before merging: a fresh
   agent or a separate review pass that reads the diff for tenant isolation,
   authorization, injection and data leaks, and proves each finding. Fix
   findings on the same branch, each with a test.
3. Wait for every check: `gh pr checks <n> --watch`. Merge only when every
   check passes and the PR is mergeable: `gh pr merge <n> --squash`. If a
   check fails, read its log, fix the cause on the branch, push, and wait
   again. Never merge around a red check, never force-push a shared branch;
   when `main` moved, merge `main` into the branch (take `main`'s
   `pnpm-lock.yaml`, then `pnpm install`).
4. Watch the deploy on `main` (`gh run list --branch main --limit 1`, `gh
   run watch <id>`). A lane that fails on something transient (it has
   happened once with a D1 `401 Authentication error`) gets one
   `gh run rerun <id> --failed`; a second failure is a real problem to fix.

## 6. Verify on stage, then record

1. Use the browser to check the change on stage:
   https://keeper-web-console-next-stage.cookpool.workers.dev. Sign in with
   a throwaway address such as `keeper-<task>+<n>@example.com`. Stage shows
   the six-digit code under the code field ("Dev code"). Never use a real
   person's address. API checks go to
   https://keeper-api-edge-stage.cookpool.workers.dev.
2. Confirm every `doneWhen` line you can observe; say plainly which you could
   not (for example native drag-and-drop from an automated browser).
3. Record in the same task or the next one:
   - the epic's `IMPLEMENTATION-STATUS.md`: the PR, what shipped, every
     departure from `design.md`;
   - `specs/epics/keeper-core/parity-check.md`: tick each parity row the
     task completed, with "stage <date>" (and later "prod <date>");
   - `docs/keeper/STATE.md` when a fact in it changed;
   - when a milestone's last task lands, mark it ✅ in the epic's
     `implementation-plan.md`; when the epic's last milestone lands, set
     `spec.state: completed` in its `epic.yaml` and the README status to
     Shipped, filling in "Shipped as".

Then go back to section 3 for the next task. Keep going without asking me
between tasks.

## 7. Stop and ask

Stop, and ask me in one short message, only when:

- a task needs something only the owner can give: a domain or DNS change, an
  email sending domain, OAuth client credentials, a Cloudflare token with
  more permissions (R2), a paid plan, a licence decision, or the product name
  (these are listed as OPEN risks in the epics' `risks-and-open-questions.md`);
- an action is destructive or hard to undo: deleting data, a repository, a
  workspace or a Cloudflare resource; making the repository public;
  rewriting git history; force-pushing;
- the same check fails twice after your fixes and you cannot see why;
- a review finds a security problem you cannot fix inside the task.

While waiting on an answer, continue with any other task whose dependencies
are met.

## 8. Never

- Never weaken a security control to make something pass: no
  `workers_dev: true` on an internal Worker (internal Workers trust the
  edge's `x-actor-*` headers), no disabled test, no skipped check.
- Never put a secret in code, a commit, a PR, a log or a document. Runtime
  secrets go through `orun secrets set <KEY> --org ws_P02N2KWX --env <env>`
  and are referred to by name.
- Never edit an applied migration, a rendered `wrangler.jsonc`,
  `pnpm-lock.yaml` by hand, `console-artifact.pin.json`,
  `.rebrand/values.json` or `ai/context/deployment.md`.
- Never run `pkill` or `killall` by pattern; stop only processes you
  started.
- Never mark a parity row or a milestone done without seeing it work on a
  deployed environment.

## 9. When you finish a session

Leave a short note at the end of `docs/keeper/STATE.md` under
"Session log": the date, the tasks you landed (keys and PR numbers), what is
in flight (branch, PR), and anything the next session must know.
