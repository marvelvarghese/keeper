// Builds the extension, unpacked, into dist/chrome and dist/firefox.
//
//   node scripts/build.mjs          for prod
//   node scripts/build.mjs stage    for stage, named so

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = process.argv[2] ?? "prod";
if (env !== "prod" && env !== "stage") throw new Error(`no such environment: ${env}`);
// Set to try it against an app and an API on this machine.
const app = process.env.CLIPPER_APP_ORIGIN ?? `https://keeper-web-console-next-${env}.cookpool.workers.dev`;
const api = process.env.CLIPPER_API_ORIGIN ?? `https://keeper-api-edge-${env}.cookpool.workers.dev`;
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const icons = Object.fromEntries([16, 32, 48, 128].map((n) => [n, `icon-${n}.png`]));
const manifest = (browser) => ({
  manifest_version: 3,
  name: env === "prod" ? "Memorize Web Clipper" : `Memorize Web Clipper (${env})`,
  description: "Save an article or a selection to Memorize as a page.",
  version,
  icons,
  action: { default_popup: "popup.html", default_title: "Save to Memorize", default_icon: icons },
  permissions: ["activeTab", "scripting", "storage"],
  // Firefox grants the connect page's script only with its address here too.
  host_permissions: [`${api}/*`, ...(browser === "firefox" ? [`${app}/clipper/connect*`] : [])],
  // Asked for only when the member turns names on (src/names.ts).
  // Not in Firefox, where a tab's sound can't be recorded.
  ...(browser === "chrome" ? { optional_host_permissions: ["https://meet.google.com/*", `${app}/*`] } : {}),
  content_scripts: [{ matches: [`${app}/clipper/connect*`], js: ["connect.js"], run_at: "document_start" }],
  content_security_policy: { extension_pages: `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src ${api}` },
  ...(browser === "chrome"
    ? { minimum_chrome_version: "116", background: { service_worker: "background.js", type: "module" } }
    : {
        background: { scripts: ["background.js"], type: "module" },
        browser_specific_settings: {
          gecko: { id: `web-clipper${env === "prod" ? "" : `-${env}`}@keeper`, strict_min_version: "128.0", data_collection_permissions: { required: ["authenticationInfo", "browsingActivity", "websiteContent"] } },
        },
      }),
});

const shared = {
  absWorkingDir: root,
  bundle: true,
  target: ["chrome116", "firefox128"],
  define: { __APP_ORIGIN__: JSON.stringify(app), __API_ORIGIN__: JSON.stringify(api) },
  legalComments: "eof",
  logLevel: "warning",
};
for (const browser of ["chrome", "firefox"]) {
  const out = join(root, "dist", browser);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await cp(join(root, "static"), out, { recursive: true });
  await build({ ...shared, format: "esm", outdir: out, entryPoints: ["src/background.ts", "src/popup.ts"] });
  await build({ ...shared, format: "iife", outdir: out, entryPoints: ["src/connect.ts", "src/meet.ts", "src/names-bridge.ts"] });
  // Its last value is what `executeScript` answers.
  await build({ ...shared, format: "iife", globalName: "keeperClip", footer: { js: "keeperClip.capture();" }, legalComments: "inline", outdir: out, entryPoints: ["src/capture.ts"] });
  await writeFile(join(out, "manifest.json"), `${JSON.stringify(manifest(browser), null, 2)}\n`);
}
console.log(`web-clipper ${version} for ${env}: dist/chrome, dist/firefox`);
