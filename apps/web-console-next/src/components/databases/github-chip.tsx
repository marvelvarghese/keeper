"use client";

import { Check, CircleDot, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, X, type LucideIcon } from "lucide-react";
import type { GithubChecks, GithubPrState, PublicGithubLink } from "@saas/contracts/github";
import { GITHUB_CHECKS_WORDS, GITHUB_STATE_WORDS, shownChecks } from "@/lib/github-links";
import { cn } from "@/lib/cn";

const STATE: Record<GithubPrState, { icon: LucideIcon; color: string }> = {
  open: { icon: GitPullRequest, color: "#5f9a6e" },
  draft: { icon: GitPullRequestDraft, color: "#8e8ca6" },
  merged: { icon: GitMerge, color: "#8a6db5" },
  closed: { icon: GitPullRequestClosed, color: "#c4555b" },
};
const CHECKS: Record<GithubChecks, { icon: LucideIcon; color: string }> = {
  success: { icon: Check, color: "#5f9a6e" },
  failure: { icon: X, color: "#c4555b" },
  pending: { icon: CircleDot, color: "#c9a93a" },
};

/** KU-7: a pull request in a URL property: its title, number, state and checks. */
export function GithubChip({ link, className }: { link: PublicGithubLink; className?: string }) {
  const state = STATE[link.state];
  const checks = shownChecks(link);
  const Checks = checks ? CHECKS[checks].icon : null;
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)} title={link.title}>
      <state.icon className="h-3.5 w-3.5 shrink-0" style={{ color: state.color }} aria-hidden />
      <span className="truncate">{link.title || "Pull request"}</span>
      <span className="shrink-0 text-faint">#{link.number}</span>
      <span className="shrink-0 text-xs text-muted-foreground">{GITHUB_STATE_WORDS[link.state]}</span>
      {Checks ? (
        <span className="shrink-0" title={GITHUB_CHECKS_WORDS[checks!]}>
          <Checks className="h-3.5 w-3.5" style={{ color: CHECKS[checks!].color }} aria-hidden />
          <span className="sr-only">{GITHUB_CHECKS_WORDS[checks!]}</span>
        </span>
      ) : null}
    </span>
  );
}
