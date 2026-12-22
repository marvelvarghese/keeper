"use client";

// Comments in the page (keeper-collab KC-7, design §5): the block menu's
// "Comment", a faint count in the right margin of a block with open threads,
// and a popover with the block's threads, a reply field and Resolve (a bottom
// sheet under 768px). The thread view is shared with the comments panel.

import * as React from "react";
import { MessageSquare, X } from "lucide-react";
import { useBlockNoteEditor, useComponentsContext, useExtensionState } from "@blocknote/react";
import { SideMenuExtension } from "@blocknote/core/extensions";
import type { PublicCommentThread } from "@saas/contracts/pages";
import { cn } from "@/lib/cn";
import { NewCommentField, ThreadView } from "@/components/pages/thread-view";

/** The block menu's "Comment": opens the block's threads with a new comment field. */
export function CommentMenuItem({ onComment }: { onComment: (blockId: string) => void }) {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (state) => state?.block });
  if (!block) return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => onComment(block.id)}>
      Comment
    </Components.Generic.Menu.Item>
  );
}

/** Where a block sits inside the editor's root, by its `data-id`. */
function blockTop(root: HTMLElement, blockId: string): number | null {
  const el = root.querySelector<HTMLElement>(`[data-node-type="blockContainer"][data-id="${CSS.escape(blockId)}"]`);
  if (!el) return null;
  return el.getBoundingClientRect().top - root.getBoundingClientRect().top;
}

/**
 * The counts in the right margin. Positions follow the blocks: they are
 * measured again on every editor change and on resize.
 */
export function CommentMargin({
  root,
  counts,
  version,
  openBlockId,
  onOpen,
}: {
  root: HTMLElement | null;
  counts: Map<string, number>;
  /** Bumps on every editor change, so positions are measured again. */
  version: number;
  openBlockId: string | null;
  onOpen: (blockId: string) => void;
}) {
  const [tops, setTops] = React.useState<Array<{ blockId: string; top: number; count: number }>>([]);
  const measure = React.useCallback(() => {
    if (!root) return;
    const next: Array<{ blockId: string; top: number; count: number }> = [];
    for (const [blockId, count] of counts) {
      const top = blockTop(root, blockId);
      if (top !== null) next.push({ blockId, top, count });
    }
    setTops(next);
  }, [root, counts]);
  React.useLayoutEffect(measure, [measure, version]);
  React.useEffect(() => {
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(root);
    return () => observer.disconnect();
  }, [root, measure]);

  return (
    <>
      {tops.map(({ blockId, top, count }) => (
        <button
          key={blockId}
          type="button"
          aria-label={`${count} ${count === 1 ? "comment" : "comments"} on this block`}
          aria-expanded={openBlockId === blockId}
          onClick={() => onOpen(blockId)}
          className="absolute -right-9 inline-flex h-6 items-center gap-1 rounded-[4px] px-1 text-xs text-faint hover:bg-hover hover:text-foreground max-md:-right-1 touch:h-8"
          style={{ top: top + 2 }}
        >
          <MessageSquare className="h-3.5 w-3.5" aria-hidden />
          {count}
        </button>
      ))}
    </>
  );
}

/**
 * A block's threads beside it: anchored under the block on a wide screen, a
 * bottom sheet under 768px. Escape closes it.
 */
export function ThreadPopover({
  root,
  orgId,
  pageId,
  blockId,
  threads,
  startNew,
  people,
  me,
  canComment,
  onClose,
}: {
  root: HTMLElement | null;
  orgId: string;
  pageId: string;
  blockId: string;
  threads: PublicCommentThread[];
  startNew: boolean;
  people: ReadonlyMap<string, string>;
  me: string | null;
  canComment: boolean;
  onClose: () => void;
}) {
  const [top, setTop] = React.useState<number | null>(null);
  React.useLayoutEffect(() => {
    if (root) setTop(blockTop(root, blockId));
  }, [root, blockId, threads.length]);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const open = threads.filter((t) => !t.resolvedAt);
  return (
    <div
      role="dialog"
      aria-label="Comments on this block"
      className={cn(
        "z-40 rounded-[8px] border border-border bg-popover p-3 shadow-float",
        "max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[70dvh] max-md:overflow-y-auto max-md:rounded-b-none max-md:pb-[calc(12px+env(safe-area-inset-bottom))]",
        "md:absolute md:right-0 md:w-[340px] md:max-h-[420px] md:overflow-y-auto",
      )}
      style={top !== null ? { top: top + 28 } : undefined}
    >
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-sm font-medium text-foreground">Comments</h3>
        <button
          type="button"
          aria-label="Close comments"
          onClick={onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-hover hover:text-foreground touch:h-10 touch:w-10"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="space-y-4">
        {open.map((thread) => (
          <ThreadView key={thread.id} orgId={orgId} pageId={pageId} thread={thread} people={people} me={me} canComment={canComment} />
        ))}
        {canComment && (startNew || open.length === 0) ? (
          <NewCommentField orgId={orgId} pageId={pageId} blockId={blockId} onDone={() => undefined} />
        ) : null}
      </div>
    </div>
  );
}
