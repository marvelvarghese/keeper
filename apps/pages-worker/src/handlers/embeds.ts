// keeper-blocks KB-5: GET /v1/organizations/{org}/embeds/resolve?url=
//
// What a link embeds as (`@saas/blocks/embeds`), or 422 `not_embeddable`.
// For providers with oEmbed it also asks the provider's FIXED oEmbed endpoint
// for the title and the aspect ratio: never a host taken from the request,
// never following a redirect, 3 seconds at most, 64 KB at most, and only
// `title`, `width` and `height` are read. The provider's `html` is never
// returned or used: the frame's URL comes from the allow-list alone.

import { PAGE_ERROR_CODES } from "@saas/contracts/pages";
import { canonicalLink, embedFor, type EmbedProvider } from "@saas/blocks/embeds";
import { denied, isAllowed, requireBindings } from "../authz.js";
import { errorResponse, successResponse, validationError } from "../http.js";
import type { RouteContext } from "./shared.js";

export const OEMBED_TIMEOUT_MS = 3000;
export const OEMBED_MAX_BYTES = 64 * 1024;

/** The providers that have an oEmbed endpoint, and that endpoint: fixed code. */
export const OEMBED_ENDPOINTS: Partial<Record<EmbedProvider, string>> = {
  youtube: "https://www.youtube.com/oembed",
  vimeo: "https://vimeo.com/api/oembed.json",
  loom: "https://www.loom.com/v1/oembed",
  spotify: "https://open.spotify.com/oembed",
  figma: "https://www.figma.com/api/oembed",
};

/** The frame's width the height is computed for: the page's text column. */
const FRAME_WIDTH = 720;

async function readCapped(res: Response, max: number): Promise<string | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The title and height an oEmbed endpoint gives for `url`, or nothing. Never throws. */
export async function oembedDetails(
  provider: EmbedProvider,
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ title: string; height: number | null }> {
  const endpoint = OEMBED_ENDPOINTS[provider];
  if (!endpoint) return { title: "", height: null };
  try {
    const target = new URL(endpoint);
    target.searchParams.set("url", url);
    target.searchParams.set("format", "json");
    const res = await fetchImpl(target.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(OEMBED_TIMEOUT_MS),
    });
    if (res.status !== 200) return { title: "", height: null };
    const text = await readCapped(res, OEMBED_MAX_BYTES);
    if (text === null) return { title: "", height: null };
    const data = JSON.parse(text) as { title?: unknown; width?: unknown; height?: unknown };
    const title = typeof data.title === "string" ? data.title.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim().slice(0, 200) : "";
    const w = Number(data.width);
    const h = Number(data.height);
    const height = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? Math.min(1200, Math.max(120, Math.round((h / w) * FRAME_WIDTH))) : null;
    return { title, height };
  } catch {
    return { title: "", height: null };
  }
}

export async function handleResolveEmbed(ctx: RouteContext): Promise<Response> {
  const { requestId, orgId, actor } = ctx;
  const bindings = requireBindings(ctx.env, requestId);
  if (bindings instanceof Response) return bindings;
  if (ctx.request.method !== "GET") return errorResponse("method_not_allowed", "Method not allowed", 405, requestId);

  const raw = new URL(ctx.request.url).searchParams.get("url");
  if (!raw || raw.length > 2048) return validationError(requestId, { url: ["Must be a link"] });
  if (!(await isAllowed(bindings, actor, orgId, "page.read", requestId))) return denied(requestId);

  const target = embedFor(raw);
  if (!target) return errorResponse(PAGE_ERROR_CODES.NOT_EMBEDDABLE, "This link cannot be embedded", 422, requestId);
  // The provider is asked about the link as the URL parser writes it.
  const details = await oembedDetails(target.provider, canonicalLink(raw) ?? raw.trim(), ctx.env.EMBED_FETCH ?? fetch);
  return successResponse(
    {
      provider: target.provider,
      providerName: target.providerName,
      embedUrl: target.embedUrl,
      title: details.title,
      height: details.height ?? target.height,
    },
    requestId,
  );
}
