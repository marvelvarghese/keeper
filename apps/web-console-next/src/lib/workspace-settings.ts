/** KT-5: Settings → Security, and what a setting that is off says where it bites. Dependency-free. */

/** The API's code for an act the workspace's settings turn off (`PAGE_ERROR_CODES.TURNED_OFF`). */
export const TURNED_OFF_CODE = "turned_off_by_workspace";

export function isTurnedOff(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === TURNED_OFF_CODE;
}

export const PUBLISH_OFF = "This workspace doesn't allow publishing to the web.";
export const EXPORT_OFF = "This workspace doesn't allow exporting pages.";
export const GUESTS_OFF = "This workspace doesn't allow sharing with people outside it.";
export const TEAMSPACES_OFF = "Only owners and admins create teamspaces in this workspace.";

/** "3 pages and 1 form are public."; null when nothing is. */
export function publishedLine(published: { pages: number; forms: number }): string | null {
  const parts = [
    published.pages > 0 ? `${published.pages} ${published.pages === 1 ? "page" : "pages"}` : null,
    published.forms > 0 ? `${published.forms} ${published.forms === 1 ? "form" : "forms"}` : null,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return `${parts.join(" and ")} ${published.pages + published.forms === 1 ? "is" : "are"} public.`;
}
