"use client";

import * as React from "react";
import { useSketch } from "@/components/pages/use-sketch";
import { lineOfMatch, markWords, searchWords } from "@/lib/search-preview";
import { parseBlockHash } from "@/lib/use-inbox";
import { useFrame } from "./frame-context";
import type { SearchResult } from "./search-source";
import { MarkedText } from "./snippet-text";

/**
 * The page a search result is in, beside the results (KL-4): its words as
 * plain lines, at the ones that were found. For the eye only: the list says
 * the same to a screen reader, and choosing a result opens the page itself.
 */
export function SearchPreview({ result, query }: { result: SearchResult | null; query: string }) {
  const { workspace } = useFrame();
  // A page is read once the choice rests on it, not for each row passed by.
  const [rested, setRested] = React.useState(result);
  React.useEffect(() => {
    const t = window.setTimeout(() => setRested(result), 120);
    return () => window.clearTimeout(t);
  }, [result]);
  const page = result && rested?.id === result.id ? result : null;
  const { lines, failed } = useSketch(workspace.id, page?.id ?? null, page?.version ?? null);
  const words = React.useMemo(() => searchWords(query), [query]);
  const hash = page?.href.match(/#.*$/)?.[0] ?? "";
  const match = React.useMemo(() => (lines ? lineOfMatch(lines, parseBlockHash(hash)?.blockId ?? null, words) : -1), [lines, hash, words]);

  const box = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el || !lines) return;
    const line = match < 0 ? null : el.querySelector<HTMLElement>(`[data-line="${match}"]`);
    el.scrollTop = line ? Math.max(0, line.offsetTop - el.clientHeight / 3) : 0;
  }, [lines, match, page?.id]);

  return (
    <div ref={box} className="search-preview scrollbar-thin" aria-hidden data-page={page?.id}>
      {result ? (
        <>
          <p className="search-preview-title">
            {result.icon ? <span className="mr-2">{result.icon}</span> : null}
            <MarkedText runs={markWords(result.title, words)} />
          </p>
          {lines?.map((line, i) => (
            <p key={i} data-line={i} data-kind={line.kind} data-level={line.level || undefined} data-match={i === match || undefined} style={line.depth ? { marginLeft: Math.min(line.depth, 6) * 18 } : undefined}>
              {line.kind === "bullet" || line.kind === "number" ? "• " : line.kind === "todo" ? (line.done ? "☑ " : "☐ ") : null}
              <MarkedText runs={markWords(line.text, words)} />
            </p>
          ))}
          {failed ? <p className="text-muted-foreground">This page can't be shown here. Open it to read it.</p> : lines?.length === 0 ? <p className="text-muted-foreground">Nothing written yet.</p> : null}
        </>
      ) : null}
    </div>
  );
}
