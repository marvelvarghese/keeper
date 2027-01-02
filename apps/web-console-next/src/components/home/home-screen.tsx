"use client";

import * as React from "react";
import { WriteBox } from "@/components/capture/write-box";
import { useFrame } from "@/components/app/frame-context";
import { formatToday, greetingLine } from "@/lib/greeting";
import { HomeDay } from "./home-day";
import { HomeMeetings } from "./home-meetings";
import { HomeTodos } from "./home-todos";
import { HomeFavorites } from "./home-favorites";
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
 * Home (KP-10): the greeting by the reader's own clock, the box to write or
 * ask in (KL-3; a phone has it at its foot), the favorites (KL-7), today (the
 * brief and the next meeting), what is to do beside the day's meetings, and the
 * pages opened last. The week, the day's other meetings and the meetings
 * waiting for notes are on Meetings.
 */
export function HomeScreen() {
  const { user } = useFrame();
  const now = useNow();
  const pages = useHomePages();
  return (
    <HomeView greeting={user ? greetingLine(now.getHours(), user) : null} date={formatToday(now)}>
      <WriteBox className="mt-5 max-md:hidden" />
      <HomeFavorites />
      <HomeDay now={now} />
      <div className="home-columns">
        <HomeTodos now={now} />
        <HomeMeetings now={now} />
      </div>
      <HomeKnowledge />
      <HomePages state={pages} />
    </HomeView>
  );
}
