"use client";

// KP-16: the design canvas's Enhanced / My notes switch on the meeting page.
// See lib/meetings/notes-view.ts for what each side shows.

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import type { PublicMeeting } from "@saas/contracts/meetings";
import { readNotesView, writeNotesView } from "@/lib/local-state";
import { firstPresentBlock, lastEnhancedRun, notesViewCss, parseNotesView, type NotesView } from "@/lib/meetings/notes-view";
import { qk } from "@/lib/query-keys";
import { useSession } from "@/lib/session";
import { cn } from "@/lib/cn";

export interface NotesViewState {
  /** Whether the page has Enhanced notes to switch to. */
  show: boolean;
  view: NotesView;
  setView: (view: NotesView) => void;
  /** The scoped rule that hides the other side; empty when there is no switch. */
  css: string;
}

/**
 * The switch's state for a meeting page. `scope` is the element around the
 * editor; `scopeSelector` names it in the stylesheet.
 */
export function useNotesView(
  orgId: string,
  meeting: PublicMeeting | null,
  scope: React.RefObject<HTMLElement | null>,
  scopeSelector: string,
): NotesViewState {
  const { client } = useSession();
  const meetingId = meeting?.id ?? null;
  const runs = useQuery({
    queryKey: qk.enhanceRuns(orgId, meetingId ?? ""),
    queryFn: () => client.meetings.listEnhanceRuns(orgId, meetingId!),
    enabled: meetingId !== null,
    retry: false,
  });
  // A meeting's updatedAt moves when Enhance writes, here or from the outbox.
  const refetch = runs.refetch;
  const updatedAt = meeting?.updatedAt;
  React.useEffect(() => {
    if (meetingId && updatedAt) void refetch();
  }, [meetingId, updatedAt, refetch]);

  const run = lastEnhancedRun(runs.data?.runs);

  const [view, setViewState] = React.useState<NotesView>("enhanced");
  React.useEffect(() => {
    if (meetingId) setViewState(parseNotesView(readNotesView(meetingId)));
  }, [meetingId]);
  const setView = React.useCallback(
    (next: NotesView) => {
      setViewState(next);
      if (meetingId) writeNotesView(meetingId, next);
    },
    [meetingId],
  );

  // Which of the run's blocks are still on the page: the editor draws them
  // after this mounts, and the member may delete them, so watch the DOM.
  const blockIds = run?.blockIds;
  const [first, setFirst] = React.useState<string | null>(null);
  React.useEffect(() => {
    const el = scope.current;
    if (!el || !blockIds) {
      setFirst(null);
      return;
    }
    const check = () =>
      setFirst(firstPresentBlock(blockIds, (id) => el.querySelector(`.bn-block-outer[data-id="${CSS.escape(id)}"]`) !== null));
    check();
    const observer = new MutationObserver(check);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [scope, blockIds]);

  const show = run !== null && first !== null;
  const css = show ? notesViewCss(scopeSelector, view, run.blockIds, first) : "";
  return { show, view, setView, css };
}

const TABS: { view: NotesView; label: string }[] = [
  { view: "enhanced", label: "Enhanced" },
  { view: "mine", label: "My notes" },
];

/** The canvas's segmented switch: a tablist, arrow keys move between the two. */
export function NotesViewSwitch({ view, onChange, className }: { view: NotesView; onChange: (view: NotesView) => void; className?: string }) {
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const at = TABS.findIndex((t) => t.view === view);
    const next = e.key === "Home" ? 0 : e.key === "End" ? TABS.length - 1 : (at + (e.key === "ArrowRight" ? 1 : -1) + TABS.length) % TABS.length;
    onChange(TABS[next]!.view);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="tablist"
      aria-label="Which notes to show"
      onKeyDown={onKeyDown}
      className={cn("flex gap-0.5 rounded-xl bg-secondary p-1 max-md:w-full", className)}
    >
      {TABS.map((tab, i) => {
        const on = tab.view === view;
        return (
          <button
            key={tab.view}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(tab.view)}
            className={cn(
              "h-9 rounded-[9px] px-3.5 text-sm font-semibold transition-colors max-md:flex-1",
              on ? "bg-background text-foreground shadow-[0_1px_2px_rgba(28,27,46,0.18)]" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** The canvas's line under the Enhanced notes. */
export function NotesViewFootnote() {
  return (
    <p className="mt-1.5 text-[15px] text-muted-foreground">
      Each time opens the transcript at that moment. What you typed yourself stays under My notes.
    </p>
  );
}
