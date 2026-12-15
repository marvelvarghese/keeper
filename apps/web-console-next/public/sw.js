/* Keeper's service worker (keeper-offline KN-2, design §6).
 *
 * Plain JavaScript, no build step. The build writes /sw-manifest.js next to
 * it (scripts/sw-manifest.mjs, after the OpenNext build): this build's id and
 * the static chunks to precache. A new deploy changes that file, so the
 * browser installs a new worker; the new worker waits and takes over on the
 * next load, or at once when the app's "A new version … is ready" toast posts
 * SKIP_WAITING (KN-5, src/lib/sw-update.ts).
 *
 * What it does with a request (`classifyRequest`, tested in
 * tests/web-console-next/src/service-worker.test.ts):
 *
 *   static      /_next/static/**: content-hashed and immutable, so cache
 *               first; precached at install, the rest kept as fetched
 *   navigation  an app address (/, /login, /welcome, /w/**): stale while
 *               revalidate from this build's page cache; with nothing cached
 *               for the address, the cached document of another address of
 *               the same shape (a page for a page, a Home for a Home: the app
 *               reads its ids from the address, risk KN-B), then /offline.html
 *   asset       /icon.svg, /manifest.webmanifest, /icons/*.png (KN-5):
 *               stale while revalidate
 *   network     everything else, untouched: any other origin (the edge API
 *               above all), any request with an Authorization header, any
 *               method but GET, React Server Component fetches
 *
 * It never stores an answer from the API: offline data comes only from
 * IndexedDB, so the worker never holds a response that belonged to someone.
 * The documents it stores are the app's HTML, which holds no one's data (the
 * app renders on the client with a bearer token from localStorage).
 *
 * Caches are named by build (`keeper-static-<build>`, `keeper-pages-<build>`)
 * and a navigation is stored only if its HTML names this build, so a cached
 * document never asks for chunks this worker does not have. Activation
 * deletes every other `keeper-` cache.
 */

/* eslint-disable no-restricted-globals */

var MANIFEST = { buildId: "dev", precache: [] };
try {
  importScripts("/sw-manifest.js");
  if (self.KEEPER_SW_MANIFEST && typeof self.KEEPER_SW_MANIFEST.buildId === "string") {
    MANIFEST = self.KEEPER_SW_MANIFEST;
  }
} catch (e) {
  // No manifest (`next start`, a dev box): runtime caching only.
}

var CACHE_PREFIX = "keeper-";
var STATIC_CACHE = CACHE_PREFIX + "static-" + MANIFEST.buildId;
var PAGES_CACHE = CACHE_PREFIX + "pages-" + MANIFEST.buildId;
var OFFLINE_URL = "/offline.html";
/**
 * Documents fetched at install so every shape has one before any is visited;
 * `/` is the installed app's start_url (KN-5) and `/quick-note` the desktop
 * app's quick note (KN-6): both must open offline the first time.
 */
var SHELL_URLS = ["/", "/w/_/home", "/w/_/p/_", "/quick-note"];
/** The installed app's icons (KN-5, src/lib/web-manifest.ts) are precached with the manifest. */
var ICON_URLS = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/maskable-512.png",
  "/icons/apple-touch-icon.png",
];
var ASSET_URLS = ["/icon.svg", "/manifest.webmanifest", OFFLINE_URL].concat(ICON_URLS);
/** How long a navigation with nothing cached waits for the network. */
var NAVIGATION_TIMEOUT_MS = 8000;

/** The shape of an app address, for the fallback: "page", "home", "app" or null. */
function navigationShape(pathname) {
  if (/^\/w\/[^/]+\/p\/[^/]+\/?$/.test(pathname)) return "page";
  if (/^\/w\/[^/]+\/home\/?$/.test(pathname)) return "home";
  if (/^\/w\/[^/]+\/?$/.test(pathname)) return "app";
  if (pathname === "/" || pathname === "/login" || pathname === "/welcome" || pathname === "/quick-note") return "app";
  return null;
}

/**
 * How one request is handled. `request` needs `url`, `method`, `mode` and
 * `headers.get`; `origin` is the worker's own. Pure, for the tests.
 */
function classifyRequest(request, origin) {
  if (request.method !== "GET") return { kind: "network" };
  var url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return { kind: "network" };
  }
  // Another origin: the edge API (keeper-api-edge-<env>.<sub>.workers.dev),
  // fonts, anything. Never cached.
  if (url.origin !== origin) return { kind: "network" };
  var headers = request.headers;
  if (headers && headers.get("authorization")) return { kind: "network" };
  // App Router data fetches: offline they fail and Next falls back to a full
  // navigation, which is handled below.
  if ((headers && (headers.get("rsc") || headers.get("next-router-prefetch"))) || url.searchParams.has("_rsc")) {
    return { kind: "network" };
  }
  if (url.pathname.indexOf("/_next/static/") === 0) return { kind: "static" };
  if (request.mode === "navigate") {
    var shape = navigationShape(url.pathname);
    return shape ? { kind: "navigation", shape: shape } : { kind: "network" };
  }
  if (ASSET_URLS.indexOf(url.pathname) >= 0) return { kind: "asset" };
  return { kind: "network" };
}

/** The key a document is stored under: the address without its query. */
function pageKey(url) {
  var u = new URL(url);
  return u.origin + (u.pathname.replace(/\/+$/, "") || "/");
}

/** Whether an HTML response belongs to this build (Next writes the build id into its payload). */
function isThisBuild(html, buildId) {
  return typeof html === "string" && html.indexOf(buildId) >= 0;
}

