const path = require("path");

// What Next puts behind the address of every file it made. Known once it builds.
let assetSuffix = "";

// The page a service worker shows without a connection. Its version is this
// release's, because it asks for this release's files. next-pwa would take the
// build's id, and Next gives every build with a deployment id the same one.
const offlinePage = { url: "/offline", revision: null };

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Dev only. Next serves HMR and font assets to `localhost` by default, so
  // opening the dev server on the loopback IP silently loses hot reload and the
  // page keeps retrying a blocked request. No effect on a production build.
  allowedDevOrigins: ["127.0.0.1"],
  outputFileTracingRoot: path.join(__dirname, "../../"),
  // The files app/spp/[version]/[...path] serves are read at run time, so the
  // build does not see that the route needs them. Named one by one: the package
  // holds 270 MB of circuits, more than a serverless function may weigh.
  outputFileTracingIncludes: {
    "/spp/**": [
      "node_modules/stellar-private-payments/dist/workers/{storage,prover}-worker.js",
      "node_modules/stellar-private-payments/dist/workers/{storage,prover}-worker-module.js",
      "node_modules/stellar-private-payments/dist/workers/{storage,prover}-worker-module_bg.wasm",
      "node_modules/stellar-private-payments/dist/circuits/{policy_tx_2_2_B,keyOwnership}{.r1cs,.graph.bin,_proving_key.bin}",
    ],
  },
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
  webpack: (config, { config: resolved, buildId }) => {
    assetSuffix =
      resolved.deploymentId && !resolved.supportsImmutableAssets ? `?dpl=${resolved.deploymentId}` : "";
    offlinePage.revision = resolved.deploymentId || buildId;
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
    document: offlinePage.url,
  },
  // Fetched beforehand, on a first visit: the offline page and the files it is
  // made of, no more. By default it is all of public/ and all that the build
  // makes, 4 MB of the mobile data this wallet is mostly used over. Everything
  // else is kept when a page has used it (pwa-caching.js).
  additionalManifestEntries: [offlinePage],
  chunks: ["main-app", "app/layout", "app/offline/page"],
  // Fonts for other alphabets: a page asks for them only when it meets one.
  buildExcludes: [/media\/[^/]*-s\.woff2$/],
  manifestTransforms: [
    // On Vercel a page asks for its files with the deployment's id at the end.
    // Kept without it, none is ever found. No revision: the address says which
    // version it is, and Workbox then takes the file out of the browser's own
    // cache, where the page has just put it, instead of downloading it again.
    (entries) => ({ manifest: entries.map(({ url, size }) => ({ url: url + assetSuffix, size })) }),
  ],
  runtimeCaching: require("./pwa-caching"),
  // Workbox inside sw.js. As a file of its own it is loaded in a promise, with
  // the two scripts below, and a browser does not notice when one of them fails.
  // A line that dropped just then left a worker that did nothing, until the next
  // release. Now sw.js fails as a whole, and Home sets it up again next time.
  inlineWorkboxRuntime: true,
  // Deletes what earlier workers kept, as soon as this one takes over.
  importScripts: ["/forget-old-caches.js"],
});

module.exports = withPWA(nextConfig);
