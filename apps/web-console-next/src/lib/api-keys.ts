/**
 * KU-2: Settings → API keys, and keys as "Connections" in the Share dialog.
 *
 * The app makes two kinds of key: Read (`viewer`) and Read and write
 * (`builder`). An owner or admin key could change members, so it is left to
 * scripts that call the API. Dependency-free.
 */

import type { AccessRole } from "./sharing";

export const KEY_ACCESS = ["read", "write"] as const;
export type KeyAccess = (typeof KEY_ACCESS)[number];

export const KEY_ACCESS_LABELS: Record<KeyAccess, string> = { read: "Read", write: "Read and write" };
export const KEY_ROLES: Record<KeyAccess, "viewer" | "builder"> = { read: "viewer", write: "builder" };

/** What a key in the list may do now, from its role on the wire: `none` when its maker's role leaves it nothing. */
export function keyAccessLabel(role: string): string {
  if (role === "viewer") return KEY_ACCESS_LABELS.read;
  if (role === "builder") return KEY_ACCESS_LABELS.write;
  if (role === "admin" || role === "owner") return "Everything";
  if (role === "none") return "No access";
  return "Limited";
}

/** Days until a new key expires; null is never. */
export const KEY_EXPIRY_DAYS = [null, 30, 90, 365] as const;

export function expiryLabel(days: number | null): string {
  return days === null ? "Never" : days === 365 ? "In a year" : `In ${days} days`;
}

export function expiresAtOf(days: number | null, now: Date = new Date()): string | null {
  return days === null ? null : new Date(now.getTime() + days * 86_400_000).toISOString();
}

export interface ApiKeyLike {
  label: string;
  prefix: string;
  expiresAt: string | null;
  revokedAt: string | null;
  servicePrincipal: { subjectId: string; role: string };
}

export function isExpired(key: Pick<ApiKeyLike, "expiresAt">, now: Date = new Date()): boolean {
  return key.expiresAt !== null && Date.parse(key.expiresAt) <= now.getTime();
}

/** The line's last part: "No expiry", "Expires 5 Mar 2027" or "Expired". */
export function expiryText(key: Pick<ApiKeyLike, "expiresAt">, now: Date = new Date()): string {
  if (key.expiresAt === null) return "No expiry";
  if (isExpired(key, now)) return "Expired";
  const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(key.expiresAt));
  return `Expires ${date}`;
}

/** A key the Share dialog can offer. */
export interface ShareConnection {
  serviceId: string;
  name: string;
  /** "sk_1a2b… · Read": two keys can share a label. */
  detail: string;
  /** False once expired or without access: it still names its row, and is not offered. */
  works: boolean;
  /** The roles that mean something for it: a key never gets more than its own access. */
  roles: AccessRole[];
}

/**
 * The keys a page can be shared with. A key with any other role (a project's,
 * a billing key) has no access to pages, so a share would do nothing.
 */
export function connectionsOf(keys: ReadonlyArray<ApiKeyLike>, now: Date = new Date()): ShareConnection[] {
  return keys
    .filter((k) => k.revokedAt === null && keyAccessLabel(k.servicePrincipal.role) !== "Limited")
    .map((k) => {
      const access = keyAccessLabel(k.servicePrincipal.role);
      return {
        serviceId: k.servicePrincipal.subjectId,
        name: k.label,
        detail: `${k.prefix}… · ${access}`,
        works: !isExpired(k, now) && k.servicePrincipal.role !== "none",
        roles: access === KEY_ACCESS_LABELS.read ? ["view"] : ["edit", "comment", "view"],
      };
    });
}
