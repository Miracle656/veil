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
 * The offline page and its own files are fetched beforehand (next.config.js) and
 * need no rule either. next-pwa adds one of its own for "/".
 *
 * These functions are copied as text into public/sw.js, so they can use nothing
 * from this file. `options` must be there: next-pwa adds the offline page to it.
 */
module.exports = [
  {
    // The pages themselves, for when there is no connection. They hold no
    // balance: the page reads those itself. With a connection the server answers.
    // Never the page of a money link: what is kept can hold its whole address,
    // and the key to the money stands in that.
    urlPattern: ({ request, sameOrigin, url }) =>
      sameOrigin && request.mode === "navigate" && !/^\/(?:api\/|(?:claim|mt?)(?:\/|$))/.test(url.pathname),
    handler: "NetworkFirst",
    options: { cacheName: "pages", expiration: { maxEntries: 32 } },
  },
  {
    // The files a page is made of, kept as they are used, so that a page kept
    // above still opens after the browser has emptied its own cache. Fetching
    // them costs nothing twice: they come through that cache. They are found by
    // their whole address, which has the release in it, so a page never gets a
    // file of another release; a new worker deletes them all. One release has
    // about 230 of these files, and Home is made of 50.
    urlPattern: ({ sameOrigin, url }) =>
      sameOrigin &&
      (/^\/_next\/static\/.*\.(?:js|css|woff2)$/.test(url.pathname) ||
        (url.pathname === "/_next/image" && /^\/(?:banks|dapps|tokens)\//.test(url.searchParams.get("url")))),
    handler: "CacheFirst",
    options: { cacheName: "files", expiration: { maxEntries: 200 } },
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
