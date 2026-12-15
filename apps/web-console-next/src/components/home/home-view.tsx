import * as React from "react";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * Home, as a layout: the content column, the greeting row, and whatever comes
 * under it.
 *
 *   `actions`  — the right end of the greeting row ("New page").
 *   `children` — the sections under the greeting ("Recently visited",
 *                "Favorites").
 *
 * Both are the seam for pages; neither is passed yet, and the screen is
 * complete without them.
 */
export function HomeView({
  greeting,
  date,
  actions,
  children,
}: {
  /** "Good morning, Ada"; null while the person's name is loading. */
  greeting: string | null;
  /** Today, written out. */
  date: string;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-[900px] px-6 pb-24 pt-8 md:px-24 md:pt-20">
      {/* A phone stacks the button under the greeting (KG-18). */}
      <div className="flex flex-col items-start gap-4 sm:flex-row sm:justify-between">
        <div className="min-w-0">
          {greeting === null ? (
            <Skeleton className="my-1 h-7 w-64 max-w-full" />
          ) : (
            <h1 className="break-words text-[26px] font-semibold leading-8 sm:text-[30px] sm:leading-9">{greeting}</h1>
          )}
          <p className="mt-1 text-muted-foreground">{date}</p>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2 sm:pt-0.5">{actions}</div> : null}
      </div>
      {children}
    </div>
  );
}
