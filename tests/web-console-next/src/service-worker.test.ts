import { readFileSync } from "node:fs";
import * as vm from "node:vm";

// keeper-offline KN-2: the service worker's request classifier. The shipped
// file (apps/web-console-next/public/sw.js, plain JavaScript) is evaluated
// with a stand-in `self`; without `caches` it registers no handlers and only
// exposes its pure functions.

interface Route {
  kind: "network" | "static" | "navigation" | "asset";
  shape?: string;
}
interface SwApi {
  classifyRequest(request: FakeRequest, origin: string): Route;
  navigationShape(pathname: string): string | null;
  pageKey(url: string): string;
  isThisBuild(html: string, buildId: string): boolean;
  isCacheableResponse(response: { ok: boolean; status: number; type: string; redirected: boolean }): boolean;
  cacheNames: { static: string; pages: string };
}
interface FakeRequest {
  url: string;
  method: string;
  mode: string;
  headers: { get(name: string): string | null };
}

const SOURCE = readFileSync(new URL("../../../apps/web-console-next/public/sw.js", import.meta.url), "utf8");

function loadWorker(manifest: unknown | null): SwApi {
  const self: Record<string, unknown> = { location: { origin: APP } };
  const importScripts = (url: string) => {
    expect(url).toBe("/sw-manifest.js");
    if (manifest === null) throw new Error("NetworkError: not found");
    self.KEEPER_SW_MANIFEST = manifest;
  };
  vm.runInNewContext(SOURCE, { self, importScripts, URL, setTimeout, clearTimeout });
  return self.KEEPER_SW as SwApi;
}

const APP = "https://keeper-web-console-next-stage.cookpool.workers.dev";
const API = "https://keeper-api-edge-stage.cookpool.workers.dev";

function req(url: string, init: { method?: string; mode?: string; headers?: Record<string, string> } = {}): FakeRequest {
  const headers = new Map(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    url,
    method: init.method ?? "GET",
    mode: init.mode ?? "cors",
    headers: { get: (name) => headers.get(name.toLowerCase()) ?? null },
  };
}

const sw = loadWorker({ buildId: "BUILD123", precache: ["/_next/static/chunks/main-app-abc.js"] });

