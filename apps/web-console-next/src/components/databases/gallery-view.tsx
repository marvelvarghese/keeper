"use client";

// KA-5: the gallery. Cards on a grid (small 180px, medium 260px, large
// 320px wide); on top the row's cover, or the first image of its body, or
// nothing; below the title and the visible properties, one line each.

import * as React from "react";
import Link from "next/link";
import { useTheme } from "next-themes";
import type { PublicRow } from "@saas/contracts/databases";
import { FILE_URL_PREFIX } from "@saas/contracts/pages";
import { cn } from "@/lib/cn";
import { pagePath } from "@/lib/routes";
import { parseCover } from "@/lib/covers";
import { createFileUrlCache } from "@/lib/files";
import { useSession } from "@/lib/session";
import { formatValue, visibleProperties } from "@/lib/database-values";
import { formatComputed } from "@/lib/database-computed";
import type { CalendarViewProps } from "./calendar-view";
import { useQueryRows } from "./use-database";

export const CARD_WIDTHS = { small: 180, medium: 260, large: 320 } as const;
const PREVIEW_HEIGHT = { small: 100, medium: 140, large: 180 } as const;

export function GalleryView({
  orgId,
  slug,
  database,
  view,
  onOpenRow,
  people,
}: CalendarViewProps & { people: ReadonlyMap<string, string> }) {
  const { client } = useSession();
  const size = view.config.cardSize ?? "medium";
  const preview = view.config.cardPreview ?? "cover";
  const filterKey = JSON.stringify([
    view.config.filter ?? null,
    view.config.sorts ?? null,
  ]);
  const q = useQueryRows(orgId, database.id, [view.id, "gallery", filterKey], {
    ...(view.config.filter ? { filter: view.config.filter } : {}),
    ...(view.config.sorts ? { sorts: view.config.sorts } : {}),
    previews: preview !== "none",
  });
  const rows = q.data?.pages.flatMap((p) => p.rows) ?? [];
  const files = React.useMemo(
    () =>
      createFileUrlCache(async (oId, fileId) => {
        const res = await client.pages.getFile(oId, fileId);
        return { downloadUrl: res.downloadUrl, expiresAt: res.expiresAt };
      }),
    [client],
  );
  const shown = visibleProperties(
    database.properties,
    view.config.visible,
  ).filter((p) => p.id !== "title");

  if (q.isLoading)
    return (
      <p className="border-t border-border py-6 text-sm text-faint">Loading…</p>
    );
  if (rows.length === 0)
    return (
      <p className="border-t border-border py-6 text-sm text-faint">No rows</p>
    );
  return (
    <ul
      className="grid gap-3 border-t border-border pt-3"
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(${CARD_WIDTHS[size]}px, 100%), 1fr))`,
      }}
    >
      {rows.map((row) => (
        <li key={row.id}>
          <Card
            row={row}
            size={size}
            preview={preview}
            fit={view.config.fitImage === true}
            orgId={orgId}
            files={files}
            slug={slug}
            onOpenRow={onOpenRow}
          >
            {shown.map((p) => {
              const text =
                p.type === "rollup" || p.type === "formula"
                  ? formatComputed(p, row.values[p.id])
                  : formatValue(p, row.values[p.id], people);
              return text ? (
                <p
                  key={p.id}
                  className="truncate text-xs text-muted-foreground"
                >
                  {text}
                </p>
              ) : null;
            })}
          </Card>
        </li>
      ))}
    </ul>
  );
}

function Card({
  row,
  size,
  preview,
  fit,
  orgId,
  files,
  slug,
  onOpenRow,
  children,
}: {
  row: PublicRow;
  size: keyof typeof CARD_WIDTHS;
  preview: "cover" | "content" | "none";
  fit: boolean;
  orgId: string;
  files: ReturnType<typeof createFileUrlCache>;
  slug: string;
  onOpenRow?: ((rowId: string) => void) | undefined;
  children: React.ReactNode;
}) {
  const { resolvedTheme } = useTheme();
  const cover = parseCover(row.cover);
  // The cover first; else the first image of the body.
  const coverRef =
    cover.kind === "file" ? `${FILE_URL_PREFIX}${cover.fileId}` : null;
  const imageRef =
    preview === "none"
      ? null
      : preview === "content"
        ? (row.preview?.url ?? coverRef)
        : (coverRef ?? row.preview?.url ?? null);
  const [src, setSrc] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!imageRef) return;
    void Promise.resolve(files.resolve(orgId, imageRef))
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [files, orgId, imageRef]);
  const gradient =
    preview !== "none" && cover.kind === "preset"
      ? resolvedTheme === "dark"
        ? cover.spec.dark
        : cover.spec.light
      : null;
  const body = (
    <>
      {preview !== "none" ? (
        <div
          style={{
            height: PREVIEW_HEIGHT[size],
            background: gradient ?? undefined,
          }}
          className="w-full overflow-hidden border-b border-border bg-hover"
        >
          {src ? (
            <img
              src={src}
              alt=""
              loading="lazy"
              className={cn(
                "h-full w-full",
                fit ? "object-contain" : "object-cover",
              )}
            />
          ) : null}
        </div>
      ) : null}
      <div className="grid gap-0.5 px-2.5 py-2">
        <p
          className={cn(
            "truncate text-sm font-medium",
            !row.title && "text-faint",
          )}
        >
          {row.icon ? `${row.icon} ` : ""}
          {row.title || "Untitled"}
        </p>
        {children}
      </div>
    </>
  );
  const box =
    "block w-full overflow-hidden rounded-md border border-border bg-background text-left transition-colors hover:bg-hover";
  return onOpenRow ? (
    <button type="button" className={box} onClick={() => onOpenRow(row.id)}>
      {body}
    </button>
  ) : (
    <Link href={pagePath(slug, row.id)} className={box}>
      {body}
    </Link>
  );
}
