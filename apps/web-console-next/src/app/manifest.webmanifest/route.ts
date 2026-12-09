import { appConfig, appName } from "@/lib/app-config";

// The web app manifest, built per request from the runtime config
// (saas-console-artifact CA2) instead of a static file in public/, so an app
// built from one tree names the product it is deployed as. The root layout's
// metadata links it at /manifest.webmanifest. The icon is the mark
// (src/app/icon.svg), which Next serves at /icon.svg.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const config = appConfig();
  const name = appName(config);
  const manifest = {
    name,
    short_name: name,
    description: config.productDescription,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  };
  return new Response(JSON.stringify(manifest, null, 2), {
    headers: { "content-type": "application/manifest+json; charset=utf-8" },
  });
}
