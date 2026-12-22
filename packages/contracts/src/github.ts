// keeper-automation KU-7 (design §5.2): a pull request a database row's URL
// property points at, and what pages-worker and integrations-worker say to
// each other about it.

export const GITHUB_PR_STATES = ["open", "draft", "merged", "closed"] as const;
export type GithubPrState = (typeof GITHUB_PR_STATES)[number];
export type GithubChecks = "success" | "failure" | "pending";

export interface PublicGithubLink {
  number: number;
  title: string;
  state: GithubPrState;
  /** All checks of its last commit together; null when it has none, or the GitHub App may not read them. */
  checks: GithubChecks | null;
}

/** What an automation's trigger names in place of a property: the state of the row's pull request. */
export const GITHUB_STATE_PROPERTY = "github.state";

export interface GithubPullRequestRef {
  /** `owner/name`, in lower case: GitHub's names have no case. */
  repo: string;
  number: number;
}

const PR_URL_RE = /^https:\/\/(?:www\.)?github\.com\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,8})(?:[/?#].*)?$/i;
const REPO_RE = /^[a-z0-9][a-z0-9-]{0,38}\/(?!\.{1,2}$)[a-z0-9._-]{1,100}$/;

export function isGithubRepo(raw: unknown): raw is string {
  return typeof raw === "string" && REPO_RE.test(raw);
}

/** The pull request a URL is of, or null. */
export function githubPullRequest(url: unknown): GithubPullRequestRef | null {
  const m = typeof url === "string" ? PR_URL_RE.exec(url.trim()) : null;
  if (!m) return null;
  const repo = `${m[1]!}/${m[2]!}`.toLowerCase();
  return isGithubRepo(repo) ? { repo, number: Number(m[3]) } : null;
}

// ── Between the workers ───────────────────────────────────────

/** pages-worker asks integrations-worker what a pull request is like now. */
export const GITHUB_PULL_REQUEST_PATH = "/v1/internal/integrations/github/pull-request";
export interface GithubPullRequestRequest extends GithubPullRequestRef {
  /** A workspace's UUID. */
  orgId: string;
}
export interface GithubPullRequestFacts extends GithubPullRequestRef {
  /** `repo` is what GitHub calls it now, which is not what the URL says once it is renamed. */
  title: string;
  state: GithubPrState;
  checks: GithubChecks | null;
  headSha: string;
}
export interface GithubPullRequestAnswer {
  /** Null: not there, or in a repository the workspace's GitHub App can't see. */
  pullRequest: GithubPullRequestFacts | null;
}

/** integrations-worker tells pages-worker what may have changed; pages-worker asks what it is now. */
export const GITHUB_PULL_REQUESTS_CHANGED_PATH = "/v1/internal/pages/github/pull-requests";
export const GITHUB_CHANGES_MAX = 100;
export interface GithubChange {
  /** Null: every repository, since what the workspace's GitHub App can see changed. */
  repo: string | null;
  /** Null: every pull request of it. */
  numbers: number[] | null;
  /** Of a check whose pull requests GitHub does not name (a fork's). */
  headSha?: string;
}
export interface GithubPullRequestsChanged {
  orgId: string;
  changes: GithubChange[];
}
