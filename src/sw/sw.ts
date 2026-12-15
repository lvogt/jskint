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
/** The addresses of the app's page (with any query); other pages of the site are not the app. */
const APP_PAGES = new Set([INDEX, scoped("./index.html")]);

const opensApp = (url: string): boolean => {
  const { origin, pathname } = new URL(url);
  return APP_PAGES.has(origin + pathname);
};

self.addEventListener("install", (event) => {
  // past the HTTP cache: a page cached by it could name assets the new build no longer has
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(__PRECACHE__.map((path) => new Request(scoped(path), { cache: "reload" }))),
      ),
  );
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
      // A navigation to the app gets the cached page; one to another file of the build (e.g.
      // a license text) gets that file, and one to anything else goes to the network.
      const cached =
        request.mode === "navigate" && opensApp(request.url)
          ? await cache.match(INDEX)
          : await cache.match(request, { ignoreSearch: true });
      return cached ?? fetch(request);
    })(),
  );
});

export {};
