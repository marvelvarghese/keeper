import type { Metadata, Viewport } from "next";
import "../styles/globals.css";
import { Providers } from "./providers";
import { headers } from "next/headers";
import { appName, rememberRequestHost, resolveAppConfig, type AppConfig } from "@/lib/app-config";
import { sidebarBootScript } from "@/lib/sidebar-state";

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
    appleWebApp: { capable: true, title: name, statusBarStyle: "default" },
  };
}

// `viewport-fit=cover` enables `env(safe-area-inset-*)` on notched devices;
// theme-color tints the mobile browser chrome to match the page.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#191919" },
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
          before first paint (src/lib/sidebar-state.ts).
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: `globalThis.__name=globalThis.__name||function(t){return t};${sidebarBootScript(config.storagePrefix)}`,
          }}
        />
        <Providers config={config}>{children}</Providers>
      </body>
    </html>
  );
}
