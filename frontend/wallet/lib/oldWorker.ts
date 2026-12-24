/**
 * Lets go of the service worker that Veil had until December 2026.
 *
 * It answered for every address and gave out old balances as if they were new
 * (pwa-caching.js says how). A new worker cannot simply take its place: the old
 * one is still reading payment streams that never end, and a browser lets it
 * finish first. In Chromium that took two minutes, and it may take five. All that
 * time it would go on answering for Horizon.
 *
 * So a page that finds itself under the old worker takes it off, deletes what
 * it kept and loads once more, now without it. Home then sets up the new one.
 * This runs in <head>, before anything of the page does, so nothing is lost by
 * loading again. It cannot go round: after it, no worker is in charge.
 */

/** Caches that only the old worker made. */
export const OLD_WORKER_CACHES = ['cross-origin', 'others', 'apis']

export const OLD_WORKER_BOOT_SCRIPT =
  `(function(){try{var s=navigator.serviceWorker;if(!s||!s.controller||!navigator.onLine||!window.caches)return;` +
  `caches.keys().then(function(k){k=k.filter(function(n){return ${JSON.stringify(OLD_WORKER_CACHES)}.indexOf(n)>=0});if(!k.length)return;` +
  `return s.getRegistration().then(function(r){return r&&r.unregister()}).then(function(off){if(!off)return;` +
  `return Promise.all(k.map(function(n){return caches.delete(n)})).then(function(){location.reload()})})}).catch(function(){})}catch(e){}})();`
