const path = require("path");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Dev only. Next serves HMR and font assets to `localhost` by default, so
  // opening the dev server on the loopback IP silently loses hot reload and the
  // page keeps retrying a blocked request. No effect on a production build.
  allowedDevOrigins: ["127.0.0.1"],
  outputFileTracingRoot: path.join(__dirname, "../../"),
  // Vercel auto-populates VERCEL_GIT_COMMIT_SHA, but it isn't prefixed
  // NEXT_PUBLIC_ so it never reaches the client bundle on its own. Re-expose it
  // under a NEXT_PUBLIC_ name so the About screen can show which build is
  // running; 'dev' covers local builds where no commit env var is set.
  env: {
    NEXT_PUBLIC_COMMIT_SHA:
      process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_PUBLIC_COMMIT_SHA || "dev",
  },
  experimental: {
    // Allow imports from outside the Next.js project root (e.g. ../../sdk/src)
    externalDir: true,
  },
  async headers() {
    // Baseline security headers on every route. The wallet CSP is generated in
    // middleware so Next's inline scripts receive a per-request nonce.
    const securityHeaders = [
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      {
        key: "Permissions-Policy",
        value:
          "camera=(self), microphone=(), geolocation=(), payment=(), " +
          "publickey-credentials-get=(self), publickey-credentials-create=(self)",
      },
    ];

    // iOS refuses an apple-app-site-association file that is not served as
    // JSON, and the file has no extension so Next cannot infer the type.
    // Android is stricter still: assetlinks.json must be reachable over HTTPS
    // with no redirect. Both files live in public/.well-known/.
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      // Issuer logos (possibly SVG) served from the wallet origin must never
      // run script if opened directly, so this replaces the page CSP above.
      {
        source: '/api/issuer-logo',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
          },
        ],
      },
      {
        source: "/.well-known/apple-app-site-association",
        headers: [{ key: "Content-Type", value: "application/json" }],
      },
      {
        source: "/.well-known/assetlinks.json",
        headers: [{ key: "Content-Type", value: "application/json" }],
      },
    ];
  },
  webpack: (config, { config: resolved }) => {
    // Vercel gives every deployment an id, and next/font puts it into its styles
    // and into the class names it makes from them. Webpack's cache does not know
    // that. The page and the styles came out of caches of different ages, asked
    // for different names, and every text on the live site fell back to Times
    // (23 December 2026). So a cache is only for the deployment that made it.
    if (resolved.deploymentId && config.cache?.version) {
      config.cache.version += `|${resolved.deploymentId}`;
    }
    // When webpack compiles SDK source files from ../../sdk/src/, it resolves
    // node_modules going up from that directory and misses the wallet's
    // node_modules. Prepend wallet's node_modules so imports like
    // @stellar/stellar-sdk resolve correctly regardless of the importer's path.
    config.resolve.modules = [
      path.resolve(__dirname, "node_modules"),
      ...config.resolve.modules,
    ];
    // The line above makes every import look in the wallet's node_modules
    // first, which is wrong for a package that ships its own, newer copy of a
    // dependency. @noble/post-quantum (ML-DSA-65, the v2 wallet) needs
    // @noble/hashes 2.x; given the wallet's 1.x its signing throws. Inside that
    // package, resolve the ordinary way: nearest node_modules first.
    config.module.rules.push({
      test: /[\\/]node_modules[\\/]@noble[\\/]post-quantum[\\/]/,
      resolve: { modules: ["node_modules"] },
    });
    // The agent package (packages/agent) is ESM TypeScript that imports its own
    // modules as './network.js' — the extension TypeScript emits. When webpack
    // compiles that source directly, those files only exist as .ts; try .ts first.
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
};

const withPWA = require("next-pwa")({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  register: true,
  skipWaiting: true,
  fallbacks: {
    document: "/offline",
  },
  // Everything in public/ is precached on install by default, which for the
  // Veil-ians art is 7 MB of JPEGs downloaded by every visitor whether or not
  // they ever open the collection — on the mobile data this wallet is mostly
  // used over, that is the install, not a detail of it.
  //
  // They are still cached, just on demand: the runtime rule below keeps a
  // capped number of them after they have actually been looked at.
  publicExcludes: ["!masquerade/**/*"],
  runtimeCaching: [
    // Whether Veil delivers, and to whom, is asked before money is sent, so it
    // is always the server's answer now, never one kept from before. First,
    // because the first rule that matches decides.
    // `options` must be there: next-pwa adds the offline page's plugin to it.
    { urlPattern: /\/api\/cctp\//, handler: "NetworkOnly", options: {} },
    ...require("next-pwa/cache"),
    {
      urlPattern: /\/masquerade\/.*\.(?:jpg|json)$/i,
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
  ],
});

module.exports = withPWA(nextConfig);