function isCacheableResponse(response) {
  return !!response && response.ok && response.status === 200 && response.type === "basic" && !response.redirected;
}

// --- handlers ------------------------------------------------------------------

function storeDocument(cache, key, response) {
  if (!isCacheableResponse(response)) return Promise.resolve();
  var type = response.headers.get("content-type") || "";
  if (type.indexOf("text/html") !== 0) return Promise.resolve();
  // `response` is the caller's to give away: its body is read here and a
  // copy of it is stored.
  var headers = response.headers;
  return response
    .text()
    .then(function (html) {
      if (!isThisBuild(html, MANIFEST.buildId) && MANIFEST.buildId !== "dev") return undefined;
      return cache.put(key, new Response(html, { status: 200, headers: headers }));
    })
    .catch(function () {});
}

function sameShape(cache, shape, wanted) {
  return cache.keys().then(function (requests) {
    var fallback = null;
    var workspace = (/^\/w\/([^/]+)/.exec(new URL(wanted).pathname) || [])[1];
    for (var i = 0; i < requests.length; i++) {
      var path = new URL(requests[i].url).pathname;
      if (navigationShape(path) !== shape || shape === "app") continue;
      // Prefer a document of the same workspace; any of the shape will do.
      if (workspace && path.indexOf("/w/" + workspace + "/") === 0) return cache.match(requests[i], { ignoreVary: true });
      if (!fallback) fallback = requests[i];
    }
    return fallback ? cache.match(fallback, { ignoreVary: true }) : undefined;
  });
}

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () {
      reject(new Error("timeout"));
    }, ms);
    promise.then(
      function (v) {
        clearTimeout(t);
        resolve(v);
      },
      function (e) {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

function handleNavigation(event, shape) {
  var key = pageKey(event.request.url);
  return caches.open(PAGES_CACHE).then(function (cache) {
    var network = fetch(event.request).then(function (response) {
      event.waitUntil(storeDocument(cache, key, response.clone()));
      return response;
    });
    return cache.match(key, { ignoreVary: true, ignoreSearch: true }).then(function (cached) {
      if (cached) {
        // Stale while revalidate: this build's document now, a fresh one stored for next time.
        event.waitUntil(network.catch(function () {}));
        return cached;
      }
      return withTimeout(network, NAVIGATION_TIMEOUT_MS).catch(function () {
        return sameShape(cache, shape, event.request.url).then(function (other) {
          if (other) return other;
          return caches.open(STATIC_CACHE).then(function (s) {
            return s.match(OFFLINE_URL).then(function (offline) {
              return offline || Response.error();
            });
          });
        });
      });
    });
  });
}

function handleStatic(event) {
  return caches.open(STATIC_CACHE).then(function (cache) {
    return cache.match(event.request).then(function (cached) {
      if (cached) return cached;
      return fetch(event.request).then(function (response) {
        if (isCacheableResponse(response)) event.waitUntil(cache.put(event.request, response.clone()));
        return response;
      });
    });
  });
}

function handleAsset(event) {
  return caches.open(STATIC_CACHE).then(function (cache) {
    return cache.match(event.request, { ignoreSearch: true }).then(function (cached) {
      var network = fetch(event.request).then(function (response) {
        if (isCacheableResponse(response)) event.waitUntil(cache.put(event.request, response.clone()));
        return response;
      });
      if (cached) {
        event.waitUntil(network.catch(function () {}));
        return cached;
      }
      return network;
    });
  });
}

// --- lifecycle -----------------------------------------------------------------

function precache() {
  return caches.open(STATIC_CACHE).then(function (cache) {
    // The chunks must all be there, or the install fails and is tried again.
    return cache.addAll(MANIFEST.precache.concat(ASSET_URLS)).then(function () {
      return caches.open(PAGES_CACHE).then(function (pages) {
        // The shells are best effort: a page of each shape for the fallback.
        return Promise.all(
          SHELL_URLS.map(function (url) {
            return fetch(url, { credentials: "omit" })
              .then(function (response) {
                return storeDocument(pages, pageKey(new URL(url, self.location.origin).href), response);
              })
              .catch(function () {});
          }),
        );
      });
    });
  });
}

if (typeof self.addEventListener === "function" && typeof caches !== "undefined") {
  self.addEventListener("install", function (event) {
    event.waitUntil(precache());
  });

  self.addEventListener("activate", function (event) {
    event.waitUntil(
      caches.keys().then(function (names) {
        return Promise.all(
          names
            .filter(function (n) {
              return n.indexOf(CACHE_PREFIX) === 0 && n !== STATIC_CACHE && n !== PAGES_CACHE;
            })
            .map(function (n) {
              return caches.delete(n);
            }),
        );
      }),
    );
  });

  self.addEventListener("message", function (event) {
    if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
  });

  self.addEventListener("fetch", function (event) {
    var route = classifyRequest(event.request, self.location.origin);
    if (route.kind === "static") event.respondWith(handleStatic(event));
    else if (route.kind === "navigation") event.respondWith(handleNavigation(event, route.shape));
    else if (route.kind === "asset") event.respondWith(handleAsset(event));
    // "network": not intercepted at all.
  });
}

// For the tests (they evaluate this file with a stand-in `self`).
self.KEEPER_SW = {
  classifyRequest: classifyRequest,
  navigationShape: navigationShape,
  pageKey: pageKey,
  isThisBuild: isThisBuild,
  isCacheableResponse: isCacheableResponse,
  cacheNames: { static: STATIC_CACHE, pages: PAGES_CACHE },
  assetUrls: ASSET_URLS,
  shellUrls: SHELL_URLS,
};
