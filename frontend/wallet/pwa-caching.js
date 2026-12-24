/**
 * What the service worker answers for. One rule stands above the others:
 * nothing that comes from a network is ever kept, so a balance or a price on a
 * screen is always one that was read just now.
 *
 * A request that no rule here matches is not touched by the worker at all: the
 * browser makes it, as if there were no worker. That is how Horizon, the Soroban
 * nodes, /api/* and every other address are left alone. Until December 2026
 * next-pwa's own list was used, which answers all of them. It kept their answers
 * and gave them out when the network took ten seconds, and it kept reading
 * Horizon's payment streams, which never end, after their page had closed them.
 * Those took all six connections a browser opens to one address, so every
 * balance waited ten seconds and then came from the cache.
 *
 * What the build makes (_next/static) and what is in public/ is precached, with
 * its version, and needs no rule either. next-pwa adds one of its own for "/".
 *
 * These functions are copied as text into public/sw.js, so they can use nothing
 * from this file. `options` must be there: next-pwa adds the offline page to it.
 */
module.exports = [
  {
    // The pages themselves, for when there is no connection. They hold no
    // balance: the page reads those itself. With a connection the server answers.
    urlPattern: ({ request, sameOrigin, url }) =>
      sameOrigin && request.mode === "navigate" && !url.pathname.startsWith("/api/"),
    handler: "NetworkFirst",
    options: { cacheName: "pages", expiration: { maxEntries: 32 } },
  },
  {
    urlPattern: ({ sameOrigin, url }) => sameOrigin && /^\/masquerade\/.*\.(?:jpg|json)$/i.test(url.pathname),
    handler: "CacheFirst",
    options: {
      cacheName: "veil-ians",
      // CacheFirst, because a figure's art and metadata are immutable: the
      // file at 07.jpg is figure seven forever, and a token pointing at a
      // changed image would be a different thing from the one somebody
      // bought.
      expiration: { maxEntries: 48, maxAgeSeconds: 60 * 60 * 24 * 30 },
      cacheableResponse: { statuses: [0, 200] },
    },
  },
];
