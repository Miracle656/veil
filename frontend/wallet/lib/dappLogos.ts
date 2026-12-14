/**
 * Logos for the shared dApp list (`@veil/dapps`), keyed by entry id. Web only.
 *
 * The list's own `icon` field points at each site's favicon.ico, which the
 * mobile app loads from the site itself. The web wallet serves its own 128px
 * copies from /public/dapps instead: a favicon is 16 to 32px and blurs at card
 * size, and loading the page should not tell eight other servers that someone
 * is looking at it. An entry missing here falls back to its initial.
 *
 * Each file is the site's own published icon (its app manifest, touch icon or
 * public repository), re-encoded to a 128px PNG.
 */
export const DAPP_LOGOS: Readonly<Record<string, string>> = {
  soroswap: '/dapps/soroswap.png',
  stellarterm: '/dapps/stellarterm.png',
  stellarx: '/dapps/stellarx.png',
  lobstr: '/dapps/lobstr.png',
  aqua: '/dapps/aqua.png',
  allbridge: '/dapps/allbridge.png',
  'stellar-laboratory': '/dapps/stellar-laboratory.png',
  'stellar-quest': '/dapps/stellar-quest.png',
}

export function dappLogo(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(DAPP_LOGOS, id) ? DAPP_LOGOS[id] : null
}
