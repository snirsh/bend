// Precache service worker. The build fills in VERSION and ASSETS (see vite.config.ts).
const VERSION = "__VERSION__";
const ASSETS = __ASSETS__;
const CACHE = `bend-${VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      // Keep the previous build's cache one more version: a page opened on it may still
      // lazy-load its movement loop from there. Caches list in creation order.
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("bend-") && k !== CACHE)
            .slice(0, -1)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // The API is live data: never answer it from the cache or let a stale build's worker touch it.
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return;
  const key = request.mode === "navigate" ? "/index.html" : request;
  const options = { ignoreSearch: true, ignoreVary: true };
  // This build's cache first: the kept previous cache also holds an /index.html, and caches.match would answer with it.
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(key, options))
      .then((hit) => hit ?? caches.match(key, options))
      .then((hit) => hit ?? fetch(request)),
  );
});
