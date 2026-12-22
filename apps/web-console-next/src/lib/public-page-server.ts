// keeper-sharing KS-10: fetch a published page on the server (design §2.3).
// Over the service binding to this environment's api-edge, with the
// visitor's address; never the visitor's cookies or token.

import { cache } from "react";
import { headers } from "next/headers";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { PublicPageResponse } from "@saas/contracts/pages";
import { apiEdgeWorkersDevUrl, appConfig, rememberRequestHost } from "@/lib/app-config";
import { edgeBindingName, edgeRequestHeaders, publicPagePath } from "@/lib/public-page";

type Fetcher = { fetch(input: string, init?: RequestInit): Promise<Response> };

async function edgeFetcher(deployEnv: string | undefined): Promise<Fetcher | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const binding = (env as Record<string, unknown>)[edgeBindingName(deployEnv)] as Fetcher | undefined;
    return binding && typeof binding.fetch === "function" ? binding : null;
  } catch {
    return null; // `next dev`: no Worker, no bindings.
  }
}

/** The published page, or null when there is none (unknown, unpublished, outside the tree). */
export const fetchPublicPage = cache(async (slug: string, pageId?: string): Promise<PublicPageResponse | null> => {
  const path = publicPagePath(slug, pageId);
  if (!path) return null;
  const incoming = await headers();
  rememberRequestHost(incoming.get("host"));
  const config = appConfig();
  const init: RequestInit = { method: "GET", headers: edgeRequestHeaders(incoming) };
  const binding = await edgeFetcher(config.deployEnv);
  // Through the binding the host is only a label; without one (local dev) the
  // public edge is fetched over the internet.
  const res = binding
    ? await binding.fetch(`https://api-edge.internal${path}`, init)
    : await fetch(`${apiEdgeWorkersDevUrl(config.deployEnv ?? "stage", config)}${path}`, init);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The published page could not be loaded (${res.status})`);
  const body = (await res.json()) as { data?: PublicPageResponse };
  return body.data ?? null;
});
