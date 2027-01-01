"use client";

import { TRASH_RETENTION_DAYS } from "@saas/contracts/pages";
import { daysLeft, daysLeftLabel } from "@/lib/search-kinds";
import * as React from "react";
import Link from "next/link";
import { FileText, Search, Trash2, Undo2 } from "lucide-react";
import type { PublicPage } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip } from "@/components/ui/tooltip";
import { usePhone } from "@/components/phone/use-phone";
import { cn } from "@/lib/cn";
import { pageTitle } from "@/lib/page-tree";
import { pagePath } from "@/lib/routes";
import { canPurgePages } from "@/lib/roles";
import { usePageActions, useTrash } from "./use-pages";

const ROW =
  "menu-row flex h-[34px] w-full touch:h-11 touch:gap-3 touch:text-[15px] items-center gap-2.5 rounded-[10px] px-2.5 text-left text-sm font-semibold text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-selected data-[state=open]:bg-hover";

/**
 * The sidebar's Trash row and the popover it opens: a search field, the pages
 * a person moved to the trash, Restore, and (for owners and admins, who may)
 * Delete for good behind a confirmation.
 */
export function TrashPopover({ onNavigate, inBar = false }: { onNavigate?: (() => void) | undefined; /** KL-4: a button of the top bar. */ inBar?: boolean }) {
  const { workspace } = useFrame();
  const actions = usePageActions(workspace.id, workspace.slug);
  const [open, setOpen] = React.useState(false);
  // The confirmation lives outside the popover, which closes for it.
  const [confirm, setConfirm] = React.useState<PublicPage | null>(null);
  return (
    <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className={inBar ? cn(ROW, "w-auto") : ROW}>
        <Trash2 className="h-[18px] w-[18px] shrink-0" aria-hidden />
        <span className="truncate">Trash</span>
      </PopoverTrigger>
      <PopoverContent
        sheet
        side={inBar ? "bottom" : "right"}
        align="end"
        className="flex max-h-[min(480px,70dvh)] w-[min(400px,calc(100vw-16px))] flex-col"
        aria-label="Trash"
      >
        {open ? (
          <TrashList
            onOpenPage={() => {
              setOpen(false);
              onNavigate?.();
            }}
            onDelete={(page) => {
              setOpen(false);
              setConfirm(page);
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Delete “${pageTitle(confirm)}” for good?`}
        description="It and the pages inside it can't be restored."
        confirmLabel="Delete"
        onConfirm={async () => {
          if (confirm) await actions.purge(confirm);
        }}
      />
    </>
  );
}

function TrashList({ onOpenPage, onDelete }: { onOpenPage: () => void; onDelete: (page: PublicPage) => void }) {
  const { workspace } = useFrame();
  const { pages, loading, hasMore, loadMore } = useTrash(workspace.id, true);
  const actions = usePageActions(workspace.id, workspace.slug);
  const canManage = canPurgePages(workspace.role);
  const [query, setQuery] = React.useState("");
  // KZ-21: a sheet on a phone, whose keyboard waits to be asked for.
  const phone = usePhone();

  const q = query.trim().toLowerCase();
  const shown = (pages ?? []).filter((p) => !q || pageTitle(p).toLowerCase().includes(q));

  return (
    <>
      {phone ? <h2 className="sheet-title px-2 pb-1">Trash</h2> : null}
      <div className="pop-field flex items-center gap-2 border-b px-3">
        <Search className="h-4 w-4 shrink-0 text-faint" aria-hidden />
        <input
          autoFocus={!phone}
          aria-label="Search the trash"
          placeholder="Search pages in the trash"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-10 min-w-0 flex-1 bg-transparent text-base md:text-sm text-foreground outline-none"
        />
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto p-1">
        {loading ? (
          <div aria-busy className="space-y-px">
            {[120, 90, 140].map((w) => (
              <div key={w} className="flex h-8 items-center gap-2 px-2">
                <Skeleton className="h-[18px] w-[18px]" />
                <Skeleton className="h-3" style={{ width: w }} />
              </div>
            ))}
          </div>
        ) : shown.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-faint">{q ? "No matches" : "No pages in the trash"}</p>
        ) : (
          <ul className="space-y-px">
            {shown.map((page) => (
              <li key={page.id} className="trash-row group/trash flex h-8 touch:h-11 items-center gap-1 rounded-sm pr-1 hover:bg-hover">
                <Link
                  href={pagePath(workspace.slug, page.id)}
                  onClick={onOpenPage}
                  className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-sm px-2 text-sm"
                >
                  {page.icon ? (
                    <span className="w-[18px] shrink-0 text-center text-[15px] leading-none" aria-hidden>
                      {page.icon}
                    </span>
                  ) : (
                    <FileText className="h-[18px] w-[18px] shrink-0 text-faint" aria-hidden />
                  )}
                  <span className={page.title.trim() ? "truncate" : "truncate text-faint"}>{pageTitle(page)}</span>
                  {page.trashedAt ? (
                    <span
                      className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-faint"
                      title={`Deleted for good ${TRASH_RETENTION_DAYS} days after it was put in the trash`}
                    >
                      {daysLeftLabel(daysLeft(page.trashedAt, new Date(), TRASH_RETENTION_DAYS))}
                    </span>
                  ) : null}
                </Link>
                <Tooltip label="Restore">
                  <button
                    type="button"
                    aria-label={`Restore ${pageTitle(page)}`}
                    onClick={() => void actions.restore(page)}
                    className="inline-flex h-6 w-6 touch:h-9 touch:w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-foreground"
                  >
                    <Undo2 className="h-4 w-4" aria-hidden />
                  </button>
                </Tooltip>
                {canManage ? (
                  <Tooltip label="Delete for good">
                    <button
                      type="button"
                      aria-label={`Delete ${pageTitle(page)} for good`}
                      onClick={() => onDelete(page)}
                      className="inline-flex h-6 w-6 touch:h-9 touch:w-9 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-selected hover:text-destructive-strong"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </button>
                  </Tooltip>
                ) : null}
              </li>
            ))}
            {hasMore ? (
              <li>
                <button type="button" onClick={loadMore} className="flex h-8 w-full items-center rounded-sm px-2 text-sm text-muted-foreground hover:bg-hover touch:h-11">
                  Load more
                </button>
              </li>
            ) : null}
          </ul>
        )}
      </div>
    </>
  );
}
