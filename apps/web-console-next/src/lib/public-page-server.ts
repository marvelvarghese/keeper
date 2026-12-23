// keeper-sharing KS-10: fetch a published page on the server (design §2.3).
// Over the service binding to this environment's api-edge, with the
// visitor's address; never the visitor's cookies or token.

import { cache } from "react";
import type { PublicPageResponse } from "@saas/contracts/pages";
import { askEdge } from "@/lib/edge-server";
import { publicPagePath } from "@/lib/public-page";

/** The published page, or null when there is none (unknown, unpublished, outside the tree). */
export const fetchPublicPage = cache(async (slug: string, pageId?: string): Promise<PublicPageResponse | null> => {
  const path = publicPagePath(slug, pageId);
  if (!path) return null;
  const res = await askEdge("GET", path);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The published page could not be loaded (${res.status})`);
  const body = (await res.json()) as { data?: PublicPageResponse };
  return body.data ?? null;
});
