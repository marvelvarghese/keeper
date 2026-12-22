// Embeds (keeper-blocks KB-5, design 2.5): the allow-list of providers whose
// links may be framed, and how each link becomes the URL that is framed.
//
// Plain data and pure functions (no DOM, no BlockNote): the app derives the
// frame's URL from a block's `url` here at render time, pages-worker's
// resolve route uses the same table, and the app's Content-Security-Policy
// lists exactly `EMBED_FRAME_ORIGINS`. The patterns are fixed code, never
// input, and every id they capture is checked against a narrow character
// class before it is put in a URL, so no link can steer a frame elsewhere.

// The WHATWG URL every runtime here has (workerd, browsers, Node). This
// package compiles without DOM types, so the part used is declared.
interface WhatwgUrl {
  protocol: string;
  username: string;
  password: string;
  port: string;
  hostname: string;
  pathname: string;
  hash: string;
  origin: string;
  searchParams: { get(name: string): string | null; set(name: string, value: string): void };
  toString(): string;
}
declare const URL: { new (input: string): WhatwgUrl };
type URL = WhatwgUrl;

export type EmbedProvider =
  | "youtube"
  | "vimeo"
  | "loom"
  | "figma"
  | "google_maps"
  | "gist"
  | "spotify"
  | "excalidraw"
  | "miro";

export interface EmbedTarget {
  provider: EmbedProvider;
  /** The provider's name, for the placeholder and the bookmark fallback. */
  providerName: string;
  /** The URL the frame loads: always on one of `EMBED_FRAME_ORIGINS`. */
  embedUrl: string;
  /** A default height in px for the frame (the width is the page's). */
  height: number;
}

/** The origins frames may load from: the app's CSP `frame-src`, exactly. */
export const EMBED_FRAME_ORIGINS = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://www.loom.com",
  "https://www.figma.com",
  "https://www.google.com",
  "https://gist.github.com",
  "https://open.spotify.com",
  "https://excalidraw.com",
  "https://miro.com",
] as const;

/** The sandbox every embed frame gets (design 2.5): its origin is the provider's, never Keeper's. */
export const EMBED_SANDBOX = "allow-scripts allow-same-origin allow-popups allow-presentation allow-forms";
export const EMBED_ALLOW = "fullscreen; picture-in-picture; encrypted-media";
export const EMBED_REFERRER_POLICY = "strict-origin-when-cross-origin";

/**
 * Not on the list: CodePen. A pen runs its author's scripts with forms
 * allowed, so an editor of a page could show every reader a convincing fake
 * sign-in form inside the page (KB-5 review). Its links stay bookmarks.
 */

/** The longest link considered. */
const MAX_URL = 2048;

