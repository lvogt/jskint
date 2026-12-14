// The service worker of a build without PWA support (JSKINT_PWA=false, see vite.config.ts).
// Browsers that still run the worker of an earlier PWA build find this one when they look
// for an update: it removes that build's caches and itself, so the page comes from the web
// server again on the next load.

declare const self: ServiceWorkerGlobalScope;

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("jskint-")) await caches.delete(key);
      }
      await self.registration.unregister();
    })(),
  );
});

export {};
