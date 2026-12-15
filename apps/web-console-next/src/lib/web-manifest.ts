/**
 * The web app manifest (keeper-offline KN-5, design §7), as a pure function
 * of the runtime config: the route (src/app/manifest.webmanifest/route.ts)
 * serves it per request, so one build names the product it is deployed as
 * (saas-console-artifact CA2). Dependency-free, for the tests.
 *
 * The PNGs are drawn from the mark by scripts/icons.mjs and committed under
 * public/icons/; the service worker (public/sw.js, ASSET_URLS) precaches them
 * with the manifest.
 */

import { appName, type AppConfig } from "./app-config";

/** The installed app's icons: what the manifest lists and the worker precaches. */
export const MANIFEST_ICONS = [
  { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
  { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
  { src: "/icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
] as const;

/** iOS's home-screen icon (layout metadata `icons.apple`), 180×180, full bleed. */
export const APPLE_TOUCH_ICON = "/icons/apple-touch-icon.png";

/** Where the installed app opens: `?source=pwa` tells a launch apart from a visit. */
export const PWA_START_URL = "/?source=pwa";

/** The page colours per scheme (src/styles/globals.css `--background`). */
export const THEME_COLOR_LIGHT = "#ffffff";
export const THEME_COLOR_DARK = "#191919";

export interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

export interface WebManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: "standalone";
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
  shortcuts: { name: string; short_name: string; url: string; icons: ManifestIcon[] }[];
}

export function webManifest(config: AppConfig): WebManifest {
  const name = appName(config);
  const small = MANIFEST_ICONS[0];
  const shortcutIcons: ManifestIcon[] = [{ src: small.src, sizes: small.sizes, type: small.type }];
  return {
    // The installed app's identity: fixed, so a change of start_url never
    // makes it a second app.
    id: "/",
    name,
    short_name: name,
    description: config.productDescription,
    start_url: PWA_START_URL,
    scope: "/",
    display: "standalone",
    // A manifest has one theme_color; the layout's
    // <meta name="theme-color" media=…> pair, which browsers prefer, follows
    // the scheme.
    background_color: THEME_COLOR_LIGHT,
    theme_color: THEME_COLOR_LIGHT,
    icons: MANIFEST_ICONS.map((icon) => ({ ...icon })),
    // Handled on load by the app (src/lib/launch-action.ts).
    shortcuts: [
      { name: "New page", short_name: "New page", url: "/?action=new-page", icons: shortcutIcons },
      { name: "Search", short_name: "Search", url: "/?action=search", icons: shortcutIcons },
    ],
  };
}
