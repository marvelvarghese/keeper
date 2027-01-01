"use client";

import * as React from "react";
import Link from "next/link";
import { AudioLines, FileText, Star, StarOff, Trash2 } from "lucide-react";
import { SwipeRow } from "./swipe-row";

/** The tile at the start of a phone's row: the page's own icon, or the sign of a page or a meeting. */
export function LineTile({ icon, meeting = false }: { icon: string | null; meeting?: boolean }) {
  const Icon = meeting ? AudioLines : FileText;
  return (
    <span className="line-tile" data-meeting={meeting && !icon ? "" : undefined} aria-hidden>
      {icon ? icon : <Icon className="h-5 w-5" />}
    </span>
  );
}

/** What a phone's row says: a title, and a quieter line under it. */
export function LineWords({ title, sub, faint = false }: { title: string; sub?: React.ReactNode; faint?: boolean }) {
  return (
    <span className="line-words">
      <b className={faint ? "text-faint" : undefined}>{title}</b>
      {sub ? <small>{sub}</small> : null}
    </span>
  );
}

/**
 * A page in a phone's list, on Home and in All pages (keeper-phones KZ-20):
 * it opens the page, and slides aside for Favorite and Trash.
 */
export function PageLine({
  href,
  icon,
  title,
  untitled = false,
  sub,
  meeting = false,
  favorite,
  onFavorite,
  onTrash,
}: {
  href: string;
  icon: string | null;
  title: string;
  untitled?: boolean;
  sub: React.ReactNode;
  meeting?: boolean;
  favorite: boolean;
  onFavorite: () => void;
  onTrash: () => void;
}) {
  return (
    <SwipeRow
      className="line"
      actions={(close) => (
        <>
          <button
            type="button"
            className="line-favorite"
            aria-label={favorite ? `Remove ${title} from favorites` : `Add ${title} to favorites`}
            onClick={() => {
              close();
              onFavorite();
            }}
          >
            {favorite ? <StarOff className="h-[21px] w-[21px]" aria-hidden /> : <Star className="h-[21px] w-[21px]" aria-hidden />}
          </button>
          <button
            type="button"
            className="line-trash"
            aria-label={`Move ${title} to the trash`}
            onClick={() => {
              close();
              onTrash();
            }}
          >
            <Trash2 className="h-[21px] w-[21px]" aria-hidden />
          </button>
        </>
      )}
    >
      <Link href={href} draggable={false} className="line-in">
        <LineTile icon={icon} meeting={meeting} />
        <LineWords title={title} sub={sub} faint={untitled} />
      </Link>
    </SwipeRow>
  );
}
