"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, X } from "lucide-react";
import type { PublicMeeting } from "@saas/contracts/meetings";
import type { GetPageResponse } from "@saas/contracts/pages";
import { useFrame } from "@/components/app/frame-context";
import { PageRow, RowScope, useTree } from "@/components/pages/sidebar-pages";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/cn";
import { readMeetingsMovedSeen, readMeetingsOpen, writeMeetingsMovedSeen, writeMeetingsOpen } from "@/lib/local-state";
import { sidebarMeetings } from "@/lib/meetings/filing";
import { listNotice, waitingPages } from "@/lib/meetings/all-meetings";
import { seedPageRecords } from "@/lib/page-cache";
import { qk } from "@/lib/query-keys";
import { pageIdFromPath, workspaceMeetingsPath } from "@/lib/routes";
import { useCached } from "@/lib/use-cached";
import { useAllMeetings, useIsOnline, useWaiting } from "./use-all-meetings";
import { useFiling } from "./use-filing";

/**
 * Meetings in the sidebar (KG-33): `row`, the link to the screen with its
 * count, and under it the member's five latest meetings, the one being read,
 * and See all. The rows are the tree's own. A filed meeting dropped on the
 * row comes out of its page.
 */
export function SidebarMeetings({ row }: { row: React.ReactNode }) {
  const { orgId, drag, setDrag, dragged } = useTree();
  const filing = useFiling();
  const [open, setOpen] = React.useState(readMeetingsOpen);
  const listId = React.useId();
  const toggle = () => {
    setOpen(!open);
    writeMeetingsOpen(!open);
  };

  // Only a meeting can be dropped here.
  const over = drag.over?.id === "meetings";
  const takes = () => {
    const page = dragged();
    return page && filing.isMeeting(page) ? page : null;
  };
  const drop = {
    onDragOver: (e: React.DragEvent) => {
      if (!takes()) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!over) setDrag((d) => ({ ...d, over: { id: "meetings", zone: "inside" } }));
    },
    onDragLeave: () => setDrag((d) => (d.over?.id === "meetings" ? { ...d, over: null } : d)),
    onDrop: (e: React.DragEvent) => {
      const page = takes();
      if (!page) return;
      e.preventDefault();
      setDrag({ dragging: null, over: null });
      filing.drop(page, { id: page.id, parentId: null, teamspaceId: null }, "Meetings");
    },
  };

  return (
    <>
      <div {...drop} className={cn("relative rounded-[10px] [&>a]:pr-9 touch:[&>a]:pr-12", over && "bg-primary/15")}>
        {row}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={open ? "Hide your latest meetings" : "Show your latest meetings"}
          onClick={toggle}
          className="absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-[8px] text-muted-foreground hover:bg-selected hover:text-foreground touch:right-0 touch:h-11 touch:w-11"
        >
          <ChevronRight className={cn("h-4 w-4 transition-transform", open && "rotate-90")} aria-hidden />
        </button>
      </div>
      {open ? (
        <div id={listId} className="pl-3">
          <Latest orgId={orgId} />
        </div>
      ) : null}
    </>
  );
}

/** The meeting page being read, once it is known to be one. The page's own screen asks. */
function useReading(orgId: string) {
  const pageId = pageIdFromPath(usePathname() ?? "") ?? "";
  const meeting = useCached<PublicMeeting | null>(qk.meetingByPage(orgId, pageId));
  const page = useCached<GetPageResponse>(qk.page(orgId, pageId))?.page;
  const waiting = useWaiting(orgId);
  if (!pageId || !meeting || !page || page.trashedAt) return null;
  // On its way to the trash from this device: its record does not say so yet.
  return waitingPages(waiting).trashed.has(pageId) ? null : page;
}

const LINE = "flex min-h-[30px] items-center px-2.5 text-sm text-muted-foreground";

