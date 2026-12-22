// KU-7: a pull request in a URL property, in words.

import type { GithubChecks, GithubPrState, PublicGithubLink } from "@saas/contracts/github";

export const GITHUB_STATE_WORDS: Record<GithubPrState, string> = { open: "Open", draft: "Draft", merged: "Merged", closed: "Closed" };
export const GITHUB_CHECKS_WORDS: Record<GithubChecks, string> = { success: "checks passed", failure: "checks failed", pending: "checks running" };

/** Everything the chip shows, for someone who does not see it. */
export function githubWords(link: PublicGithubLink): string {
  return `${link.title || "Pull request"} #${link.number}, ${GITHUB_STATE_WORDS[link.state]}${shownChecks(link) ? `, ${GITHUB_CHECKS_WORDS[link.checks!]}` : ""}`;
}

/** Checks matter while something can still be done about them. */
export function shownChecks(link: PublicGithubLink): GithubChecks | null {
  return link.state === "open" || link.state === "draft" ? link.checks : null;
}
