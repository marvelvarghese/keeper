import type { LinkPreview } from "@saas/contracts/pages";

export const LINK_PREVIEW_MAX_URL_LENGTH = 2048;
export const LINK_PREVIEW_MAX_REDIRECTS = 3;
export const LINK_PREVIEW_TIMEOUT_MS = 5000;
export const LINK_PREVIEW_MAX_BYTES = 256 * 1024;

const TITLE_MAX = 300;
const DESCRIPTION_MAX = 500;
const SITE_NAME_MAX = 120;

const IPV4_LITERAL_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const NUMERIC_HOST_RE = /^(?:\d+|0x[0-9a-f]+|0[0-7]+)$/i;

/**
 * Validate a link-preview target URL against SSRF rules (KF-F):
 * - Only `http:` or `https:` schemes.
 * - No credentials (`username`/`password`).
 * - No IPv4 / IPv6 / numeric IP literals.
 * - No `localhost`, `*.localhost`, `*.local`, `*.internal`, or dotless hostnames.
 */
export function validatePreviewUrl(raw: string): URL | null {
  if (raw.length === 0 || raw.length > LINK_PREVIEW_MAX_URL_LENGTH) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return null;
  if (host === "localhost" || host.endsWith(".localhost")) return null;
  if (host.endsWith(".local") || host.endsWith(".internal")) return null;
  // IPv6 literals appear as `[::1]` or contain `:`
  if (host.startsWith("[") || host.includes(":")) return null;
  // IPv4 literals or single-integer/hex/octal IP representations
  if (IPV4_LITERAL_RE.test(host) || NUMERIC_HOST_RE.test(host)) return null;
  // Reject dotless single-label internal hostnames (e.g. `metadata`, `intranet`)
  if (!host.includes(".")) return null;

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&");
}

function cleanText(raw: string | null | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const decoded = decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
  if (!decoded) return null;
  return decoded.length > maxLen ? decoded.slice(0, maxLen) : decoded;
}

/** Extract `og:title`, `og:description`, `og:site_name`, `<meta name="description">`, and `<title>`. */
export function parseHtmlPreview(html: string, url: string): LinkPreview {
  let ogTitle: string | null = null;
  let ogDescription: string | null = null;
  let ogSiteName: string | null = null;
  let metaDescription: string | null = null;

  const metaTagRe = /<meta\b[^>]*>/gi;
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  let tagMatch: RegExpExecArray | null;
  while ((tagMatch = metaTagRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    const attrs: Record<string, string> = {};
    let attrMatch: RegExpExecArray | null;
    attrRe.lastIndex = 0;
    while ((attrMatch = attrRe.exec(tag)) !== null) {
      const key = attrMatch[1]!.toLowerCase();
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";
      attrs[key] = value;
    }
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase().trim();
    const content = attrs.content;
    if (!key || !content) continue;

    if (key === "og:title" && !ogTitle) ogTitle = content;
    else if (key === "og:description" && !ogDescription) ogDescription = content;
    else if (key === "og:site_name" && !ogSiteName) ogSiteName = content;
    else if (key === "description" && !metaDescription) metaDescription = content;
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const htmlTitle = titleMatch ? titleMatch[1] : null;

  return {
    url,
    title: cleanText(ogTitle ?? htmlTitle, TITLE_MAX),
    description: cleanText(ogDescription ?? metaDescription, DESCRIPTION_MAX),
    siteName: cleanText(ogSiteName, SITE_NAME_MAX),
  };
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(merged);
}

export interface FetchPreviewOptions {
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  maxRedirects?: number | undefined;
  maxBytes?: number | undefined;
}

/**
 * Safely fetch a public `text/html` URL and return its bookmark preview.
 * Any network/timeout/redirect/non-HTML failure returns a fallback preview
 * with null metadata (never throws, never fetches images).
 */
export async function fetchLinkPreview(
  initialUrl: URL,
  options: FetchPreviewOptions = {},
): Promise<LinkPreview> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? LINK_PREVIEW_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? LINK_PREVIEW_MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? LINK_PREVIEW_MAX_BYTES;
  const fallback = (): LinkPreview => ({
    url: initialUrl.toString(),
    title: null,
    description: null,
    siteName: null,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let current = initialUrl;
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const response = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "user-agent": "KeeperBot/1.0 (+https://keeper.app)",
        },
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location || hop === maxRedirects) return fallback();
        let resolved: string;
        try {
          resolved = new URL(location, current).toString();
        } catch {
          return fallback();
        }
        const nextUrl = validatePreviewUrl(resolved);
        if (!nextUrl) return fallback();
        current = nextUrl;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return fallback();
      }

      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      if (!contentType.includes("text/html") && !contentType.includes("application/xhtml+xml")) {
        await response.body?.cancel().catch(() => undefined);
        return fallback();
      }

      const html = await readBoundedText(response, maxBytes);
      return parseHtmlPreview(html, initialUrl.toString());
    }

    return fallback();
  } catch {
    return fallback();
  } finally {
    clearTimeout(timer);
  }
}
