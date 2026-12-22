// keeper-blocks KB-5: the app's Content-Security-Policy (design 2.5).
//
// Two headers on every route:
//   • ENFORCED, the directives nothing in the app can trip: frames only from
//     the embed allow-list (`EMBED_FRAME_ORIGINS` in @saas/blocks/embeds,
//     which a test keeps equal to the list below), no plugins, no <base>, and
//     the app never framed by another site.
//   • REPORT-ONLY, the whole policy of design 2.5: scripts, styles,
//     connections, images and fonts. It is enforced once a signed-in stage
//     session shows no violations in the console on login, home and a page
//     (pending in IMPLEMENTATION-STATUS.md).
//
// Plain ESM with no imports: next.config.mjs reads it at build time.

/** The origins embed frames load from: equal to `EMBED_FRAME_ORIGINS` of @saas/blocks/embeds (tested). */
export const CSP_FRAME_ORIGINS = [
  "https://www.youtube-nocookie.com",
  "https://player.vimeo.com",
  "https://www.loom.com",
  "https://www.figma.com",
  "https://www.google.com",
  "https://codepen.io",
  "https://gist.github.com",
  "https://open.spotify.com",
  "https://excalidraw.com",
  "https://miro.com",
];

function join(directives) {
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values].join(" "))
    .join("; ");
}

/** The enforced header's value. */
export function enforcedPolicy() {
  return join({
    "frame-src": ["'self'", ...CSP_FRAME_ORIGINS],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "frame-ancestors": ["'none'"],
  });
}

/**
 * The report-only header's value: design 2.5. The API is the edge Worker on
 * workers.dev (its name is a runtime setting), files come through it, and the
 * live room is a WebSocket to it.
 */
export function reportOnlyPolicy() {
  return join({
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "media-src": ["'self'", "blob:", "https:"],
    "connect-src": ["'self'", "https://*.workers.dev", "wss://*.workers.dev"],
    "worker-src": ["'self'"],
    "manifest-src": ["'self'"],
    "frame-src": ["'self'", ...CSP_FRAME_ORIGINS],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  });
}
