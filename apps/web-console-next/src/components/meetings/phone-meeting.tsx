"use client";

// KP-19: the phone's meeting page, as the canvas's "Phone, recording" draws
// it: one full-width tablist under the title (the notes, and the transcript),
// the live line as a card above the control bar, and no tab bar while it
// records. Wide screens keep their own layout (KP-16, KP-18).

import * as React from "react";
import { cn } from "@/lib/cn";
import type { LiveTranscriptStore } from "@/lib/meetings/live-transcript";
import type { NotesView } from "@/lib/meetings/notes-view";
import { useLiveSnapshot } from "./use-live-transcript";

type PhoneTab = NotesView | "transcript";

/** Notes and transcript as one tablist; Enhanced joins it once there are Enhanced notes. */
export function PhoneMeetingTabs({
  enhanced,
  view,
  onView,
  transcriptOpen,
  onTranscript,
}: {
  enhanced: boolean;
  view: NotesView;
  onView: (view: NotesView) => void;
  transcriptOpen: boolean;
  onTranscript: (open: boolean) => void;
}) {
  const tabs: { id: PhoneTab; label: string }[] = [
    ...(enhanced ? [{ id: "enhanced" as const, label: "Enhanced" }] : []),
    { id: "mine", label: "My notes" },
    { id: "transcript", label: "Transcript" },
  ];
  const current: PhoneTab = transcriptOpen ? "transcript" : enhanced ? view : "mine";
  const refs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const pick = (id: PhoneTab) => {
    if (id === "transcript") onTranscript(true);
    else {
      onTranscript(false);
      onView(id);
    }
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const at = tabs.findIndex((t) => t.id === current);
    const next = (at + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
    pick(tabs[next]!.id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" aria-label="Notes or transcript" onKeyDown={onKeyDown} className="mb-4 flex w-full gap-0.5 rounded-xl bg-secondary p-1 md:hidden">
      {tabs.map((tab, i) => {
        const on = tab.id === current;
        return (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => pick(tab.id)}
            className={cn(
              "h-10 flex-1 rounded-[10px] text-[15px] font-semibold transition-colors",
              on ? "bg-background text-foreground shadow-[0_1px_2px_rgba(28,27,46,0.18)]" : "text-muted-foreground",
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** The newest live line, as a card above the bar, on a phone while it records. */
export function PhoneLiveCard({ store, recording }: { store: LiveTranscriptStore; recording: boolean }) {
  const snap = useLiveSnapshot(store);
  const last = snap.segments[snap.segments.length - 1];
  if (!recording || !last) return null;
  return (
    <div className="mx-auto mb-2 w-full rounded-[16px] bg-sidebar px-4 py-3 md:hidden" aria-live="polite">
      <span className="flex items-center gap-1.5 text-[13px] font-bold text-destructive-strong">
        <span className="h-2 w-2 rounded-full bg-destructive-strong" aria-hidden />
        Live
      </span>
      <p className="mt-0.5 line-clamp-2 text-[15px]">{last.text}</p>
    </div>
  );
}

/** While a meeting records, the phone's tab bar steps aside (see globals.css). */
export function useHideTabBar(recording: boolean): void {
  React.useEffect(() => {
    if (!recording) return;
    const root = document.documentElement;
    root.dataset.recording = "";
    return () => {
      delete root.dataset.recording;
    };
  }, [recording]);
}
