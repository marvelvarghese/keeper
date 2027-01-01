"use client";

// KP-19: the phone's meeting page, as the canvas's "Phone, recording" draws
// it: one full-width tablist under the title (the notes, and the transcript),
// the live line as a card above the control bar, and no foot of the frame's
// (KZ-2). Wide screens keep their own layout (KP-16, KP-18).

import * as React from "react";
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
  recording,
}: {
  enhanced: boolean;
  recording: boolean;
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
    <div role="tablist" aria-label="Notes or transcript" onKeyDown={onKeyDown} className="phone-seg md:hidden">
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
          >
            {tab.label}
            {tab.id === "transcript" && recording ? <span className="h-2 w-2 rounded-full bg-destructive-strong" aria-label="Recording" role="img" /> : null}
          </button>
        );
      })}
    </div>
  );
}

/** The newest live line, as a card above the bar, on a phone while it records. */
export function PhoneLiveCard({ store, recording, onOpen }: { store: LiveTranscriptStore; recording: boolean; /** To the whole transcript. */ onOpen: () => void }) {
  const snap = useLiveSnapshot(store);
  const last = snap.segments[snap.segments.length - 1];
  if (!recording || !last) return null;
  return (
    <button type="button" onClick={onOpen} className="live-card md:hidden">
      <b>
        <i aria-hidden />
        Live
      </b>
      <span aria-live="polite">{last.text}</span>
    </button>
  );
}

/** A meeting's page has its own bar at the foot of a phone (see globals.css). */
export function useHideFoot(hidden: boolean): void {
  React.useEffect(() => {
    if (!hidden) return;
    const root = document.documentElement;
    root.dataset.ownFoot = "";
    return () => {
      delete root.dataset.ownFoot;
    };
  }, [hidden]);
}
