"use client";

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import type { PublicPage, PublicRecent } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { parseCover } from "@/lib/covers";
import { pageTitle } from "@/lib/page-tree";
import { sketchOf, type SketchLine } from "@/lib/page-sketch";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** What a sheet has room for. */
const LINES = 9;

/** The first lines of a page. Read from its document, which is not a visit. */
function useSketch(orgId: string, page: PublicPage): SketchLine[] {
  const { client } = useSession();
  return (
    useQuery({
      queryKey: ["page-sketch", orgId, page.id, page.updatedAt],
      queryFn: async () => sketchOf((await client.pages.getDoc(orgId, page.id)).state, LINES),
      enabled: page.kind !== "database",
      staleTime: 60_000,
      retry: false,
    }).data ?? []
  );
}

/** The pages opened last, as small sheets one can tell apart (KL-3). From 768px up; a phone has the list. */
export function HomeSheets({ recents, now }: { recents: readonly PublicRecent[]; now: Date }) {
  return (
    <ul className="home-sheets max-md:hidden">
      {recents.map(({ page, visitedAt }) => (
        <li key={page.id}>
          <Sheet page={page} when={formatAgo(visitedAt, now)} />
        </li>
      ))}
    </ul>
  );
}

function Sheet({ page, when }: { page: PublicPage; when: string }) {
  const { workspace } = useFrame();
  const lines = useSketch(workspace.id, page);
  const cover = parseCover(page.cover);
  return (
    <Link href={pagePath(workspace.slug, page.id)} className="home-sheet">
      <span className="home-sheet-paper" aria-hidden>
        {cover.kind === "preset" ? (
          <>
            <span className="home-sheet-cover dark:hidden" style={{ background: cover.spec.light }} />
            <span className="home-sheet-cover hidden dark:block" style={{ background: cover.spec.dark }} />
          </>
        ) : null}
        {page.icon ? <span className="home-sheet-icon">{page.icon}</span> : null}
        <span className="home-sheet-title">{pageTitle(page)}</span>
        {lines.map((line, i) => (
          <span key={i} data-kind={line.kind} className="home-sheet-line">
            {line.kind === "bullet" ? "• " : line.kind === "todo" ? (line.done ? "☑ " : "☐ ") : ""}
            {line.text}
          </span>
        ))}
      </span>
      <span className="mt-2 block truncate text-[15px] font-semibold">{pageTitle(page)}</span>
      <span className="block truncate text-[13px] text-muted-foreground">{when}</span>
    </Link>
  );
}
