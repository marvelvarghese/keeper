/**
 * Pure helpers for My account. Dependency-free so display-name validation and
 * normalization are unit-tested; wire I/O goes through `@saas/sdk`
 * (`auth.getProfile` / `updateProfile`).
 */

import type { UpdateProfileRequest } from "@saas/contracts/auth";

/** The identity worker's bound on a display name. */
export const DISPLAY_NAME_MAX = 80;

/** Empty is allowed (it clears the name); the worker is the authoritative validator. */
export function isDisplayNameValid(raw: string): boolean {
  return (raw ?? "").trim().length <= DISPLAY_NAME_MAX;
}

/** Normalize a form display name to the request shape (empty → null clear). */
export function toDisplayNameValue(raw: string): string | null {
  const value = (raw ?? "").trim();
  return value.length === 0 ? null : value;
}

/**
 * Build the PATCH body for a profile update, or `null` when nothing changed
 * (so the caller can skip the request). `current` is the stored displayName.
 */
export function buildProfilePatch(
  current: string | null,
  nextRaw: string,
): UpdateProfileRequest | null {
  const next = toDisplayNameValue(nextRaw);
  if (next === (current ?? null)) return null;
  return { displayName: next };
}

/** One or two letters for a person's circle, from their name or email. */
export function initials(displayName: string | null, email: string | null | undefined): string {
  const safeEmail = (email ?? "").trim();
  const source = (displayName && displayName.trim()) || safeEmail.split("@")[0] || safeEmail;
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
}
