"use client";

import * as React from "react";
import { cn } from "@/lib/cn";
import { snippetRuns, type SnippetRun } from "@/lib/search-snippet";

/** KS-3: a result's snippet, its matched words highlighted; plain text, never HTML. */
export function SnippetText({ snippet, lines = 1 }: { snippet: string; lines?: 1 | 2 }) {
  return (
    <span className={cn("text-xs text-muted-foreground", lines === 1 ? "block truncate" : "line-clamp-2")}>
      <MarkedText runs={snippetRuns(snippet)} />
    </span>
  );
}

/** Text with its matched words highlighted. */
export function MarkedText({ runs }: { runs: readonly SnippetRun[] }) {
  return runs.map((run, i) =>
    run.match ? (
      <mark key={i} className="rounded-[2px] bg-[var(--ink-mark)] px-px text-foreground">
        {run.text}
      </mark>
    ) : (
      <React.Fragment key={i}>{run.text}</React.Fragment>
    ),
  );
}
