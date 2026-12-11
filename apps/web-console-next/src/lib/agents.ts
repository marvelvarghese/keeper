/**
 * Helpers for Settings -> Agents (KM-4). Dependency-free so unit-testable.
 */

export function mcpEndpointUrl(apiBaseUrl: string): string {
  return `${apiBaseUrl.replace(/\/+$/, "")}/mcp`;
}

export function agentAccessLabel(access: "read" | "write"): string {
  return access === "write" ? "Can edit" : "Read";
}

/** Viewers and billing admins can create read-only tokens only. */
export function canCreateWriteAgent(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "builder";
}

/** Owners and admins see and may revoke every member's connections. */
export function canManageAllAgents(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/** Short relative timestamp for `lastUsedAt`: "Never", "Just now", "5m ago", "2h ago", "3d ago". */
export function formatLastUsed(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "Never";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "Never";
  const diffSec = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}
