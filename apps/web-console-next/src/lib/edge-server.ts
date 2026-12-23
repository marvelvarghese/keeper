// Asking this environment's api-edge from the server, for the pages anyone can
// open (KS-10, KW-2): over the service binding, with the visitor's address and
// never their cookies or token.

import { headers } from "next/headers";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { apiEdgeWorkersDevUrl, appConfig, rememberRequestHost } from "@/lib/app-config";
import { edgeBindingName, edgeRequestHeaders } from "@/lib/public-page";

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

export async function askEdge(method: "GET" | "POST", path: string): Promise<Response> {
  const incoming = await headers();
  rememberRequestHost(incoming.get("host"));
  const config = appConfig();
  const init: RequestInit = { method, headers: edgeRequestHeaders(incoming) };
  const binding = await edgeFetcher(config.deployEnv);
  // Through the binding the host is only a label; without one (local dev) the
  // public edge is fetched over the internet.
  return binding
    ? binding.fetch(`https://api-edge.internal${path}`, init)
    : fetch(`${apiEdgeWorkersDevUrl(config.deployEnv ?? "stage", config)}${path}`, init);
}
