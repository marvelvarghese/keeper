"use client";

import * as React from "react";
import type { PublicLibraryPage } from "@saas/contracts/pages";
import { LineTile, LineWords, PageLine } from "@/components/phone/page-line";
import { byEdited } from "@/lib/phone/row";
import { pageTitle } from "@/lib/page-tree";
import { formatAgo } from "@/lib/relative-time";
import { pagePath } from "@/lib/routes";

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
    const meeting = meetingPageIds.has(page.id);
    const ago = formatAgo(page.updatedAt);
    const sub = page.root.id === page.id ? `Edited ${ago}` : `${page.root.title || "Untitled"}, ${ago}`;
    if (selecting)
      return (
        <label className="line line-in">
          <input type="checkbox" checked={selected.has(page.id)} onChange={() => onToggle(page.id)} aria-label={`Select ${title}`} className="todo-tick" />
          <LineTile icon={page.icon} meeting={meeting} />
          <LineWords title={title} sub={sub} faint={!page.title} />
        </label>
      );
    const favorite = favorites.has(page.id);
    return (
      <PageLine
        href={pagePath(slug, page.id)}
        icon={page.icon}
        title={title}
        untitled={!page.title}
        sub={sub}
        meeting={meeting}
        favorite={favorite}
        onFavorite={() => onFavorite(page, !favorite)}
        onTrash={() => onTrash(page)}
      />
    );
  };
  return (
    <div>
      {groups.map(({ label, rows }) => (
        <section key={label ?? "all"} aria-label={label ?? "Pages"}>
          {label ? <h2 className="phone-group">{label}</h2> : null}
          <ul className="lines">
            {rows.map((page) => (
              <li key={page.id}>{row(page)}</li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
