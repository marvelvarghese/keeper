"use client";

import * as React from "react";
import { useFrame } from "@/components/app/frame-context";
import { formatToday, greetingLine } from "@/lib/greeting";
import { HomeCalendar } from "./home-calendar";
import { HomeDay } from "./home-day";
import { HomeTodos } from "./home-todos";
import { HomePages, NewPageButton, useHomePages } from "./home-pages";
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
 * Home: a greeting by the reader's own clock and today's date, "New page",
 * "Today's meetings" from the member's calendar (KG-15), "Recently visited"
 * and "Favorites"; in a workspace with no pages yet, the
 * greeting and "Create your first page".
 */
export function HomeScreen() {
  const { user } = useFrame();
  const now = useNow();
  const pages = useHomePages();
  return (
    <HomeView
      greeting={user ? greetingLine(now.getHours(), user) : null}
      date={formatToday(now)}
      actions={pages.empty ? undefined : <NewPageButton onClick={pages.create} />}
    >
      <HomeDay now={now} />
      <HomeCalendar now={now} />
      <HomeTodos now={now} />
      <HomePages state={pages} />
    </HomeView>
  );
}
