// keeper-automation KU-7: kp_github_links, migration 540. A link is written
// with the URL it is for (`githubStatement`, from `valueStatements`), and
// filled in by pages-worker's scheduler.

import { githubPullRequest, type GithubChecks, type GithubPrState, type GithubChange, type GithubPullRequestFacts, type PublicGithubLink } from "@saas/contracts/github";
import { executeBatch, type SqlExecutor, type SqlStatement } from "../d1/executor.js";

type Row = Record<string, unknown>;

/** Whether a pull-request URL being written is looked up; `quiet`: without its first state setting off an automation. */
export type GithubMode = "on" | "quiet";

export interface GithubLink {
  orgId: string;
  databaseId: string;
  rowId: string;
  propertyId: string;
  repo: string;
  number: number;
  state: GithubPrState | null;
  quiet: boolean;
  attempts: number;
  nextCheckAt: string;
}

export interface GithubLinksRepository {
  due(orgId: string, now: string, limit: number): Promise<GithubLink[]>;
  nextDue(orgId: string): Promise<string | null>;
  /** GitHub could not be asked: again at `next`, or not until something changes. */
  retry(link: GithubLink, next: string | null): Promise<void>;
  /** GitHub takes no more questions until then: every link that is due waits. */
  postpone(orgId: string, now: string, until: string): Promise<void>;
  /** The links these changes are about are to be asked about at `at`; false when there are none. */
  changed(orgId: string, changes: readonly GithubChange[], at: string): Promise<boolean>;
  /** `row uuid` → `property uuid` → the pull request, for links GitHub has answered for. */
  forRows(orgId: string, rowIds: readonly string[]): Promise<Map<string, Map<string, PublicGithubLink>>>;
}

/** The link's own statement beside a URL's: made, replaced, or gone. */
export function githubStatement(orgId: string, databaseId: string, rowId: string, propertyId: string, value: unknown, mode: GithubMode | undefined): SqlStatement {
  const pr = githubPullRequest(value);
  // Someone whose URLs are not looked up can still save the row with the same one in it.
  if (!pr || !mode) {
    return {
      text: `DELETE FROM kp_github_links WHERE org_id = $1 AND row_id = $2 AND property_id = $3 AND NOT (repo = $4 AND number = $5)`,
      params: [orgId, rowId, propertyId, pr?.repo ?? "", pr?.number ?? 0],
    };
  }
  return {
      text: `INSERT INTO kp_github_links (org_id, database_id, row_id, property_id, repo, number, quiet, next_check_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (row_id, property_id) DO UPDATE SET
               repo = excluded.repo, number = excluded.number, quiet = excluded.quiet, next_check_at = excluded.next_check_at,
               title = NULL, state = NULL, checks = NULL, head_sha = NULL, repo_now = NULL, hidden = 0, attempts = 0, checked_at = NULL
             WHERE repo <> excluded.repo OR number <> excluded.number`,
      params: [orgId, databaseId, rowId, propertyId, pr.repo, pr.number, mode === "quiet" ? 1 : 0, new Date().toISOString()],
  };
}

const SAME = `org_id = $1 AND row_id = $2 AND property_id = $3 AND repo = $4 AND number = $5`;
const same = (l: GithubLink) => [l.orgId, l.rowId, l.propertyId, l.repo, l.number];

/**
 * What GitHub answered, unless the URL has changed since. A change GitHub
 * told of while it was being asked is still to be asked about.
 *
 * Null hides the link and keeps the last state, so that what it is when the
 * App can see it again is compared with that. One never seen turns quiet:
 * connecting GitHub must not set off an automation for every old row.
 */
export function githubAnswerStatement(link: GithubLink, facts: GithubPullRequestFacts | null, at: string): SqlStatement {
  return {
    text: `UPDATE kp_github_links SET title = $6, state = coalesce($7, state), checks = $8, head_sha = $9, checked_at = $10, attempts = 0,
                  hidden = $12, repo_now = $13, quiet = CASE WHEN $12 = 0 THEN 0 WHEN state IS NULL THEN 1 ELSE quiet END,
                  next_check_at = CASE WHEN next_check_at = $11 THEN NULL ELSE next_check_at END
            WHERE ${SAME}`,
    params: [...same(link), facts?.title ?? null, facts?.state ?? null, facts?.checks ?? null, facts?.headSha ?? null, at, link.nextCheckAt, facts ? 0 : 1, facts && facts.repo !== link.repo ? facts.repo : null],
  };
}

