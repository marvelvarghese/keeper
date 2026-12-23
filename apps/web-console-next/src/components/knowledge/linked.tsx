"use client";

// KE-3: on a person's or company's page, the meetings they were in and the
// pages that mention them, newest first. Any other row has its backlinks.

import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, FileText, X } from "lucide-react";
import type { LinkedPagesResponse } from "@saas/contracts/knowledge";
import { Backlinks } from "@/components/pages/backlinks";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { linkedDay } from "@/lib/knowledge";
import { pageTitle } from "@/lib/page-tree";
import { qk } from "@/lib/query-keys";
import { pagePath } from "@/lib/routes";
import { useSession } from "@/lib/session";

/** Shown until "Show all". */
const FIRST = 5;

export function Linked({ orgId, slug, rowId, editable }: { orgId: string; slug: string; rowId: string; editable: boolean }) {
  const { client } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = [...qk.pages(orgId), "linked", rowId];
  const q = useQuery<LinkedPagesResponse>({ queryKey: key, queryFn: () => client.knowledge.linked(orgId, rowId), staleTime: 30_000 });
  const [all, setAll] = React.useState(false);
  if (!q.data) return null;
  if (!q.data.listed) return <Backlinks orgId={orgId} slug={slug} pageId={rowId} />;
  const { links } = q.data;
  if (links.length === 0) return null;

  const remove = async (pageId: string) => {
    qc.setQueryData<LinkedPagesResponse>(key, (was) => (was ? { ...was, links: was.links.filter((l) => l.page.id !== pageId) } : was));
    try {
      await client.knowledge.removeLink(orgId, rowId, pageId);
    } catch {
      toast("Couldn't remove the link");
      void q.refetch();
    }
  };
  const now = new Date();
  return (
    <section aria-labelledby={`linked-${rowId}`} className="mb-6 text-sm">
      <h2 id={`linked-${rowId}`} className="mb-1 text-xs font-medium text-muted-foreground">
        Linked
      </h2>
      <ul>
        {(all ? links : links.slice(0, FIRST)).map(({ page, kind, at }) => (
          <li key={page.id} className="group flex min-h-[33px] items-center gap-1 rounded-sm hover:bg-hover touch:min-h-11">
            <Link href={pagePath(slug, page.id)} className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-1">
              {page.icon ? (
                <span className="w-4 shrink-0 text-center leading-none" aria-hidden>
                  {page.icon}
                </span>
              ) : kind === "meeting" ? (
                <AudioLines className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              ) : (
                <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate">{pageTitle(page)}</span>
              <span className="sr-only">{kind === "meeting" ? "Meeting on" : "Mentioned, last changed"}</span>
              <time dateTime={at} className="shrink-0 text-muted-foreground">
                {linkedDay(at, now)}
              </time>
            </Link>
            {editable ? (
              <button
                type="button"
                aria-label={`Remove the link to ${pageTitle(page)}`}
                onClick={() => void remove(page.id)}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-faint opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 touch:h-11 touch:w-11 touch:opacity-100"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {!all && links.length > FIRST ? (
        <Button size="sm" variant="quiet" className="mt-1" onClick={() => setAll(true)}>
          Show all {links.length}
        </Button>
      ) : null}
    </section>
  );
}
