/** A list's row that a finger slides aside (keeper-phones KZ-4). Pure, for the tests. */

/** The two buttons under a row, in px. */
export const ROW_ACTIONS = 148;

/** Where the row is with the finger `dx` px from where it took it: never to the right, and past the buttons only with resistance. */
export function rowAt(from: number, dx: number): number {
  const x = Math.min(0, from + dx);
  return x < -ROW_ACTIONS ? -ROW_ACTIONS + (x + ROW_ACTIONS) * 0.25 : x;
}

/** Does letting go here leave the buttons showing? `speed` in px a millisecond, to the left below zero. */
export function rowStaysOpen(x: number, speed: number): boolean {
  if (Math.abs(speed) > 0.3) return speed < 0;
  return x < -ROW_ACTIONS / 2;
}

export type EditedGroup = "Today" | "Yesterday" | "The last 7 days" | "Earlier";

/** Rows, newest edit first, under the day they were edited, in the reader's own time. */
export function byEdited<T extends { updatedAt: string }>(rows: readonly T[], now: Date): Array<{ label: EditedGroup; rows: T[] }> {
  const day = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
  const [today, yesterday, week] = [day(0), day(1), day(6)];
  const groups: Array<{ label: EditedGroup; rows: T[] }> = [];
  for (const row of rows) {
    const t = Date.parse(row.updatedAt);
    const label: EditedGroup = t >= today ? "Today" : t >= yesterday ? "Yesterday" : t >= week ? "The last 7 days" : "Earlier";
    const last = groups[groups.length - 1];
    if (last?.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  return groups;
}
