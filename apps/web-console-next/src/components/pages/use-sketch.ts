"use client";

import { useQuery } from "@tanstack/react-query";
import { sketchOf, type SketchLine } from "@/lib/page-sketch";
import { useSession } from "@/lib/session";

/** Enough for a page of some fifty printed ones. */
const LINES = 2000;

/**
 * A page's words as lines (lib/page-sketch.ts), read from its document: not a
 * visit, and no editor. `version` is what says it changed (its `updatedAt`).
 */
export function useSketch(orgId: string, pageId: string | null, version: string | null, limit = LINES): { lines: SketchLine[] | null; failed: boolean } {
  const { client } = useSession();
  const q = useQuery({
    queryKey: ["page-sketch", orgId, pageId, version, limit],
    queryFn: async () => sketchOf((await client.pages.getDoc(orgId, pageId!)).state, limit),
    enabled: pageId !== null,
    staleTime: 60_000,
    gcTime: 120_000,
    retry: false,
  });
  return { lines: q.data ?? null, failed: q.isError };
}
