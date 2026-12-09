"use client";

/**
 * What quick find searches. There are no pages yet, so there is nothing to
 * find and this answers with no results; the dialog is finished and asks only
 * this hook. Feeding it pages (recent ones for an empty query, matches for a
 * typed one) is the whole of wiring search up.
 */

export interface SearchResult {
  id: string;
  title: string;
  /** Where choosing the result goes. */
  href: string;
}

export interface SearchState {
  results: SearchResult[];
  /** True while a query is in flight. */
  searching: boolean;
}

const NOTHING: SearchState = { results: [], searching: false };

export function useSearchResults(_query: string, _workspaceId: string): SearchState {
  return NOTHING;
}
