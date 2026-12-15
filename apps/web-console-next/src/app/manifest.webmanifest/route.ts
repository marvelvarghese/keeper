import { appConfig } from "@/lib/app-config";
import { webManifest } from "@/lib/web-manifest";

// The web app manifest, built per request from the runtime config
// (saas-console-artifact CA2) instead of a static file in public/, so an app
// built from one tree names the product it is deployed as. The root layout's
// metadata links it at /manifest.webmanifest. What it says, icons and
// shortcuts included, is src/lib/web-manifest.ts (keeper-offline KN-5).
export const dynamic = "force-dynamic";

export function GET(): Response {
  return new Response(JSON.stringify(webManifest(appConfig()), null, 2), {
    headers: { "content-type": "application/manifest+json; charset=utf-8" },
  });
}
