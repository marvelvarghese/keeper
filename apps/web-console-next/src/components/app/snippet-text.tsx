"use client";

import * as React from "react";
import { snippetRuns } from "@/lib/search-snippet";

/** KS-3: a result's snippet, its matched words highlighted; plain text, never HTML. */
export function SnippetText({ snippet }: { snippet: string }) {
  return (
    <span className="block truncate text-xs text-muted-foreground">
      {snippetRuns(snippet).map((run, i) =>
        run.match ? (
          <mark key={i} className="rounded-[2px] bg-[var(--ink-mark)] px-px text-foreground">
            {run.text}
          </mark>
        ) : (
          <React.Fragment key={i}>{run.text}</React.Fragment>
        ),
      )}
    </span>
  );
}
