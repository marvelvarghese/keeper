/**
 * Home's greeting: "Good morning, Ada", by the reader's own clock.
 * Dependency-free.
 */

export type Greeting = "Good morning" | "Good afternoon" | "Good evening";

/** 05:00–11:59 morning, 12:00–17:59 afternoon, evening otherwise. */
export function greetingForHour(hour: number): Greeting {
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 18) return "Good afternoon";
  return "Good evening";
}

export interface GreetedUser {
  displayName?: string | null;
  email?: string | null;
}

/**
 * What to call the reader: the first word of their display name, else the
 * local part of their email (without a `+tag`), else nothing.
 */
export function firstNameOf(user: GreetedUser | null | undefined): string {
  const display = user?.displayName?.trim();
  if (display) return display.split(/\s+/)[0]!;
  const local = (user?.email ?? "").split("@")[0]?.split("+")[0]?.trim();
  return local ?? "";
}

/** The whole line; the name is left off when there is none to use. */
export function greetingLine(hour: number, user: GreetedUser | null | undefined): string {
  const name = firstNameOf(user);
  const greeting = greetingForHour(hour);
  return name ? `${greeting}, ${name}` : greeting;
}

/** Today, written out: "Thursday, December 10". */
export function formatToday(date: Date, locale?: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" }).format(
    date,
  );
}