function Latest({ orgId }: { orgId: string }) {
  const { workspace, user } = useFrame();
  const { onNavigate } = useTree();
  const qc = useQueryClient();
  const online = useIsOnline();
  const { query, meetings } = useAllMeetings(orgId, "mine", user?.id ?? null);
  const reading = useReading(orgId);
  const rows = React.useMemo(() => sidebarMeetings(meetings, reading, orgId), [meetings, reading, orgId]);
  // Its record, so a row can be moved or opened offline like any in the tree.
  React.useEffect(() => void seedPageRecords(qc, orgId, rows), [qc, orgId, rows]);

  const notice = listNotice({ online, loaded: query.data !== undefined, failed: query.isError, rows: rows.length, more: query.hasNextPage });
  return (
    <RowScope.Provider value="meetings">
      {rows.length > 0 ? (
        <div role="tree" aria-label="Your latest meetings">
          <ul role="group" className="space-y-px">
            {rows.map((page) => (
              <li key={page.id} role="none">
                <PageRow page={page} depth={0} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {/* A failure or no network never reads as "none". */}
      {notice === "offline-empty" || notice === "offline-new" || (notice === "offline" && rows.length === 0) ? (
        <p className={LINE}>Your meetings show once you&apos;re online</p>
      ) : notice === "failed" || (notice === "stale" && rows.length === 0) ? (
        <p className={LINE}>
          Couldn&apos;t load meetings
          <button type="button" onClick={() => void query.refetch()} className="ml-1.5 font-semibold text-foreground underline underline-offset-2 touch:h-11">
            Try again
          </button>
        </p>
      ) : notice === "loading" ? (
        <div aria-busy className="space-y-px">
          <span className="sr-only">Loading your meetings</span>
          {[96, 72].map((w) => (
            <Skeleton key={w} className="mx-2.5 my-2 h-3" style={{ width: w }} />
          ))}
        </div>
      ) : notice === "empty" ? (
        <p className={LINE}>No meetings of yours yet</p>
      ) : null}
      <Link
        href={workspaceMeetingsPath(workspace.slug)}
        onClick={() => onNavigate?.()}
        aria-label="See all meetings"
        className="flex h-[30px] items-center rounded-[10px] px-2.5 text-sm font-semibold text-muted-foreground hover:bg-hover hover:text-foreground touch:h-11"
      >
        See all
      </Link>
    </RowScope.Provider>
  );
}

/**
 * KG-N: said once, under Pages, until it is closed, where meetings used to be
 * among the pages: anyone's, as the tree showed them all. A workspace with
 * none has nothing to be told. The list is asked for until then only.
 */
export function MeetingsMovedLine() {
  const { workspace, user } = useFrame();
  const [closed, setClosed] = React.useState(0);
  // The person may not be known on the first paint.
  const seen = React.useMemo(() => !user || readMeetingsMovedSeen(user.id, workspace.id), [user, workspace.id, closed]);
  if (seen || !user) return null;
  const close = () => {
    writeMeetingsMovedSeen(user.id, workspace.id);
    setClosed((n) => n + 1);
  };
  return <MovedLine key={workspace.id} orgId={workspace.id} userId={user.id} close={close} />;
}

function MovedLine({ orgId, userId, close }: { orgId: string; userId: string; close: () => void }) {
  const { query, meetings } = useAllMeetings(orgId, "everyone", userId);
  const none = query.isSuccess && !query.hasNextPage && meetings.length === 0;
  const done = React.useRef(close);
  done.current = close;
  React.useEffect(() => {
    if (none) done.current();
  }, [none]);
  if (!query.data || meetings.length === 0) return null;
  return (
    <p role="note" className="mt-2 flex items-start gap-1 rounded-[10px] bg-hover py-1 pl-2.5 pr-1 text-[13px] text-muted-foreground">
      <span className="py-1">Meetings are now under Meetings, above.</span>
      <button
        type="button"
        aria-label="Close"
        onClick={close}
        className="ml-auto flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] hover:bg-selected hover:text-foreground touch:h-11 touch:w-11"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </p>
  );
}
