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

/** Caches that only the old worker made. For some seconds after it is off, it can still make one again. */
export const OLD_WORKER_CACHES = ['cross-origin', 'others', 'apis']

/** An empty cache that the new worker makes as it takes over (public/forget-old-caches.js). The old one cannot be in charge after that. */
export const NEW_WORKER_MARK = 'veil-worker-2'

export const OLD_WORKER_BOOT_SCRIPT =
  `(function(){try{var s=navigator.serviceWorker;if(!s||!s.controller||!navigator.onLine||!window.caches)return;` +
  `caches.keys().then(function(k){var old=k.filter(function(n){return ${JSON.stringify(OLD_WORKER_CACHES)}.indexOf(n)>=0});if(!old.length)return;` +
  `var drop=function(){return Promise.all(old.map(function(n){return caches.delete(n)}))};` +
  `if(k.indexOf('${NEW_WORKER_MARK}')>=0)return drop();` +
  `return s.getRegistration().then(function(r){return r&&r.unregister()}).then(function(off){` +
  `if(off)return drop().then(function(){location.reload()})})}).catch(function(){})}catch(e){}})();`
