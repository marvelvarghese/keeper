import type { Metadata, Viewport } from "next";
import "../styles/globals.css";
import "@fontsource-variable/familjen-grotesk";
import "../styles/ink.css";
import "../styles/phone.css";
import "../styles/phone-screens.css";
import { Providers } from "./providers";
import { headers } from "next/headers";
import { appName, rememberRequestHost, resolveAppConfig, type AppConfig } from "@/lib/app-config";
import { platformBootScript } from "@/lib/phone/platform";
import { sidebarBootScript } from "@/lib/sidebar-state";
import { APPLE_TOUCH_ICON, THEME_COLOR_DARK, THEME_COLOR_LIGHT } from "@/lib/web-manifest";

// The product's identity for this request, from the Worker's `vars` (OpenNext
// copies them into process.env per request), falling back to the compiled-in
// defaults (saas-console-artifact CA1); the deploy environment falls back to
// the one the host names (CA2). Server only: the client receives it through
// <Providers config>.
async function requestConfig(): Promise<AppConfig> {
  const host = (await headers()).get("host");
  rememberRequestHost(host);
  return resolveAppConfig(process.env, undefined, host);
}

// Every screen's title is "<Screen> · Memorize"; the root, which only redirects,
// is "Memorize". `applicationName` renders
// <meta name="application-name" content="Memorize">, which is what the deploy
// smoke test looks for in the server-rendered `/` (component.yaml).
export async function generateMetadata(): Promise<Metadata> {
  const config = await requestConfig();
  const name = appName(config);
  return {
    title: { default: name, template: `%s · ${name}` },
    applicationName: name,
    description: config.productDescription,
    manifest: "/manifest.webmanifest",
    // KN-5, iOS's Add to Home Screen: apple-mobile-web-app-capable (the app
    // opens without Safari's bars), the title is the name under the icon, and
    // the touch icon is full bleed (iOS
    // rounds it). Next 15 renders `capable` as mobile-web-app-capable only,
    // so the apple- name is added by hand. Setting `icons` replaces the
    // file-convention favicon link, so src/app/icon.svg is named here too.
    appleWebApp: { capable: true, title: name, statusBarStyle: "default" },
    icons: {
      icon: [{ url: "/icon.svg", type: "image/svg+xml", sizes: "any" }],
      apple: [{ url: APPLE_TOUCH_ICON, sizes: "180x180", type: "image/png" }],
    },
    other: { "apple-mobile-web-app-capable": "yes" },
  };
}

// `viewport-fit=cover` enables `env(safe-area-inset-*)` on notched devices;
// theme-color tints the mobile browser chrome to match the page.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android: the on-screen keyboard shrinks the layout, so a field near the
  // bottom stays in view (iOS scrolls it into view itself).
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLOR_LIGHT },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLOR_DARK },
  ],
};

// The whole app is session-authenticated and renders nothing of value
// statically — the root Providers tree (SessionProvider, theme) is fully
// client-only and trips Next.js 15's static export with
// `TypeError: Cannot read properties of undefined (reading 'url')` inside
// useMemo on every route including /_not-found. Opt the entire app out of
// static prerender at the root; per-route fixes don't help because the
// failing code paths live in the layout's Providers. It is also what lets one
// build read its identity per request.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const config = await requestConfig();
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-background text-foreground">
        {/*
          esbuild's `keepNames` helper (`__name`) is referenced by the
          next-themes inline theme script in the @opennextjs/cloudflare build,
          but it isn't defined in the browser — so without this shim every page
          throws `ReferenceError: __name is not defined` and crashes before
          hydration. Define a no-op (returning the target) ahead of that script.
          The second statement puts the remembered sidebar state on <html>
          before first paint (src/lib/sidebar-state.ts); the one before it says
          which phone this is (src/lib/phone/platform.ts).
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: `globalThis.__name=globalThis.__name||function(t){return t};${platformBootScript}${sidebarBootScript(config.storagePrefix)}`,
          }}
        />
        <Providers config={config}>{children}</Providers>
      </body>
    </html>
  );
}
