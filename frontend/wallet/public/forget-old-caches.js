/**
 * Part of the service worker (importScripts in next.config.js). When a new
 * worker takes over it deletes what the ones before it kept: old answers of
 * Horizon and of the API, and pages whose files are gone with their version.
 * The new worker's precache stays, and so do the Veil-ians, which never change.
 * The empty cache at the end tells a page that the old worker is gone
 * (lib/oldWorker.ts).
 */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !name.startsWith("workbox-precache") && name !== "veil-ians")
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => caches.open("veil-worker-2")),
  );
});
