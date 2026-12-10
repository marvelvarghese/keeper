/**
 * Stable react-query cache keys.
 *
 * Dependency-free (no React, no react-query) so the key composition is
 * unit-testable in isolation. One factory per resource; the id args already
 * encode the workspace scope, so keys never collide across resources, and the
 * same resource+scope always produces an equal key (shared cache entry).
 */
export const qk = {
  /** The signed-in person's workspaces (organizations on the wire). */
  workspaces: () => ["workspaces"] as const,
  profile: () => ["profile"] as const,
  members: (orgId: string) => ["members", orgId] as const,
  invitations: (orgId: string) => ["invitations", orgId] as const,
  /** What an invitation link is for. Keyed by a short prefix, never the whole token. */
  invitationPreview: (token: string) => ["invitationPreview", token.slice(0, 12)] as const,
};