function parse(raw: string): URL | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL) return null;
  // The URL parser drops tabs and line breaks silently, so a link carrying
  // them (or <, >, spaces) would still embed while its raw text could break
  // the Markdown it is written into (KB-5 review): such a link is refused.
  if (/[\s<>"\u0000-\u001f\u007f]/.test(raw.trim())) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  return url;
}

const host = (url: URL) => url.hostname.toLowerCase();
const isHost = (url: URL, ...names: string[]) => names.includes(host(url));
const segments = (url: URL) => url.pathname.split("/").filter((s) => s.length > 0);

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const DIGITS = /^[0-9]{1,15}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const SLUG = /^[A-Za-z0-9_-]{1,100}$/;
const FIGMA_KEY = /^[A-Za-z0-9]{10,64}$/;
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const MIRO_ID = /^[A-Za-z0-9_-]{6,40}=?$/;
const MAPS_PB = /^[A-Za-z0-9!._%*-]{1,1500}$/;
const EXCALIDRAW_JSON = /^json=[A-Za-z0-9_-]{6,64},[A-Za-z0-9_-]{6,64}$/;

function youtubeStart(url: URL): number | null {
  const t = url.searchParams.get("t") ?? url.searchParams.get("start");
  if (!t) return null;
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(t);
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  const seconds = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return seconds > 0 && seconds < 360_000 ? seconds : null;
}

type Rule = (url: URL) => EmbedTarget | null;

const RULES: Rule[] = [
  // YouTube: watch, youtu.be, shorts, embed, live → youtube-nocookie.
  (url) => {
    let id: string | undefined;
    const seg = segments(url);
    if (isHost(url, "youtu.be")) id = seg[0];
    else if (isHost(url, "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com")) {
      if (seg[0] === "watch") id = url.searchParams.get("v") ?? undefined;
      else if (seg[0] === "shorts" || seg[0] === "embed" || seg[0] === "live") id = seg[1];
    } else if (isHost(url, "www.youtube-nocookie.com") && seg[0] === "embed") id = seg[1];
    if (!id || !YOUTUBE_ID.test(id)) return null;
    const start = youtubeStart(url);
    return {
      provider: "youtube",
      providerName: "YouTube",
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}${start ? `?start=${start}` : ""}`,
      height: 405,
    };
  },
  // Vimeo: vimeo.com/<id>[/<hash>] → the player.
  (url) => {
    const seg = segments(url);
    let id: string | undefined;
    let hash: string | null = null;
    if (isHost(url, "vimeo.com", "www.vimeo.com")) {
      id = seg[0];
      if (seg[1] && /^[0-9a-f]{6,20}$/.test(seg[1])) hash = seg[1];
    } else if (isHost(url, "player.vimeo.com") && seg[0] === "video") {
      id = seg[1];
      const h = url.searchParams.get("h");
      if (h && /^[0-9a-f]{6,20}$/.test(h)) hash = h;
    }
    if (!id || !DIGITS.test(id)) return null;
    return { provider: "vimeo", providerName: "Vimeo", embedUrl: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ""}`, height: 360 };
  },
  // Loom: loom.com/share/<id> → embed.
  (url) => {
    const seg = segments(url);
    if (!isHost(url, "loom.com", "www.loom.com") || (seg[0] !== "share" && seg[0] !== "embed") || !seg[1] || !HEX32.test(seg[1])) return null;
    return { provider: "loom", providerName: "Loom", embedUrl: `https://www.loom.com/embed/${seg[1]}`, height: 405 };
  },
  // Figma: a file, design, prototype or board → Figma's embed page, which takes the link itself.
  (url) => {
    const seg = segments(url);
    if (!isHost(url, "figma.com", "www.figma.com")) return null;
    if (!["file", "design", "proto", "board"].includes(seg[0] ?? "") || !seg[1] || !FIGMA_KEY.test(seg[1])) return null;
    // Rebuilt from its parts: only the path and a node id travel to Figma.
    const node = url.searchParams.get("node-id");
    const clean = new URL(`https://www.figma.com/${seg[0]}/${seg[1]}${seg[2] && SLUG.test(seg[2]) ? `/${seg[2]}` : ""}`);
    if (node && /^[0-9]{1,10}[:-][0-9]{1,10}$/.test(node)) clean.searchParams.set("node-id", node);
    return {
      provider: "figma",
      providerName: "Figma",
      embedUrl: `https://www.figma.com/embed?embed_host=keeper&url=${encodeURIComponent(clean.toString())}`,
      height: 450,
    };
  },
  // Google Maps: only the embed URLs Maps' "Embed a map" gives.
  (url) => {
    if (!isHost(url, "www.google.com", "google.com") || url.pathname !== "/maps/embed") return null;
    const pb = url.searchParams.get("pb");
    if (!pb || !MAPS_PB.test(pb)) return null;
    return { provider: "google_maps", providerName: "Google Maps", embedUrl: `https://www.google.com/maps/embed?pb=${pb}`, height: 450 };
  },
  // GitHub Gist: gist.github.com/<user>/<id> → its .pibb page.
  (url) => {
    const seg = segments(url);
    if (!isHost(url, "gist.github.com") || !seg[0] || !SLUG.test(seg[0]) || !seg[1]) return null;
    const id = seg[1].replace(/\.pibb$/, "");
    if (!/^[0-9a-f]{5,40}$/.test(id)) return null;
    return { provider: "gist", providerName: "GitHub Gist", embedUrl: `https://gist.github.com/${seg[0]}/${id}.pibb`, height: 320 };
  },
  // Spotify: a track, album, playlist, episode, show or artist.
  (url) => {
    const seg = segments(url).filter((s) => !/^intl-[a-z]{2}$/.test(s));
    if (!isHost(url, "open.spotify.com")) return null;
    const start = seg[0] === "embed" ? 1 : 0;
    const kind = seg[start];
    const id = seg[start + 1];
    if (!kind || !["track", "album", "playlist", "episode", "show", "artist"].includes(kind) || !id || !SPOTIFY_ID.test(id)) return null;
    return { provider: "spotify", providerName: "Spotify", embedUrl: `https://open.spotify.com/embed/${kind}/${id}`, height: kind === "track" || kind === "episode" ? 152 : 352 };
  },
  // Excalidraw: a shared drawing link (#json=<id>,<key>).
  (url) => {
    if (!isHost(url, "excalidraw.com") || (url.pathname !== "/" && url.pathname !== "")) return null;
    const frag = url.hash.replace(/^#/, "");
    if (!EXCALIDRAW_JSON.test(frag)) return null;
    return { provider: "excalidraw", providerName: "Excalidraw", embedUrl: `https://excalidraw.com/#${frag}`, height: 500 };
  },
  // Miro: a board → its live embed.
  (url) => {
    const seg = segments(url);
    if (!isHost(url, "miro.com") || seg[0] !== "app" || (seg[1] !== "board" && seg[1] !== "live-embed") || !seg[2] || !MIRO_ID.test(seg[2])) return null;
    return { provider: "miro", providerName: "Miro", embedUrl: `https://miro.com/app/live-embed/${seg[2]}/`, height: 450 };
  },
];

/** What a link embeds as, or null when its host and shape are not on the allow-list. */
export function embedFor(rawUrl: string): EmbedTarget | null {
  const url = parse(rawUrl);
  if (!url) return null;
  for (const rule of RULES) {
    const target = rule(url);
    if (target) return target;
  }
  return null;
}

/** The link as the URL parser writes it (what Markdown and oEmbed are given), or null when it is not one. */
export function canonicalLink(rawUrl: string): string | null {
  const url = parse(rawUrl);
  return url ? url.toString() : null;
}

/** Whether `embedUrl` is on an allowed frame origin (the CSP's check, done again in code). */
export function isAllowedFrameUrl(embedUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(embedUrl);
  } catch {
    return false;
  }
  return url.protocol === "https:" && (EMBED_FRAME_ORIGINS as readonly string[]).includes(url.origin);
}

/**
 * The URL a block's frame loads: derived from its `url` again, never its
 * stored `embedUrl` (a document is editable by members and agents, so a
 * stored prop is input). Null means: do not frame, show a link.
 */
export function frameUrlFor(block: { url?: unknown }): string | null {
  const target = typeof block.url === "string" ? embedFor(block.url) : null;
  return target && isAllowedFrameUrl(target.embedUrl) ? target.embedUrl : null;
}
