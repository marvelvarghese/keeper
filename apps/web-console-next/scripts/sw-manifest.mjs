#!/usr/bin/env node
// THE SERVICE WORKER'S MANIFEST (keeper-offline KN-2).
//
// Run after the OpenNext build (package.json `build`). Writes
// `.open-next/assets/sw-manifest.js`, which public/sw.js imports:
//
//   self.KEEPER_SW_MANIFEST = { buildId, precache: ["/_next/static/…", …] }
//
// The precache list is what any app screen needs to boot offline, read from
// Next's own manifests: the root chunks and polyfills, the chunks and CSS of
// the routes the worker answers offline (the root layout, /, /login,
// /welcome, /quick-note and every /w/** route), the page editor, which the page screen
// loads with next/dynamic, and (KN-3) the deterministic seed, which creating
// a page imports on demand so a page made offline has its first paragraph.
// Everything else under /_next/static (Shiki
// languages, Mermaid, BlockNote's locales) is cached by the worker the first
// time it is fetched: the files are content-hashed, so cache-first is safe.
// The whole of /_next/static is about 13 MB; the precache is a few.
//
// A new build writes a new id, the browser sees the manifest change, and a
// new worker installs (its caches are named by the id).
//
// The output goes into the built assets, never into public/: it is not a
// source file (the console artifact hashes the source tree).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const next = path.join(app, ".next");
const assets = path.join(app, ".open-next", "assets");

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.join(next, file), "utf8"));
}

/** The app routes the worker answers offline (app-build-manifest keys). */
export function isOfflineRoute(route) {
  return (
    route === "/layout" ||
    route === "/page" ||
    route === "/error" ||
    route === "/not-found" ||
    route === "/global-error" ||
    route === "/login/page" ||
    route === "/welcome/page" ||
    // The desktop app's quick note (KN-6) must open offline.
    route === "/quick-note/page" ||
    route.startsWith("/(app)/w/")
  );
}

export function precacheList({ buildManifest, appBuildManifest, loadableManifest }) {
  const files = new Set();
  for (const f of [...(buildManifest.rootMainFiles ?? []), ...(buildManifest.polyfillFiles ?? [])]) files.add(f);
  for (const [route, list] of Object.entries(appBuildManifest.pages ?? {})) {
    if (isOfflineRoute(route)) for (const f of list) files.add(f);
  }
  for (const [key, entry] of Object.entries(loadableManifest ?? {})) {
    if (/components\/editor\/page-editor$|@saas\/blocks\/seed$/.test(key)) for (const f of entry.files ?? []) files.add(f);
  }
  return [...files]
    .filter((f) => f.startsWith("static/") && (f.endsWith(".js") || f.endsWith(".css")))
    .map((f) => `/_next/${f}`)
    .sort();
}

function main() {
  const buildId = fs.readFileSync(path.join(next, "BUILD_ID"), "utf8").trim();
  const precache = precacheList({
    buildManifest: readJson("build-manifest.json"),
    appBuildManifest: readJson("app-build-manifest.json"),
    loadableManifest: readJson("react-loadable-manifest.json"),
  });
  const missing = precache.filter((url) => !fs.existsSync(path.join(assets, url)));
  if (missing.length > 0) {
    console.error(`✕ sw-manifest: ${missing.length} precache file(s) not in the built assets, e.g. ${missing[0]}`);
    process.exit(1);
  }
  const bytes = precache.reduce((n, url) => n + fs.statSync(path.join(assets, url)).size, 0);
  const body = `self.KEEPER_SW_MANIFEST = ${JSON.stringify({ buildId, precache })};\n`;
  fs.writeFileSync(path.join(assets, "sw-manifest.js"), body);
  console.log(
    `✓ sw-manifest: build ${buildId}, ${precache.length} files (${(bytes / 1024 / 1024).toFixed(1)} MB) to precache`,
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
