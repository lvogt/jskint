// The service worker: JSKINT works offline and installs as an app. It precaches the files
// of one build (the list and version are filled in by the build, see vite.config.ts) and
// answers from that cache. A new build is a new worker: it waits until the page asks it
// to take over (the user chose to reload), so a running game is never cut off.

declare const self: ServiceWorkerGlobalScope;
/** The build's files, relative to the worker (filled in by the build). */
declare const __PRECACHE__: string[];
/** A hash of the build's files (filled in by the build). */
declare const __VERSION__: string;

const CACHE = `jskint-${__VERSION__}`;
const scoped = (path: string): string => new URL(path, self.registration.scope).href;
const INDEX = scoped("./");

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(__PRECACHE__.map(scoped))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("jskint-") && key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "skip-waiting") void self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached =
        request.mode === "navigate"
          ? await cache.match(INDEX)
          : await cache.match(request, { ignoreSearch: true });
      return cached ?? fetch(request);
    })(),
  );
});

export {};
