"use client";

// KS-3: the pages that link here, as a faint count under the title that
// opens to the list. Absent when nothing links here.

import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FileText } from "lucide-react";
import { useSession } from "@/lib/session";
import { pageTitle } from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import { qk } from "@/lib/query-keys";
import { cn } from "@/lib/cn";

export function Backlinks({ orgId, slug, pageId }: { orgId: string; slug: string; pageId: string }) {
  const { client } = useSession();
  const [open, setOpen] = React.useState(false);
  const q = useQuery({
    queryKey: [...qk.pages(orgId), "backlinks", pageId],
    queryFn: () => client.pages.backlinks(orgId, pageId),
    staleTime: 30_000,
  });
  const pages = q.data?.pages ?? [];
  if (pages.length === 0) return null;
  return (
    <div className="-mt-1 mb-4 text-sm">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1 text-faint hover:text-muted-foreground"
      >
        <ChevronRight className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-90")} aria-hidden />
        {pages.length === 1 ? "1 backlink" : `${pages.length} backlinks`}
      </button>
      {open ? (
        <ul className="mt-1 space-y-0.5 pl-4">
          {pages.map((p) => (
            <li key={p.id}>
              <Link
                href={pagePath(slug, p.id)}
                className="inline-flex max-w-full items-center gap-1.5 rounded-sm px-1 py-0.5 text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                {p.icon ? <span aria-hidden>{p.icon}</span> : <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                <span className="truncate">{pageTitle(p)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
