-- keeper-automation KU-7: the pull request a row's URL property points at
-- (design §5.2), as GitHub last described it. A row is here from the moment
-- the URL is written; until GitHub has answered, and for a repository the
-- workspace's GitHub App can't see, state is null and the URL is a plain link.
-- No CHECK on the state columns: D1 cannot alter one.

CREATE TABLE IF NOT EXISTS kp_github_links (
  org_id        TEXT NOT NULL,
  database_id   TEXT NOT NULL,
  row_id        TEXT NOT NULL,
  property_id   TEXT NOT NULL,
  repo          TEXT NOT NULL,
  number        INTEGER NOT NULL,
  repo_now      TEXT,
  hidden        INTEGER NOT NULL DEFAULT 0,
  title         TEXT,
  state         TEXT,
  checks        TEXT,
  head_sha      TEXT,
  quiet         INTEGER NOT NULL DEFAULT 0,
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_check_at TEXT,
  checked_at    TEXT,
  PRIMARY KEY (row_id, property_id)
);

-- column kp_github_links.repo: owner/name, in lower case.
-- column kp_github_links.repo_now: what GitHub calls the repository now, when that is another name.
-- column kp_github_links.hidden: 1 when GitHub last said nothing of it (not covered by the App, or gone). The state is then the last one known.
-- column kp_github_links.state: open, draft, merged or closed.
-- column kp_github_links.checks: success, failure or pending, null for none.
-- column kp_github_links.head_sha: a check on a fork's branch names only the commit.
-- column kp_github_links.quiet: 1 when finding out its first state must set off no automation (a copy, an import, an automation's own write).
-- column kp_github_links.next_check_at: when to ask GitHub again, null when there is no reason to.
-- column kp_github_links.checked_at: when GitHub last answered, null when it never has.

CREATE INDEX IF NOT EXISTS kp_github_links_repo_idx
  ON kp_github_links (org_id, repo, number);

CREATE INDEX IF NOT EXISTS kp_github_links_due_idx
  ON kp_github_links (org_id, next_check_at) WHERE next_check_at IS NOT NULL;