describe("the service worker's classifier", () => {
  it("never caches the edge API, whatever the request", () => {
    for (const r of [
      req(`${API}/v1/organizations/org_1/pages/pg_1/doc`),
      req(`${API}/v1/organizations/org_1/pages/pg_1/doc`, { headers: { Authorization: "Bearer t" } }),
      req(`${API}/v1/organizations`, { mode: "navigate" }),
      req(`${API}/_next/static/chunks/x.js`),
      req(`${API}/v1/organizations/org_1/pages`, { method: "POST" }),
    ]) {
      expect(sw.classifyRequest(r, APP)).toEqual({ kind: "network" });
    }
  });

  it("never caches a request that carries Authorization, even on the app's origin", () => {
    expect(
      sw.classifyRequest(req(`${APP}/_next/static/chunks/a.js`, { headers: { authorization: "Bearer t" } }), APP),
    ).toEqual({ kind: "network" });
    expect(
      sw.classifyRequest(req(`${APP}/w/acme/home`, { mode: "navigate", headers: { Authorization: "x" } }), APP),
    ).toEqual({ kind: "network" });
  });

  it("leaves anything but GET alone", () => {
    expect(sw.classifyRequest(req(`${APP}/w/acme/home`, { method: "POST", mode: "navigate" }), APP)).toEqual({
      kind: "network",
    });
  });

  it("caches the build's static chunks first", () => {
    expect(sw.classifyRequest(req(`${APP}/_next/static/chunks/main-app-abc.js`), APP)).toEqual({ kind: "static" });
    expect(sw.classifyRequest(req(`${APP}/_next/static/css/1.css`), APP)).toEqual({ kind: "static" });
  });

  it("answers app navigations from the page cache, by shape", () => {
    const nav = (path: string) => sw.classifyRequest(req(`${APP}${path}`, { mode: "navigate" }), APP);
    expect(nav("/w/acme/p/pg_0123")).toEqual({ kind: "navigation", shape: "page" });
    expect(nav("/w/acme/p/pg_0123?settings=account")).toEqual({ kind: "navigation", shape: "page" });
    expect(nav("/w/acme/home")).toEqual({ kind: "navigation", shape: "home" });
    expect(nav("/w/acme")).toEqual({ kind: "navigation", shape: "app" });
    expect(nav("/")).toEqual({ kind: "navigation", shape: "app" });
    expect(nav("/login")).toEqual({ kind: "navigation", shape: "app" });
    expect(nav("/welcome")).toEqual({ kind: "navigation", shape: "app" });
    // The desktop app's quick note (KN-6) opens offline too.
    expect(nav("/quick-note")).toEqual({ kind: "navigation", shape: "app" });
  });

  it("leaves sign-in callbacks, invitations and other addresses to the network", () => {
    const nav = (path: string) => sw.classifyRequest(req(`${APP}${path}`, { mode: "navigate" }), APP);
    expect(nav("/auth/callback?code=abc")).toEqual({ kind: "network" });
    expect(nav("/invite/0123")).toEqual({ kind: "network" });
    expect(nav("/connect")).toEqual({ kind: "network" });
    expect(nav("/clipper/connect")).toEqual({ kind: "network" });
    expect(nav("/signup")).toEqual({ kind: "network" });
    expect(nav("/w/acme/p/pg_1/extra")).toEqual({ kind: "network" });
  });

  it("leaves React Server Component fetches to the network", () => {
    expect(sw.classifyRequest(req(`${APP}/w/acme/p/pg_1`, { headers: { RSC: "1" } }), APP)).toEqual({
      kind: "network",
    });
    expect(sw.classifyRequest(req(`${APP}/w/acme/p/pg_1?_rsc=abc`), APP)).toEqual({ kind: "network" });
    expect(
      sw.classifyRequest(req(`${APP}/w/acme/home`, { headers: { "Next-Router-Prefetch": "1" } }), APP),
    ).toEqual({ kind: "network" });
  });

  it("revalidates the icon and the manifest; nothing else on the origin", () => {
    expect(sw.classifyRequest(req(`${APP}/icon.svg`), APP)).toEqual({ kind: "asset" });
    expect(sw.classifyRequest(req(`${APP}/manifest.webmanifest`), APP)).toEqual({ kind: "asset" });
    expect(sw.classifyRequest(req(`${APP}/sw.js`), APP)).toEqual({ kind: "network" });
    expect(sw.classifyRequest(req(`${APP}/api/anything`), APP)).toEqual({ kind: "network" });
  });
});

describe("the service worker's caches", () => {
  it("names its caches by build, so a new build's worker drops the old ones", () => {
    expect(sw.cacheNames).toEqual({ static: "keeper-static-BUILD123", pages: "keeper-pages-BUILD123" });
    expect(loadWorker(null).cacheNames).toEqual({ static: "keeper-static-dev", pages: "keeper-pages-dev" });
  });

  it("stores a document under its address without the query", () => {
    expect(sw.pageKey(`${APP}/w/acme/p/pg_1?settings=account`)).toBe(`${APP}/w/acme/p/pg_1`);
    expect(sw.pageKey(`${APP}/w/acme/home/`)).toBe(`${APP}/w/acme/home`);
    expect(sw.pageKey(`${APP}/`)).toBe(`${APP}/`);
  });

  it("stores only this build's documents, and only plain 200s", () => {
    expect(sw.isThisBuild('…0:{\\"P\\":null,\\"b\\":\\"BUILD123\\"…', "BUILD123")).toBe(true);
    expect(sw.isThisBuild('…\\"b\\":\\"OTHER\\"…', "BUILD123")).toBe(false);
    const ok = { ok: true, status: 200, type: "basic", redirected: false };
    expect(sw.isCacheableResponse(ok)).toBe(true);
    expect(sw.isCacheableResponse({ ...ok, redirected: true })).toBe(false);
    expect(sw.isCacheableResponse({ ...ok, type: "opaqueredirect", ok: false, status: 0 })).toBe(false);
    expect(sw.isCacheableResponse({ ...ok, ok: false, status: 404 })).toBe(false);
  });

  it("matches shapes as the fallback expects", () => {
    expect(sw.navigationShape("/w/a/p/b")).toBe("page");
    expect(sw.navigationShape("/w/a/home")).toBe("home");
    expect(sw.navigationShape("/w/a/p")).toBeNull();
  });
});
