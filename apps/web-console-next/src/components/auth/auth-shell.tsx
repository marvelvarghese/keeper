import * as React from "react";
import Link from "next/link";
import { KeeperMark } from "@/components/brand/mark";

/**
 * Log in and sign up, as the 2026-12-17 design canvas draws them (KP-15):
 * the form on white in the app's own ink, and on wide screens a lined page
 * holding a day's brief with its newest line in the highlighter, which is
 * the thing Memorize does.
 */
export function AuthShell({
  name,
  heading,
  phoneHeading,
  sub,
  switchPrompt,
  switchLabel,
  switchHref,
  children,
}: {
  name: string;
  heading: string;
  /** KZ-21: on a phone, in its place: the line the phone apps open with. */
  phoneHeading?: string;
  sub: string;
  switchPrompt: string;
  switchLabel: string;
  switchHref: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-[calc(100dvh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] flex-wrap bg-background text-foreground">
      <div className="auth-page flex min-w-0 flex-[1_1_420px] flex-col px-6 pb-12 pt-8 sm:px-8 sm:pt-10">
        <Link href="/" aria-label={`${name} home`} className="auth-mark flex items-center gap-2.5 self-start text-xl font-bold">
          <KeeperMark size={30} />
          <span className="capitalize">{name}</span>
        </Link>
        <main className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-12">
          <h1 className="text-[38px] font-bold leading-[1.05] tracking-[-0.025em] sm:text-[44px]">
            {phoneHeading ? (
              <>
                <span className="whitespace-pre-line md:hidden">{phoneHeading}</span>
                <span className="max-md:hidden">{heading}</span>
              </>
            ) : (
              heading
            )}
          </h1>
          <p className="mb-7 mt-2.5 text-[17px] leading-normal text-muted-foreground">{sub}</p>
          <div className="ink-auth-form">{children}</div>
        </main>
        <p className="text-sm text-muted-foreground">
          {switchPrompt}{" "}
          <Link href={switchHref} className="font-semibold text-foreground underline decoration-input underline-offset-[3px] hover:decoration-foreground">
            {switchLabel}
          </Link>
        </p>
      </div>
      <aside className="ink-paper m-2.5 hidden min-w-0 flex-[1.25_1_480px] flex-col justify-center gap-[22px] rounded-[26px] py-20 pl-28 pr-16 lg:flex" aria-hidden>
        <p className="text-base text-muted-foreground">Thursday, 17 December</p>
        <p className="max-w-[560px] text-[30px] font-medium leading-10 tracking-[-0.01em] [text-wrap:pretty]">
          You have three meetings today, and the one to prepare for is the design review at 15:30.{" "}
          <span className="ink-mark px-[3px] py-px">Linh moved the pricing sync to tomorrow, so 14:00 to 15:00 is free now.</span>{" "}
          Two to-dos are still open from Monday&apos;s planning.
        </p>
        <p className="mt-[18px] max-w-[460px] text-base leading-normal text-muted-foreground">
          {name.charAt(0).toUpperCase() + name.slice(1)} keeps your pages and your meetings in one place, and tells you what changed since you last looked.
        </p>
      </aside>
    </div>
  );
}