/** For a run's condition: the row still points at this pull request. Its parameters start at `$n`. */
export function githubLinkHolds(link: GithubLink, n: number): { where: string; params: unknown[] } {
  return {
    where: ` AND EXISTS (SELECT 1 FROM kp_github_links g WHERE g.row_id = r.id AND g.property_id = $${n} AND g.repo = $${n + 1} AND g.number = $${n + 2})`,
    params: [link.propertyId, link.repo, link.number],
  };
}

/**
 * The daily look: pull requests still open are asked about again, in case
 * GitHub's word of a change was lost, as are those it never answered for.
 * One it said nothing of is asked about again after `hiddenBefore`. Answers
 * the workspaces with something due, longest first, at most `workspaces`.
 */
export async function refreshGithubLinks(executor: SqlExecutor, now: string, before: string, hiddenBefore: string, limit: number, workspaces: number): Promise<string[]> {
  await executor.execute(
    `UPDATE kp_github_links SET next_check_at = $1, attempts = 0
      WHERE rowid IN (SELECT rowid FROM kp_github_links
                       WHERE next_check_at IS NULL AND (checked_at IS NULL OR (hidden = 1 AND checked_at < $4) OR (hidden = 0 AND state IN ('open', 'draft') AND checked_at < $2))
                       ORDER BY checked_at LIMIT $3)`,
    [now, before, limit, hiddenBefore],
  );
  const res = await executor.execute<Row>(`SELECT org_id FROM kp_github_links WHERE next_check_at IS NOT NULL AND next_check_at <= $1 GROUP BY org_id ORDER BY MIN(coalesce(checked_at, next_check_at)) LIMIT $2`, [now, workspaces]);
  return res.rows.map((r) => String(r.org_id));
}

const toLink = (r: Row): GithubLink => ({
  orgId: String(r.org_id),
  databaseId: String(r.database_id),
  rowId: String(r.row_id),
  propertyId: String(r.property_id),
  repo: String(r.repo),
  number: Number(r.number),
  state: (r.state ?? null) as GithubPrState | null,
  quiet: Number(r.quiet) === 1,
  attempts: Number(r.attempts),
  nextCheckAt: String(r.next_check_at),
});

export function createGithubLinksRepository(executor: SqlExecutor): GithubLinksRepository {
  return {
    async due(orgId, now, limit) {
      const res = await executor.execute<Row>(
        `SELECT * FROM kp_github_links WHERE org_id = $1 AND next_check_at IS NOT NULL AND next_check_at <= $2 ORDER BY next_check_at LIMIT $3`,
        [orgId, now, limit],
      );
      return res.rows.map(toLink);
    },
    async nextDue(orgId) {
      const res = await executor.execute<Row>(`SELECT MIN(next_check_at) AS at FROM kp_github_links WHERE org_id = $1 AND next_check_at IS NOT NULL`, [orgId]);
      const at = res.rows[0]?.at;
      return at == null ? null : String(at);
    },
    async retry(link, next) {
      await executor.execute(`UPDATE kp_github_links SET attempts = attempts + 1, next_check_at = $6 WHERE ${SAME} AND next_check_at = $7`, [...same(link), next, link.nextCheckAt]);
    },
    async postpone(orgId, now, until) {
      await executor.execute(`UPDATE kp_github_links SET next_check_at = $3 WHERE org_id = $1 AND next_check_at IS NOT NULL AND next_check_at <= $2`, [orgId, now, until]);
    },
    async changed(orgId, changes, at) {
      const results = await executeBatch(
        executor,
        changes.map((c) => ({
          text: `UPDATE kp_github_links SET next_check_at = $5, attempts = 0
                  WHERE org_id = $1 AND ($2 IS NULL OR repo = $2 OR repo_now = $2)
                    AND ($3 IS NULL OR number IN (SELECT value FROM json_each($3)) OR head_sha = $4) RETURNING row_id`,
          params: [orgId, c.repo, c.numbers && JSON.stringify(c.numbers), c.headSha ?? null, at],
        })),
      );
      return results.some((r) => r.rows.length > 0);
    },
    async forRows(orgId, rowIds) {
      const out = new Map<string, Map<string, PublicGithubLink>>();
      const res = await executor.execute<Row>(
        `SELECT row_id, property_id, number, title, state, checks FROM kp_github_links
          WHERE org_id = $1 AND row_id IN (SELECT value FROM json_each($2)) AND state IS NOT NULL AND hidden = 0`,
        [orgId, JSON.stringify(rowIds)],
      );
      for (const r of res.rows) {
        const links = out.get(String(r.row_id)) ?? new Map<string, PublicGithubLink>();
        links.set(String(r.property_id), { number: Number(r.number), title: String(r.title ?? ""), state: r.state as GithubPrState, checks: (r.checks ?? null) as GithubChecks | null });
        out.set(String(r.row_id), links);
      }
      return out;
    },
  };
}
