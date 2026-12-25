// Copied from frontend/wallet/lib/rpcOptions.ts by scripts/copy-shared.mjs. Change it there, then run the script.
/**
 * The Stellar SDK refuses a plain http RPC. The mainnet proxy is one on
 * localhost, where `next dev` has no TLS, so this machine alone is let through.
 */
export const rpcOptions = (rpcUrl: string) => ({ allowHttp: rpcUrl.startsWith('http://localhost') })
