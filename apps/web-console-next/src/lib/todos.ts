/**
 * KG-27: a member's to-dos as Home shows them. Days are the member's own
 * calendar days, YYYY-MM-DD. Dependency-free.
 */

/** The member's day for `date`, in their own time zone. */
export function localDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The day after `day`. */
export function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return localDay(new Date(y, m - 1, d + 1));
}

/** Minutes east of UTC where the member is, as the server asks for. */
export function tzOffsetMinutes(date: Date): number {
  return -date.getTimezoneOffset();
}

export interface TodoLike {
  id: string;
  dueDay: string | null;
  doneAt: string | null;
  createdAt: string;
}

/** Open ones first (the oldest due first), then the ones finished today. */
export function orderTodos<T extends TodoLike>(todos: readonly T[]): T[] {
  return [...todos].sort((a, b) => {
    if (!a.doneAt !== !b.doneAt) return a.doneAt ? 1 : -1;
    // Without a day, last.
    if (a.dueDay !== b.dueDay) return !b.dueDay || (a.dueDay && a.dueDay < b.dueDay) ? -1 : 1;
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  });
}

/** Overdue: due before today and still open. */
export function isLate(todo: TodoLike, today: string): boolean {
  return !todo.doneAt && todo.dueDay !== null && todo.dueDay < today;
}

/** KE-5: today's (due by today, or done), and the open ones for later or without a day. Both in order. */
export function splitTodos<T extends TodoLike>(todos: readonly T[], today: string): { today: T[]; later: T[] } {
  const ordered = orderTodos(todos);
  const isToday = (t: T) => t.doneAt !== null || (t.dueDay !== null && t.dueDay <= today);
  return { today: ordered.filter(isToday), later: ordered.filter((t) => !isToday(t)) };
}

/**
 * The list with one that was just saved: in the place it was shown in, with what
 * the member changed on it meanwhile, or at the end when the list was read again.
 */
export function withAdded<T extends { id: string; dueDay: string | null; doneAt: string | null }>(todos: readonly T[], shownAs: string, saved: T): T[] {
  const others = todos.filter((t) => t.id !== saved.id);
  return others.some((t) => t.id === shownAs) ? others.map((t) => (t.id === shownAs ? { ...saved, dueDay: t.dueDay, doneAt: t.doneAt } : t)) : [...others, saved];
}

/** "3 left", or "All done" once nothing is open. */
export function leftLabel(todos: readonly TodoLike[]): string {
  const open = todos.filter((t) => !t.doneAt).length;
  return open === 0 ? "All done" : `${open} left`;
}

/** `#t=mm:ss` for a moment in a meeting, as Enhance's notes link it (KG-26). */
export function momentHash(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return "";
  const total = Math.floor(ms / 1000);
  return `#t=${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
