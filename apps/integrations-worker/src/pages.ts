// keeper-automation KU-7: telling pages-worker which pull requests in database
// rows to ask about again. Best effort: it looks at open ones daily.

import { GITHUB_CHANGES_MAX, GITHUB_PULL_REQUESTS_CHANGED_PATH, isGithubRepo, type GithubChange, type GithubPullRequestsChanged } from "@saas/contracts/github";

/** What the workspace's GitHub App can see changed: every pull request is asked about. */
export const EVERYTHING: GithubChange = { repo: null, numbers: null };

/** A little under what pages-worker reads (`PAGE_JSON_BODY_MAX_BYTES`). */
const BODY_MAX = 16_000;

/** One workspace's changes, in one call: a Worker may make only 32 to others an invocation. */
export async function tellPages(pages: Fetcher | undefined, orgId: string, changes: readonly GithubChange[]): Promise<void> {
  const known = changes.filter((c) => c.repo === null || isGithubRepo(c.repo));
  if (!pages || known.length === 0) return;
  const some: GithubPullRequestsChanged = { orgId, changes: known };
  const fits = known.length <= GITHUB_CHANGES_MAX && JSON.stringify(some).length < BODY_MAX;
  try {
    const res = await pages.fetch(`https://pages.internal${GITHUB_PULL_REQUESTS_CHANGED_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-caller": "integrations-worker" },
      body: JSON.stringify(fits ? some : { ...some, changes: [EVERYTHING] }),
      signal: AbortSignal.timeout(5_000),
    });
    await res.body?.cancel();
    if (!res.ok) console.warn(JSON.stringify({ msg: "pages-worker did not take a pull request's change", status: res.status }));
  } catch {
    console.warn(JSON.stringify({ msg: "pages-worker could not be told of a pull request's change" }));
  }
}
