// Copied from frontend/wallet/lib/testMoney.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
import { buildFriendbotUrl, getNetwork } from './network'
import { withTimeLimit } from './txUnconfirmed'

/**
 * Friendbot takes a few seconds. After this the wallet opens without it: the
 * page that opens asks again by itself, and has a button (hooks/useTestMoney.ts).
 */
const FILL_LIMIT_MS = 12_000
/** Horizon knows a new account a moment after the ledger does. */
const LOOKS = 5
const LOOK_AGAIN_MS = 700

const lookUp = (address: string) => fetch(`${getNetwork().horizonUrl}/accounts/${address}`)

/**
 * Whether a spending account is not on testnet yet, so nothing can be tried
 * with it. False on mainnet, where that is no fault, and when Horizon does not
 * say: a wallet is called empty only when that is known.
 */
export async function isEmptyTestAccount(address: string): Promise<boolean> {
  if (getNetwork().name !== 'testnet') return false
  try {
    return (await withTimeLimit(lookUp(address), FILL_LIMIT_MS)).status === 404
  } catch {
    return false
  }
}

/**
 * On testnet, has Friendbot fill a spending account the network does not know
 * yet, so that a wallet opened there for the first time has something to use.
 * One that is there keeps what it has. Never throws, does nothing on mainnet,
 * and always ends: after FILL_LIMIT_MS whatever Friendbot and Horizon do.
 */
export async function fillTestAccount(address: string): Promise<void> {
  const friendbot = buildFriendbotUrl(address)
  if (!friendbot) return
  let late = false
  const fill = async () => {
    if ((await lookUp(address)).status !== 404 || late) return
    if (!(await fetch(friendbot)).ok) return
    for (let i = 0; i < LOOKS && !late; i++) {
      if ((await lookUp(address)).status !== 404) return
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
    }
  }
  try {
    await withTimeLimit(fill(), FILL_LIMIT_MS)
  } catch {
    // It opens empty, and says so there.
  } finally {
    late = true
  }
}
