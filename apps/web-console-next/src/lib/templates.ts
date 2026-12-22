// KR-7: templates in the app. Plain functions, no React: the page's ⋯ menu
// item and the "New page" chevron menu read them (tests in
// tests/web-console-next/src/templates.test.ts).

import type { PublicTemplate } from "@saas/contracts/templates";

/** The ⋯ menu item that marks or unmarks the page; shown with a check when marked. */
export const USE_AS_TEMPLATE_LABEL = "Use as template";

/** The chevron menu's first row. */
export const EMPTY_PAGE_LABEL = "Empty page";

/** True when the page is one of the workspace's templates. */
export function isTemplate(templates: readonly PublicTemplate[] | undefined, pageId: string): boolean {
  return (templates ?? []).some((t) => t.id === pageId);
}

/** One row of the "New page" menu. */
export interface TemplateMenuRow {
  id: string;
  title: string;
  /** The page's emoji, or null for the page glyph. */
  icon: string | null;
}

/**
 * The templates as the "New page" chevron menu lists them, after "Empty
 * page": by title (case and accents ignored), untitled ones as "Untitled",
 * last; ties by id so the order never shuffles.
 */
export function templateMenuRows(templates: readonly PublicTemplate[] | undefined): TemplateMenuRow[] {
  const rows = (templates ?? []).map((t) => ({ id: t.id, title: t.title.trim(), icon: t.icon && t.icon.trim() ? t.icon : null }));
  const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  rows.sort((a, b) => {
    if (!a.title !== !b.title) return a.title ? -1 : 1;
    return collator.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
  return rows.map((r) => ({ ...r, title: r.title || "Untitled" }));
}

/** The templates list after marking (`marked`) or unmarking a page: what the cache shows until it refreshes. */
export function withTemplateMark(
  templates: readonly PublicTemplate[] | undefined,
  page: { id: string; title: string; icon: string | null; kind: string },
  marked: boolean,
  now: Date,
  by: string,
): PublicTemplate[] {
  const rest = (templates ?? []).filter((t) => t.id !== page.id);
  if (!marked) return rest;
  return [{ id: page.id, title: page.title, icon: page.icon, kind: page.kind, markedAt: now.toISOString(), markedBy: by }, ...rest];
}

/** The toast after a mark or an unmark. */
export function templateToast(marked: boolean): string {
  return marked ? "Marked as a template" : "No longer a template";
}

/** What a failed use says: 413 names the limit, anything else is generic. */
export function templateUseError(status: number | undefined): string {
  if (status === 413) return "That template is too large to copy (more than 200 pages)";
  if (status === 404) return "That template is no longer available";
  return "Couldn't create the page from that template";
}
