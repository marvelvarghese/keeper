import * as React from "react";
import "@fontsource-variable/familjen-grotesk";
import "@/styles/ink.css";
import { Skeleton } from "@/components/ui/skeleton";

/** Home's section headings: one size, in the text colour. */
export const HOME_HEADING = "text-xl font-bold tracking-[-0.01em]";

/**
 * Home, as a layout (KP-10): one column, the greeting, and whatever comes
 * under it, in the order a day is read — write, today, to do, recent. In
 * the design canvas's ink palette (styles/ink.css).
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
    <div className="ink mx-auto w-full max-w-[748px] px-6 pb-24 pt-8 md:pt-16">
      <p className="text-[15px] text-muted-foreground">{date}</p>
      {greeting === null ? (
        <Skeleton className="my-1 h-9 w-72 max-w-full" />
      ) : (
        <h1 className="break-words text-[28px] font-bold leading-[1.15] tracking-[-0.02em] sm:text-[34px] sm:leading-[1.1]">{greeting}</h1>
      )}
      {children}
    </div>
  );
}
