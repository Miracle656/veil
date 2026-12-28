/** Money that turned up at a spending address this browser used before (lib/oldKeys.ts), and bringing it to the one in use. */
import { Horizon, Operation, TransactionBuilder } from '@stellar/stellar-sdk'

import { inclusionFee } from './fees'
import { isHorizonNotFound } from './horizonError'
import { NETWORKS, getNetwork, getNetworkName, type VeilNetworkName } from './network'
import { oldKeys } from './oldKeys'
import { requirePasskey } from './passkeyAuth'
import { submitClassic } from './submitClassic'
import { LOOK_LIMIT_MS, withTimeLimit } from './txUnconfirmed'
import { applyTxDeadline } from './txValidity'
import { formatUnits, parseUnits } from './yield/units'

export interface OldMoney {
  network: VeilNetworkName
  /** The old account, G…. */
  address: string
  /** All of its XLM, as Horizon says it. */
  xlm: string
}

const horizonOf = (network: VeilNetworkName) => new Horizon.Server(NETWORKS[network].horizonUrl)

async function accountOf(server: Horizon.Server, address: string): Promise<Horizon.AccountResponse | null> {
  try {
    return await withTimeLimit(server.loadAccount(address), LOOK_LIMIT_MS)
  } catch (error) {
    if (isHorizonNotFound(error)) return null
    throw error
  }
}

const nativeOf = (account: Horizon.AccountResponse) => account.balances.find((b) => b.asset_type === 'native')?.balance ?? '0'

/** The old accounts that are on Stellar by now, other than `inUse`. One that could not be read is asked about the next time. */
export async function moneyAtOldAddresses(inUse: string | null, network: VeilNetworkName = getNetworkName()): Promise<OldMoney[]> {
  const old = oldKeys(network).map((key) => key.publicKey()).filter((address) => address !== inUse)
  if (old.length === 0) return []
  const server = horizonOf(network)
  const found = await Promise.all(old.map(async (address) => {
    const account = await accountOf(server, address).catch(() => null)
    return account ? [{ network, address, xlm: nativeOf(account) }] : []
  }))
  return found.flat()
}

/**
 * Brings all of an old account over to `to` and closes it, in one transaction, with the
 * person's passkey. Opens `to` first when it is not on Stellar yet. The key stays: somebody
 * may still pay the old address. Gives the hash; throws in words when nothing was moved.
 */
export async function bringOver({ network, address }: OldMoney, to: string): Promise<string> {
  const net = getNetwork()
  const key = oldKeys(network).find((one) => one.publicKey() === address)
  if (!key || net.name !== network) throw new Error('The key of that address is not in this browser. Nothing was moved.')
  await requirePasskey()
  const server = horizonOf(network)
  const account = await accountOf(server, address)
  if (!account) throw new Error('There is nothing at that address any more.')
  const builder = new TransactionBuilder(account, { fee: inclusionFee(), networkPassphrase: net.networkPassphrase })
  if (!(await accountOf(server, to))) {
    // What stays behind for a moment is what Stellar keeps in every account, 1 XLM. The merge brings that too.
    const opens = (parseUnits(nativeOf(account)) ?? 0n) - 10_000_000n - 2n * BigInt(inclusionFee())
    if (opens < 10_000_000n) throw new Error(`There is too little to open your spending account with: that takes a little more than 2 XLM, and there is ${formatUnits(parseUnits(nativeOf(account)) ?? 0n)} XLM. Nothing was moved.`)
    builder.addOperation(Operation.createAccount({ destination: to, startingBalance: formatUnits(opens) }))
  }
  for (const line of account.balances) {
    if (line.asset_type === 'native') continue
    // It was never in use, so it holds XLM alone. Anything else stays where it is, with its key.
    const what = 'asset_code' in line ? line.asset_code : 'a pool share'
    throw new Error(`That address also holds ${what}, which cannot be brought over here. Nothing was moved.`)
  }
  builder.addOperation(Operation.accountMerge({ destination: to }))
  await applyTxDeadline(builder, server)
  const tx = builder.build()
  tx.sign(key)
  return submitClassic(server, tx)
}
