/**
 * The `stellar-private-payments` release the wallet runs, as pinned in
 * package.json. In a file of its own so that the server route which serves the
 * SDK's files does not import the wallet's client code with it.
 *
 * It is part of the URL the wallet serves that release's workers
 * and circuits from: they are cached as immutable, so two releases must never
 * share a URL.
 */
export const SPP_SDK_VERSION = '0.5.0'
