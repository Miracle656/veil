// Copied from frontend/wallet/lib/unfinishedTransfers.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { localStorage } from './onPhone'
/**
 * Transfers that left another chain and have not been delivered on Stellar yet
 * (docs/CCTP_DEPOSIT.md). Kept for the wallet that sent them, newest first, so
 * that leaving the screen while one crosses does not lose it.
 */
import { getNetworkName } from './network'

export type Unfinished = {
  /** CCTP's number for the chain it left. */
  domain: number
  /** The burn's transaction on that chain. */
  hash: string
}

export const isEvmHash = (text: unknown): text is string => typeof text === 'string' && /^0x[0-9a-fA-F]{64}$/.test(text)

const prefix = () => `veil_transfers:${getNetworkName()}:`

export function unfinishedTransfers(wallet: string): Unfinished[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(prefix() + wallet) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter((t): t is Unfinished => Number.isInteger(t?.domain) && isEvmHash(t?.hash))
  } catch {
    return []
  }
}

function save(wallet: string, transfers: Unfinished[]): void {
  try {
    if (transfers.length > 0) localStorage.setItem(prefix() + wallet, JSON.stringify(transfers))
    else localStorage.removeItem(prefix() + wallet)
  } catch {
    // Blocked storage. The EVM wallet still lists the transaction, to paste.
  }
}

export function forgetUnfinished(wallet: string, hash: string): void {
  save(wallet, unfinishedTransfers(wallet).filter((t) => t.hash !== hash))
}

export function keepUnfinished(wallet: string, transfer: Unfinished): void {
  save(wallet, [transfer, ...unfinishedTransfers(wallet).filter((t) => t.hash !== transfer.hash)])
}

/** Forget those of this network's wallets, when one is removed from this browser. */
export function forgetAllUnfinished(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix())) localStorage.removeItem(key)
    }
  } catch {
    // Blocked storage holds nothing to forget.
  }
}
