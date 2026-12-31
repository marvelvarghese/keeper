"use client";

import * as React from "react";
import Link from "next/link";
import { AudioLines, FileText, Star, Trash2 } from "lucide-react";
import type { PublicLibraryPage } from "@saas/contracts/pages";
import { SwipeRow } from "@/components/phone/swipe-row";
import { cn } from "@/lib/cn";
import { byEdited } from "@/lib/phone/row";
import { pageTitle } from "@/lib/page-tree";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";

const ACTION = "flex flex-1 flex-col items-center justify-center gap-0.5 text-[12px] font-semibold";

/** All pages on a phone (keeper-phones KZ-4): a list by the day of the last edit, its rows slid aside for Favorite and Trash. */
export function PhoneList({
  pages,
  slug,
  grouped,
  meetingPageIds,
  favorites,
  selecting,
  selected,
  onToggle,
  onFavorite,
  onTrash,
}: {
  pages: readonly PublicLibraryPage[];
  slug: string;
  /** By day: only when the list is sorted by the last edit. */
  grouped: boolean;
  meetingPageIds: ReadonlySet<string>;
  favorites: ReadonlySet<string>;
  selecting: boolean;
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onFavorite: (page: PublicLibraryPage, on: boolean) => void;
  onTrash: (page: PublicLibraryPage) => void;
}) {
  const groups = grouped ? byEdited(pages, new Date()) : [{ label: null, rows: pages }];
  const row = (page: PublicLibraryPage) => {
    const title = pageTitle(page);
    const Icon = meetingPageIds.has(page.id) ? AudioLines : FileText;
    const text = (
      <>
        {page.icon ? (
          <span className="w-6 shrink-0 text-center text-[19px] leading-none" aria-hidden>
            {page.icon}
          </span>
        ) : (
          <Icon className="h-[21px] w-6 shrink-0 text-muted-foreground" aria-hidden />
        )}
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-[16px] font-semibold leading-[22px]", !page.title && "text-faint")}>{title}</span>
          <span className="block truncate text-[13.5px] leading-[18px] text-muted-foreground">
            {page.root.id === page.id ? "" : `${page.root.title || "Untitled"} · `}
            {formatAgo(page.updatedAt)}
          </span>
        </span>
      </>
    );
    const line = "flex min-h-[60px] w-full items-center gap-3 px-6 text-left";
    if (selecting)
      return (
        <label className={line}>
          <input type="checkbox" checked={selected.has(page.id)} onChange={() => onToggle(page.id)} aria-label={`Select ${title}`} className="h-5 w-5 shrink-0 accent-primary" />
          {text}
        </label>
      );
    const favorite = favorites.has(page.id);
    return (
      <SwipeRow
        actions={(close) => (
          <>
            <button
              type="button"
              className={cn(ACTION, "bg-selected text-foreground")}
              aria-label={favorite ? `Remove ${title} from favorites` : `Add ${title} to favorites`}
              onClick={() => {
                close();
                onFavorite(page, !favorite);
              }}
            >
              <Star className={cn("h-5 w-5", favorite && "fill-current")} aria-hidden />
              {favorite ? "Remove" : "Favorite"}
            </button>
            <button
              type="button"
              className={cn(ACTION, "bg-destructive text-white")}
              aria-label={`Move ${title} to the trash`}
              onClick={() => {
                close();
                onTrash(page);
              }}
            >
              <Trash2 className="h-5 w-5" aria-hidden />
              Trash
            </button>
          </>
        )}
      >
        <Link href={pagePath(slug, page.id)} draggable={false} className={cn(line, "active:bg-hover")}>
          {text}
        </Link>
      </SwipeRow>
    );
  };
  return (
    <div className="-mx-6 mt-2">
      {groups.map(({ label, rows }) => (
        <section key={label ?? "all"} aria-label={label ?? "Pages"}>
          {label ? <h2 className="px-6 pb-1 pt-5 text-[13.5px] font-semibold text-muted-foreground">{label}</h2> : null}
          <ul>
            {rows.map((page) => (
              <li key={page.id}>{row(page)}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
