"use client";

import * as React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";
import { inDocumentOrder, OPEN_THREAD_EVENT, type OpenThreadDetail } from "@/lib/comments";
import { useComments } from "@/lib/use-comments";
import { useMembers } from "@/lib/use-members";
import { ThreadView } from "./thread-view";

/** The page's blocks in order, as the editor draws them. */
function blockOrder(page: HTMLElement | null): string[] {
  return [...(page ?? document).querySelectorAll<HTMLElement>('.keeper-editor [data-node-type="blockContainer"][data-id]')].map(
    (el) => el.dataset.id ?? "",
  );
}

/**
 * Every thread of the page (KC-7, design §5): open ones in document order,
 * those on a deleted block last; a Resolved toggle. In the second card (KL-1),
 * full screen on a phone. "Show" scrolls to the block and opens its popover.
 */
export function CommentsPanel({
  orgId,
  pageId,
  blocks,
  me,
  canComment,
  onClose,
}: {
  orgId: string;
  pageId: string;
  /** What the page's editor is drawn in. */
  blocks: React.RefObject<HTMLElement | null>;
  me: string | null;
  canComment: boolean;
  onClose: () => void;
}) {
  const [resolved, setResolved] = React.useState(false);
  const list = useComments(orgId, pageId, "all");
  const members = useMembers(orgId);
  const people = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members.data ?? []) map.set(m.subjectId, m.displayName?.trim() || m.email || "Someone");
    return map;
  }, [members.data]);
  const threads = React.useMemo(
    () => (list.data?.threads ?? []).filter((t) => (resolved ? t.resolvedAt !== null : t.resolvedAt === null)),
    [list.data, resolved],
  );
  const ordered = React.useMemo(() => inDocumentOrder(threads, blockOrder(blocks.current)), [threads, blocks]);
  const closeRef = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => closeRef.current?.focus(), []);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      aria-label="Comments"
      className={cn(
        "flex flex-col bg-sidebar text-sm md:bg-background",
        "max-md:fixed max-md:inset-0 max-md:z-50 max-md:pt-[env(safe-area-inset-top)]",
      )}
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 px-3">
        <h2 className="font-medium text-foreground">Comments</h2>
        <div className="flex items-center gap-1">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
            Resolved
          </label>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close comments"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-4">
        {list.isPending ? <p className="text-faint">Loading…</p> : null}
        {list.isError ? <p className="text-faint">Couldn&apos;t load the comments.</p> : null}
        {list.isSuccess && ordered.length === 0 ? (
          <p className="text-faint">{resolved ? "No resolved comments." : "No open comments. Choose Comment in a block's menu to start one."}</p>
        ) : null}
        {ordered.map(({ thread, onDeletedBlock }) => (
          <section key={thread.id} className="rounded-[6px] border border-border bg-background p-2.5">
            <div className="mb-1 flex items-center justify-between">
              {onDeletedBlock ? (
                <span className="text-xs text-faint">On a deleted block</span>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    window.dispatchEvent(new CustomEvent<OpenThreadDetail>(OPEN_THREAD_EVENT, { detail: { blockId: thread.blockId } }))
                  }
                  className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  Show in page
                </button>
              )}
            </div>
            <ThreadView orgId={orgId} pageId={pageId} thread={thread} people={people} me={me} canComment={canComment} />
          </section>
        ))}
        {list.data?.truncated ? <p className="text-xs text-faint">Showing the first {list.data.threads.length} threads.</p> : null}
      </div>
    </aside>
  );
}
