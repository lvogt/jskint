/** False in builds without PWA support (JSKINT_PWA=false, see vite.config.ts). */
declare const __JSKINT_PWA__: boolean;

/** Whether this build installs as an app and works offline. */
export const pwaSupport = __JSKINT_PWA__;

/**
 * The service worker (src/sw/sw.ts, built pages with PWA support only): offline use and
 * installing as an app. When a new version has been downloaded, `onUpdate` shows it;
 * `applyUpdate` then switches to it and reloads the page.
 */
export function registerServiceWorker(onUpdate: (applyUpdate: () => void) => void): void {
  if (!__JSKINT_PWA__ || !import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  let reloading = false;
  sw.addEventListener("controllerchange", () => {
    if (reloading) location.reload();
  });
  const offer = (waiting: ServiceWorker): void => {
    onUpdate(() => {
      if (waiting.state !== "installed") {
        location.reload(); // it took over by itself (a build without PWA support)
        return;
      }
      reloading = true;
      waiting.postMessage("skip-waiting");
    });
  };
  sw.register("./sw.js").then(
    (registration) => {
      // a new version waits only if an old one controls the page (not on the first visit)
      if (registration.waiting && sw.controller) offer(registration.waiting);
      // an installed app's window may stay open for days: look for new versions hourly
      setInterval(() => void registration.update().catch(() => undefined), 3_600_000);
      registration.addEventListener("updatefound", () => {
        const installing = registration.installing;
        installing?.addEventListener("statechange", () => {
          if (installing.state === "installed" && sw.controller) offer(installing);
        });
      });
    },
    (e: unknown) => {
      console.warn("No offline support (service worker):", e);
    },
  );
}
