import * as React from "react";
import { Skeleton } from "@/components/ui/skeleton";

/** Home's section headings: one size, in the text colour. */
export const HOME_HEADING = "text-base font-semibold";

/**
 * Home, as a layout (KP-10): one column, the greeting, and whatever comes
 * under it, in the order a day is read — write, today, to do, recent.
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
    <div className="mx-auto w-full max-w-[720px] px-6 pb-24 pt-8 md:pt-16">
      <p className="text-sm text-muted-foreground">{date}</p>
      {greeting === null ? (
        <Skeleton className="my-1 h-7 w-64 max-w-full" />
      ) : (
        <h1 className="break-words text-[26px] font-semibold leading-8 sm:text-[30px] sm:leading-9">{greeting}</h1>
      )}
      {children}
    </div>
  );
}
