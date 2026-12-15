#!/usr/bin/env bash
# keeper-meetings KG-13, risk KG-D: can the app be bundled into the mobile
# shell as a Next static export (`output: "export"`)?
#
# Reproducible and non-destructive: it copies apps/web-console-next (its
# sources; node_modules is linked, not copied) to apps/desktop/.static-export/
# (gitignored), applies the overlay a static export needs, runs `next build`,
# reports what came out, and deletes the copy unless KEEP=1. The real app and
# its Workers/OpenNext build are untouched.
#
# The overlay (each a change the real app would have to adopt):
#   - next.config: output "export", no headers(), images unoptimized,
#     trailingSlash (so /login is login/index.html);
#   - the root layout: no `headers()`/`force-dynamic`; the config is the
#     compiled-in default with the environment baked at build time
#     (NEXT_PUBLIC_DEPLOY_ENV), not resolved per request;
#   - no /manifest.webmanifest route handler (a store app has no use for it);
#   - one placeholder per dynamic segment (`_`): /w/_/home, /w/_/p/_,
#     /invite/_ — the screens read their ids from the address (KN-2), so the
#     shell answers /w/<any>/p/<any> with /w/_/p/_/index.html;
#   - /w/[workspace] (a server redirect()) becomes a client redirect.
#
# Usage: apps/desktop/scripts/static-export-spike.sh   (Node and the repo's
# pnpm install; no Rust, Xcode or Android SDK).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SRC="$ROOT/apps/web-console-next"
SCRATCH="$ROOT/apps/desktop/.static-export"
WORK="$SCRATCH/app"
LOG="$SCRATCH/build.log"
ENV_NAME="${KEEPER_EXPORT_ENV:-prod}"

rm -rf "$WORK"
mkdir -p "$WORK"
# The sources, without the build outputs or node_modules (pnpm's relative
# links would break at another depth): node_modules is linked instead.
(cd "$SRC" && tar --exclude=./.next --exclude=./.open-next --exclude=./out --exclude=./node_modules -cf - .) | (cd "$WORK" && tar -xf -)
ln -s "$SRC/node_modules" "$WORK/node_modules"
# The shared tsconfig, by its absolute path (the copy sits deeper).
sed -i.bak "s|\"\\.\\./\\.\\./tooling/|\"$ROOT/tooling/|" "$WORK/tsconfig.json" && rm -f "$WORK/tsconfig.json.bak"
cleanup() { if [ "${KEEP:-0}" != "1" ]; then rm -rf "$WORK"; fi; }
trap cleanup EXIT

cat >"$WORK/next.config.mjs" <<'EOF'
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@saas/sdk", "@saas/blocks"],
  webpack(config) {
    config.resolve = config.resolve || {};
    config.resolve.extensionAlias = { ...(config.resolve.extensionAlias || {}), ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  typescript: { ignoreBuildErrors: false },
  eslint: { ignoreDuringBuilds: true },
  env: { NEXT_PUBLIC_DEPLOY_ENV: process.env.NEXT_PUBLIC_DEPLOY_ENV ?? "" },
};
export default nextConfig;
EOF

# The root layout, static: the same document, config from the build.
python3 - "$WORK/src/app/layout.tsx" <<'EOF'
import re, sys
p = sys.argv[1]
s = open(p).read()
s = s.replace('import { headers } from "next/headers";\n', "")
s = re.sub(r"async function requestConfig\(\): Promise<AppConfig> \{.*?\n\}\n",
           "async function requestConfig(): Promise<AppConfig> {\n  return resolveAppConfig({}, undefined, null);\n}\n",
           s, flags=re.S)
s = s.replace('export const dynamic = "force-dynamic";', 'export const dynamic = "force-static";')
s = s.replace("rememberRequestHost, ", "")
s = s.replace('manifest: "/manifest.webmanifest",', "")
# Fail loudly if the layout changed shape and the overlay no longer applies.
assert "headers()" not in s and 'dynamic = "force-static"' in s and "rememberRequestHost" not in s, "layout overlay did not apply"
open(p, "w").write(s)
EOF
rm -rf "$WORK/src/app/manifest.webmanifest"

append_params() { # file, params literal
  printf '\nexport function generateStaticParams() {\n  return [%s];\n}\n' "$2" >>"$1"
}
append_params "$WORK/src/app/(app)/w/[workspace]/layout.tsx" '{ workspace: "_" }'
append_params "$WORK/src/app/(app)/w/[workspace]/p/[pageId]/page.tsx" '{ pageId: "_" }'
append_params "$WORK/src/app/invite/[token]/page.tsx" '{ token: "_" }'

cat >"$WORK/src/app/(app)/w/[workspace]/page.tsx" <<'EOF'
"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { workspaceHomePath, workspaceSlugFromPath } from "@/lib/routes";

export default function WorkspacePage() {
  const router = useRouter();
  React.useEffect(() => {
    router.replace(workspaceHomePath(workspaceSlugFromPath(window.location.pathname) ?? "_"));
  }, [router]);
  return null;
}
EOF

echo "static-export-spike: building $WORK (NEXT_PUBLIC_DEPLOY_ENV=$ENV_NAME)"
set +e
(cd "$WORK" && NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_DEPLOY_ENV="$ENV_NAME" node_modules/.bin/next build) 2>&1 | tee "$LOG"
status=${PIPESTATUS[0]}
set -e
if [ "$status" -ne 0 ]; then
  echo "static-export-spike: next build FAILED ($status); log: $LOG"
  exit "$status"
fi
echo "static-export-spike: next build OK; the HTML documents:"
(cd "$WORK/out" && find . -name '*.html' | sort)
echo "static-export-spike: size $(du -sh "$WORK/out" | cut -f1)"
if [ -n "${EXPORT_TO:-}" ]; then
  rm -rf "$EXPORT_TO" && mkdir -p "$EXPORT_TO" && cp -R "$WORK/out/." "$EXPORT_TO/"
  echo "static-export-spike: copied to $EXPORT_TO"
fi
