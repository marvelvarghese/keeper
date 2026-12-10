/**
 * Small rules about a workspace as the app shows it. Dependency-free.
 */

/** Membership's own bound on an organization name (create-organization.ts). */
export const WORKSPACE_NAME_MAX = 100;

/** The letter in the workspace's square: its first letter or digit, upper-cased. */
export function workspaceInitial(name: string | null | undefined): string {
  const match = (name ?? "").trim().match(/[\p{L}\p{N}]/u);
  return match ? match[0]!.toUpperCase() : "?";
}

/** The name to send when creating a workspace, or null when it cannot be one. */
export function workspaceNameValue(raw: string): string | null {
  const name = raw.trim();
  return name.length >= 1 && name.length <= WORKSPACE_NAME_MAX ? name : null;
}

/**
 * What a rename should send: the new name when the field holds a valid one
 * that differs from the saved name, `"unchanged"` when there is nothing to
 * save, `"invalid"` when the field cannot be a name.
 */
export function workspaceRename(saved: string, raw: string): { name: string } | "unchanged" | "invalid" {
  const name = workspaceNameValue(raw);
  if (!name) return "invalid";
  return name === saved ? "unchanged" : { name };
}

/** The workspace's address without the scheme: "keeper.example.com/w/acme". */
export function workspaceAddress(host: string, slug: string): string {
  return `${host}/w/${slug}`;
}

/** Membership's slug rule: 2–63 of a-z, 0-9 and hyphens, alphanumeric at both ends. */
const SLUG_MAX = 63;

/**
 * A slug for a workspace name with a short suffix, for the second attempt at
 * creating one. Two workspaces may share a name but not a slug, and the slug
 * the API derives from the name alone is taken as soon as somebody else has
 * used that name; the suffix makes this one distinct.
 */
export function suffixedWorkspaceSlug(name: string, suffix: string): string {
  const tail = suffix.toLowerCase().replace(/[^a-z0-9]+/g, "") || "x";
  const stem = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, SLUG_MAX - tail.length - 1)
    .replace(/-+$/g, "");
  return `${stem || "workspace"}-${tail}`;
}
