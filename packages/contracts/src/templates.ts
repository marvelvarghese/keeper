// keeper-release KR-7: templates (design §5). Any page can be marked a
// template; using one copies it and its sub-pages (at most
// `TEMPLATE_PAGES_MAX`) into new pages, documents, databases and all.

import type { PublicPage } from "./pages.js";

/** A use copies at most this many pages (the template, its sub-pages, database rows); more answers 413. */
export const TEMPLATE_PAGES_MAX = 200;

/** Files one use may copy, and their bytes together; past either, 413 and nothing is kept. */
export const TEMPLATE_FILES_MAX = 100;
export const TEMPLATE_FILE_BYTES_MAX = 500 * 1024 * 1024;

/** Longest `title` a use may give the top copy. */
export const TEMPLATE_TITLE_MAX = 500;

/** A page marked as a template, as `GET …/templates` lists it. */
export interface PublicTemplate {
  /** The template page's id, `pg_…`. */
  id: string;
  title: string;
  icon: string | null;
  /** `page` or `database`. */
  kind: string;
  /** When it was marked, ISO-8601. */
  markedAt: string;
  /** Who marked it: a public subject id. */
  markedBy: string;
}

/** `GET /v1/organizations/{org}/templates`: the templates the caller can open, newest first. */
export interface ListTemplatesResponse {
  templates: PublicTemplate[];
}

/** `PUT /v1/organizations/{org}/pages/{id}/template` (edit access on the page). */
export interface MarkTemplateResponse {
  template: PublicTemplate;
}

/** `DELETE /v1/organizations/{org}/pages/{id}/template`. */
export interface UnmarkTemplateResponse {
  /** The page id, `pg_…`. */
  pageId: string;
  unmarked: true;
}

/** `POST /v1/organizations/{org}/templates/{id}/use`. */
export interface UseTemplateRequest {
  /** The page the copy goes under; omit (or null) for the top level. */
  parentId?: string | null;
  /** The top copy's title; defaults to the template's. */
  title?: string;
}

/** 201: the top copy, and how many pages were made. */
export interface UseTemplateResponse {
  page: PublicPage;
  /** Pages made: the top copy, its sub-pages and database rows. */
  copied: number;
}

export const TEMPLATE_ERROR_CODES = {
  /** 413 — the template and its sub-pages are more than `TEMPLATE_PAGES_MAX` pages. `details.max`. */
  TEMPLATE_TOO_LARGE: "template_too_large",
} as const;
