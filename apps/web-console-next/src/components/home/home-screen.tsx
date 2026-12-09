"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { formatToday, greetingLine } from "@/lib/greeting";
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
 * Home: a greeting by the reader's own clock, and today's date. Pages will
 * add "Recently visited", "Favorites" and "New page" through HomeView's
 * `children` and `actions`.
 */
export function HomeScreen() {
  const { user } = useFrame();
  const now = useNow();
  return (
    <HomeView
      greeting={user ? greetingLine(now.getHours(), user) : null}
      date={formatToday(now)}
    />
  );
}
