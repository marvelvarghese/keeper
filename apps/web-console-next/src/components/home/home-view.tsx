import * as React from "react";
import { Skeleton } from "@/components/ui/skeleton";

/** Home's section headings: one size, in the text colour. */
export const HOME_HEADING = "home-heading text-[19px] font-bold tracking-[-0.01em] md:text-xl";

/**
 * Home, as a layout (KP-10): the greeting, and whatever comes
 * under it, in the order a day is read — write, today, to do, recent. In
 * the design canvas's ink palette (styles/globals.css).
 */
export function HomeView({
  greeting,
  date,
  children,
}: {
  /** "Good morning, Ada"; null while the person's name is loading. */
  greeting: string | null;
  /** Today, written out. */
  date: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="ink home-view phone-page mx-auto w-full max-w-[748px] px-[22px] pb-24 pt-8 md:max-w-[900px] md:px-12 md:pt-12">
      <p className="home-date text-[15px] text-muted-foreground">{date}</p>
      {greeting === null ? (
        <Skeleton className="my-1 h-9 w-72 max-w-full" />
      ) : (
        <h1 className="phone-title break-words text-[28px] font-bold leading-[1.15] tracking-[-0.02em] sm:text-[34px] sm:leading-[1.1] md:text-[40px] md:leading-[1.08] md:tracking-[-0.028em]">{greeting}</h1>
      )}
      {children}
    </div>
  );
}
