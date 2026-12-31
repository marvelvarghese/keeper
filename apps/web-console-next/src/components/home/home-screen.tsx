"use client";

import * as React from "react";
import { Plus } from "lucide-react";
import { useFrame } from "@/components/app/frame-context";
import { formatToday, greetingLine } from "@/lib/greeting";
import { HomeDay } from "./home-day";
import { HomeTodos } from "./home-todos";
import { HomeKnowledge } from "./home-knowledge";
import { HomePages, useHomePages } from "./home-pages";
import { HomeView } from "./home-view";

/** The time now, refreshed when the tab comes back and once a minute. */
function useNow(): Date {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/**
 * Home's first thing (KP-10): a field that opens the composer. It is a
 * button, not a text box: the note is typed in the composer, where it can be
 * seen whole beside the page it will go to. On a phone it is at the foot of
 * the screen instead (KZ-2).
 */
function WriteField() {
  const { openCapture } = useFrame();
  return (
    <button
      type="button"
      onClick={openCapture}
      className="mt-[22px] flex min-h-[68px] w-full items-center gap-3.5 rounded-[20px] border-[1.5px] border-input px-[22px] text-left text-muted-foreground max-md:hidden transition-colors hover:border-foreground hover:text-foreground"
    >
      <Plus className="h-[22px] w-[22px] shrink-0" strokeWidth={2.2} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-xl">Write anything</span>
      <span className="hidden shrink-0 text-sm sm:inline">Saved to the page it fits, or a new one</span>
    </button>
  );
}

/**
 * Home (KP-10), one column: the greeting by the reader's own clock, the
 * write field, today (the brief and the next meeting), what is to do, and the
 * pages opened last. The week, the day's other meetings and the meetings
 * waiting for notes are on Meetings; favorites are in the sidebar.
 */
export function HomeScreen() {
  const { user } = useFrame();
  const now = useNow();
  const pages = useHomePages();
  return (
    <HomeView greeting={user ? greetingLine(now.getHours(), user) : null} date={formatToday(now)}>
      <WriteField />
      <HomeDay now={now} />
      <HomeTodos now={now} />
      <HomeKnowledge />
      <HomePages state={pages} />
    </HomeView>
  );
}
