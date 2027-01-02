"use client";

import * as React from "react";
import Link from "next/link";
import { FileText, Table2 } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { useFavorites } from "@/components/pages/use-pages";
import { cn } from "@/lib/cn";
import { pageTitle } from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";

/** As many as are still found at a glance; the side menu has them all. */
const SHOWN = 12;

/**
 * Home's favorites (KL-7): the pages one comes back to, first under the
 * greeting and the box. A row that is pushed sideways on a phone; nothing at
 * all while there are none.
 */
export function HomeFavorites() {
  const { workspace } = useFrame();
  const favorites = useFavorites(workspace.id).data ?? [];
  if (favorites.length === 0) return null;
  return (
    <section className="home-favorites mt-6" aria-labelledby="favorites-heading">
      <h2 id="favorites-heading" className="sr-only">
        Favorites
      </h2>
      <ul>
        {favorites.slice(0, SHOWN).map(({ page }) => {
          const Glyph = page.kind === "database" ? Table2 : FileText;
          return (
            <li key={page.id}>
              <Link href={pagePath(workspace.slug, page.id)} className="home-favorite">
                {page.icon ? (
                  <span className="shrink-0 leading-none" aria-hidden>
                    {page.icon}
                  </span>
                ) : (
                  <Glyph className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className={cn("truncate", !page.title.trim() && "text-faint")}>{pageTitle(page)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
