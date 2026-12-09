import * as React from "react";
import { cn } from "@/lib/cn";

/** A resting shape the size of what is loading, so nothing jumps when it arrives. */
export function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative overflow-hidden rounded-sm bg-hover",
        "after:absolute after:inset-0 after:-translate-x-full after:animate-shimmer",
        "after:bg-gradient-to-r after:from-transparent after:via-hover after:to-transparent",
        className,
      )}
      {...props}
    />
  );
}
