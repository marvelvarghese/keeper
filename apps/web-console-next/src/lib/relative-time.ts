/**
 * "2h ago": when something happened, short, for page cards and lists.
 * Dependency-free.
 *
 *   under a minute   Just now
 *   under an hour    5m ago
 *   under a day      2h ago
 *   under a week     3d ago
 *   this year        Mar 4
 *   older            Mar 4, 2025
 */
export function formatAgo(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const t = then.getTime();
  if (Number.isNaN(t)) return "";
  const seconds = Math.max(0, Math.floor((now.getTime() - t) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const month = MONTHS[then.getMonth()]!;
  return then.getFullYear() === now.getFullYear()
    ? `${month} ${then.getDate()}`
    : `${month} ${then.getDate()}, ${then.getFullYear()}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
