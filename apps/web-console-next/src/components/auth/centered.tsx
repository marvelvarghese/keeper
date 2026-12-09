import * as React from "react";
import { KeeperMark } from "@/components/brand/mark";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * The screens before the app (sign in, welcome, create a workspace): one
 * centred column 320px wide, the mark, a heading, and whatever the screen asks.
 */
export function CenteredScreen({
  heading,
  children,
}: {
  heading: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center px-6 pb-16 pt-[max(15dvh,56px)]">
      <div className="w-full max-w-[320px]">
        <KeeperMark size={32} />
        <h1 className="mt-6 text-[22px] font-semibold leading-7">{heading}</h1>
        <div className="mt-6">{children}</div>
      </div>
    </main>
  );
}

/** The same column while it is not yet known what to show in it. */
export function CenteredSkeleton() {
  return (
    <main className="flex min-h-dvh flex-col items-center px-6 pb-16 pt-[max(15dvh,56px)]" aria-busy>
      <div className="w-full max-w-[320px]">
        <KeeperMark size={32} />
        <Skeleton className="mt-6 h-7 w-44" />
        <Skeleton className="mt-6 h-9 w-full" />
        <Skeleton className="mt-2 h-8 w-full" />
      </div>
    </main>
  );
}

/** One line under a field when something went wrong. */
export function FieldError({ id, children }: { id: string; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-2 text-sm text-destructive-strong">
      {children}
    </p>
  );
}
