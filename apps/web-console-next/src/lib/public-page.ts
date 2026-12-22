// keeper-sharing KS-10: the published page at /s/<slug>[/<pageId>], rendered
// on the server. Plain helpers, so the DOM-less suite can test them.

import type { PublicPageResponse } from "@saas/contracts/pages";
import { PUBLISH_OFF, TURNED_OFF_CODE } from "./workspace-settings";

/** The slug and sub-page shapes api-edge accepts; anything else is 404 without a request. */
export const PUBLIC_SLUG_RE = /^[0-9A-Za-z]{22}$/;
export const PUBLIC_PAGE_ID_RE = /^pg_[0-9a-f]{32}$/;

/** The edge path for a published page, or null when the address cannot be one. */
export function publicPagePath(slug: string, pageId?: string): string | null {
  if (!PUBLIC_SLUG_RE.test(slug)) return null;
  if (pageId !== undefined && !PUBLIC_PAGE_ID_RE.test(pageId)) return null;
  return `/v1/public/pages/${slug}${pageId ? `/${pageId}` : ""}`;
}

/** The app address of a page in the published tree. */
export function publicHref(slug: string, pageId?: string | null, rootId?: string): string {
  return pageId && pageId !== rootId ? `/s/${slug}/${pageId}` : `/s/${slug}`;
}

/**
 * The service binding to api-edge for this console's environment. The console
 * deploys from one wrangler.jsonc for every environment, so it binds both
 * edges and picks its own; prod only when it is prod.
 */
export function edgeBindingName(deployEnv: string | undefined): "API_EDGE_PROD" | "API_EDGE_STAGE" {
  return deployEnv === "prod" ? "API_EDGE_PROD" : "API_EDGE_STAGE";
}

/** What the first HTML says to crawlers: noindex unless the owner allowed search engines. */
export function robotsFor(page: Pick<PublicPageResponse, "indexable"> | null): { index: boolean; follow: boolean } {
  return page?.indexable ? { index: true, follow: true } : { index: false, follow: false };
}

/**
 * The headers the console sends the edge: the visitor's address (so the
 * edge's per-IP limit counts visitors, not the console) and nothing of the
 * visitor's session.
 */
export function edgeRequestHeaders(incoming: { get(name: string): string | null }): Record<string, string> {
  const out: Record<string, string> = { accept: "application/json" };
  const ip = incoming.get("cf-connecting-ip") ?? incoming.get("x-real-ip");
  if (ip) out["cf-connecting-ip"] = ip;
  return out;
}

/** The address a visitor opens: the console's own origin and `/s/<slug>`. */
export function publishedUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/s/${slug}`;
}

/** What the Publish tab shows, from the link and the caller's access. */
export type PublishView =
  | { kind: "loading" }
  | { kind: "unpublished"; canPublish: boolean }
  | { kind: "published"; url: string; indexable: boolean; canPublish: boolean };

export function publishView(
  link: { slug: string; indexable: boolean } | null | undefined,
  canPublish: boolean,
  origin: string,
): PublishView {
  if (link === undefined) return { kind: "loading" };
  if (link === null) return { kind: "unpublished", canPublish };
  return { kind: "published", url: publishedUrl(origin, link.slug), indexable: link.indexable, canPublish };
}

/** A sentence for a failed publish call. */
export function publishErrorMessage(status: number | undefined, code?: string): string {
  if (code === TURNED_OFF_CODE) return PUBLISH_OFF;
  if (status === 403) return "Only members of the workspace can publish a page.";
  if (status === 404) return "You need full access to publish this page.";
  if (status === 409) return "This page is in the trash.";
  if (status === 422) return "Only pages can be published, not databases or rows.";
  return "Couldn't change publishing. Try again.";
}
