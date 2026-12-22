import {
  Horizon,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
  rpc as SorobanRpc,
  StrKey,
} from '@stellar/stellar-sdk'
import { HORIZON_URL, NETWORK, NETWORK_PASSPHRASE, SOROBAN_RPC_URL, type StellarNetwork } from './network.js'
import { ALL_REGISTERED_ASSETS, registeredAsset } from './assets.js'

// Network and endpoints come from one place (network.ts). Deciding them here
// separately is how mainnet signing ended up paired with testnet Horizon.
const networkPassphrase = NETWORK_PASSPHRASE

const horizon = new Horizon.Server(HORIZON_URL)

function parseAsset(assetStr: string, network: StellarNetwork = NETWORK): Asset {
  if (assetStr === 'XLM' || assetStr === 'native') return Asset.native()
  if (!assetStr.includes(':')) {
    const reg = registeredAsset(assetStr, network)
    if (reg) return new Asset(reg.code, reg.issuer)
    throw new Error(`Asset "${assetStr}" must be "CODE:ISSUER" or "XLM"`)
  }
  const [code, issuer] = assetStr.split(':')
  if (!issuer) throw new Error(`Asset "${assetStr}" must be "CODE:ISSUER" or "XLM"`)
  return new Asset(code, issuer)
}

export interface SwapInput {
  from_asset: string
  to_asset: string
  amount: number
  min_received?: number
  wallet_address: string
}

export interface PaymentInput {
  to_address: string
  asset: string
  amount: number
  wallet_address: string
  memo?: string
  network?: StellarNetwork
}

/**
 * Builds a path payment transaction (swap via SDEX best path).
 * Returns unsigned XDR — user must sign with passkey before submission.
 *
 * Discovers the best path via Horizon's strictSendPaths endpoint before
 * building the operation. Without this, an empty `path: []` forces a direct
 * conversion only — which fails with op_too_few_offers when no direct
 * orderbook offer between source and dest exists (common on thin testnet
 * pairs where the only route is via an intermediate asset).
 */
export async function buildSwap(input: SwapInput): Promise<string> {
  const account = await horizon.loadAccount(input.wallet_address)
  const sendAsset = parseAsset(input.from_asset)
  const destAsset = parseAsset(input.to_asset)
  const sendAmount = input.amount.toFixed(7)

  // Discover best path. Use the returned destination_amount to compute a
  // sensible destMin (apply 0.5% slippage default, or honour the caller's
  // explicit min_received).
  const pathsResult = await horizon
    .strictSendPaths(sendAsset, sendAmount, [destAsset])
    .call()

  if (pathsResult.records.length === 0) {
    throw new Error(
      `No swap path from ${input.from_asset} to ${input.to_asset} for amount ${sendAmount}. Try a different amount or asset.`,
    )
  }

  const bestPath = pathsResult.records[0]
  const intermediatePath = bestPath.path.map((p: any) =>
    p.asset_type === 'native' || !p.asset_code
      ? Asset.native()
      : new Asset(p.asset_code, p.asset_issuer),
  )
  const destMin = (
    input.min_received ?? Number(bestPath.destination_amount) * 0.995
  ).toFixed(7)

  const txBuilder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })

  // Auto-add trustline if the fee-payer account doesn't yet hold the destination asset
  const hasTrustline = destAsset.isNative() ||
    account.balances.some((b: any) =>
      b.asset_code === destAsset.getCode() && b.asset_issuer === destAsset.getIssuer(),
    )

  if (!hasTrustline) {
    txBuilder.addOperation(Operation.changeTrust({ asset: destAsset }))
  }

  txBuilder
    .addOperation(Operation.pathPaymentStrictSend({
      sendAsset,
      sendAmount,
      destination: input.wallet_address,
      destAsset,
      destMin,
      path: intermediatePath,
    }))
    .setTimeout(180)

  return txBuilder.build().toXDR()
}

/**
 * Builds a simple payment transaction.
 * Returns unsigned XDR — user must sign with passkey before submission.
 */
/**
 * A payment request the builder refuses, with a sentence a person can act on.
 *
 * Thrown, not returned. `buildPayment` returns a transaction; when a refusal
 * came back on that same channel, the caller had to guess from the text
 * whether it was holding a transaction or an apology.
 */
export class PaymentInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PaymentInputError'
  }
}

export async function buildPayment(input: PaymentInput): Promise<string> {
  const network = input.network ?? NETWORK

  // 1. Recipient address validation: C address cannot receive standard payments
  if (typeof input.to_address === 'string' && StrKey.isValidContract(input.to_address)) {
    throw new PaymentInputError("Sending to a Veil wallet address is done from the Send screen. Paste the recipient's G address instead.")
  }

  if (typeof input.to_address !== 'string' || !StrKey.isValidEd25519PublicKey(input.to_address)) {
    throw new PaymentInputError("That recipient is not a valid Stellar address. It should start with G and be 56 characters long.")
  }

  // 2. Amount validation: must be a finite positive number with at most 7 decimals
  if (typeof input.amount !== 'number' || !Number.isFinite(input.amount)) {
    throw new PaymentInputError("Amount must be a number.")
  }
  if (input.amount <= 0) {
    throw new PaymentInputError("Amount must be greater than zero.")
  }
  // Compared as numbers, not by counting characters after a dot: 1.5e-7 has no
  // dot-and-digits to count, and would otherwise be rounded up to 0.0000002.
  if (Number(input.amount.toFixed(7)) !== input.amount) {
    throw new PaymentInputError("Amount has more than seven decimal places. Stellar supports at most seven.")
  }

  // 3. Memo validation: at most 28 bytes UTF-8
  if (input.memo !== undefined && input.memo !== null && Buffer.byteLength(input.memo, 'utf8') > 28) {
    throw new PaymentInputError("Memo exceeds 28 bytes. Shorten it and try again.")
  }

  // 4. Asset validation: bare registered code, CODE:ISSUER (validating registered impostors), XLM
  let asset: Asset
  if (input.asset === 'XLM' || input.asset === 'native') {
    asset = Asset.native()
  } else if (!input.asset.includes(':')) {
    const reg = registeredAsset(input.asset, network)
    if (!reg) {
      throw new PaymentInputError(`Unknown asset '${input.asset}'. Use XLM, a registered code, or CODE:ISSUER.`)
    }
    asset = new Asset(reg.code, reg.issuer)
  } else {
    const [code, issuer] = input.asset.split(':')
    const reg = registeredAsset(code, network)
    if (reg && reg.issuer !== issuer) {
      throw new PaymentInputError(`'${code}' is a registered asset but the issuer does not match. Use the registered issuer or omit it and let the agent resolve it.`)
    }
    if (!code || !issuer) {
      throw new PaymentInputError(`Unknown asset '${input.asset}'. Use XLM, a registered code, or CODE:ISSUER.`)
    }
    asset = new Asset(code, issuer)
  }

  // 5. Build payment operation
  const account = await horizon.loadAccount(input.wallet_address)
  const amount = input.amount.toFixed(7)

  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  }).addOperation(Operation.payment({
    destination: input.to_address,
    asset,
    amount,
  }))

  if (input.memo) {
    builder.addMemo({ type: 'text', value: input.memo } as any)
  }

  const tx = builder.setTimeout(180).build()
  return tx.toXDR()
}

/**
 * Balances as flat `CODE`, `CODE_contract`, `CODE_feepayer` and
 * `CODE:ISSUER` entries (amounts are decimal strings), plus — only when a
 * contract read failed — `partial: true` and `missing`, naming the contract
 * balances that could not be read. A missing entry is absent, never a
 * fabricated zero, and totals then cover only what was read.
 */
export interface WalletBalances {
  [key: string]: string | boolean | string[] | undefined
  partial?: boolean
  missing?: string[]
}

const STROOPS_PER_UNIT = 10_000_000n

/** Horizon decimal string ("12.3400000") to stroops, exactly. */
function toStroops(balance: string): bigint {
  const [whole, fraction = ''] = balance.split('.')
  const sign = whole.startsWith('-') ? -1n : 1n
  const digits = whole.replace('-', '') || '0'
  return sign * (BigInt(digits) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, '0').slice(0, 7) || '0'))
}

function fromStroops(stroops: bigint): string {
  const sign = stroops < 0n ? '-' : ''
  const abs = stroops < 0n ? -stroops : stroops
  return `${sign}${abs / STROOPS_PER_UNIT}.${String(abs % STROOPS_PER_UNIT).padStart(7, '0')}`
}

/**
 * Fetch XLM + token balances from both places money can sit.
 * @param feePayerAddress  G... spending account (Horizon)
 * @param contractAddress  C... Soroban wallet contract (Soroban RPC) — optional
 *
 * For XLM and for every asset registered on the current network (pinned by
 * issuer, never matched on code alone — issue #821), the result splits the
 * balance the same way:
 *   CODE_contract   — held in the smart wallet contract
 *   CODE_feepayer   — held in the spending classic account
 *   CODE            — combined total (`CODE:ISSUER` carries the same total,
 *                     so classifyBalances classifies the whole holding)
 * Unregistered or impostor-issuer spending balances keep their
 * `CODE:ISSUER` entry and are never aliased to a registered code.
 *
 * Without a contract address only the spending account is read, as before.
 * With one, a failed contract read does not hide behind a zero: that
 * `CODE_contract` entry is absent, `partial` is true and `missing` names it.
 */
export async function getBalances(
  feePayerAddress: string,
  contractAddress?: string,
): Promise<WalletBalances> {
  const result: WalletBalances = {}
  const registry = ALL_REGISTERED_ASSETS.filter((entry) => entry.network === NETWORK).map(
    (entry) => entry.asset,
  )

  // ── 1. Spending G... account via Horizon ─────────────────────────────────
  const account = await horizon.loadAccount(feePayerAddress)
  let feePayerXlm = 0n
  const spending = new Map<string, bigint>()
  for (const balance of account.balances) {
    if (balance.asset_type === 'native') {
      feePayerXlm = toStroops(balance.balance)
    } else {
      const code = (balance as any).asset_code as string
      const issuer = (balance as any).asset_issuer as string
      const entry = registeredAsset(code, NETWORK)
      if (entry && entry.issuer === issuer) {
        spending.set(entry.code, toStroops(balance.balance))
      } else {
        // Unlisted, or a registered code from the wrong issuer: keep it
        // under its own issuer, never under the bare registered code.
        result[`${code}:${issuer}`] = balance.balance
      }
    }
  }

  // ── 2. Smart wallet C... contract via Soroban RPC ────────────────────────
  // One SAC balance read per asset: native XLM plus each registered asset
  // at its pinned issuer. No entry means an empty balance, not a failure.
  const contract = new Map<string, bigint>()
  const missing: string[] = []
  if (contractAddress) {
    const rpc = new SorobanRpc.Server(SOROBAN_RPC_URL)
    const reads: { code: string; asset: Asset }[] = [
      { code: 'XLM', asset: Asset.native() },
      ...registry.map((entry) => ({ code: entry.code, asset: new Asset(entry.code, entry.issuer) })),
    ]
    const settled = await Promise.allSettled(
      reads.map((read) => rpc.getSACBalance(contractAddress, read.asset, networkPassphrase)),
    )
    settled.forEach((outcome, i) => {
      if (outcome.status === 'fulfilled') {
        contract.set(reads[i].code, BigInt(outcome.value.balanceEntry?.amount ?? '0'))
      } else {
        missing.push(`${reads[i].code}_contract`)
      }
    })
  }

  // ── 3. Split + total per asset ───────────────────────────────────────────
  const putSplit = (code: string, feepayer: bigint, issuer?: string) => {
    const contractAmount = contract.get(code)
    result[`${code}_feepayer`] = fromStroops(feepayer)
    if (contractAmount !== undefined) result[`${code}_contract`] = fromStroops(contractAmount)
    const total = fromStroops(feepayer + (contractAmount ?? 0n))
    result[code] = total
    if (issuer) result[`${code}:${issuer}`] = total
  }

  putSplit('XLM', feePayerXlm)
  for (const entry of registry) {
    const feepayer = spending.get(entry.code)
    const contractAmount = contract.get(entry.code)
    // Skip an asset held nowhere; a failed read still shows, so the known
    // spending side is reported next to the partial flag naming the rest.
    if (feepayer === undefined && !contractAmount && !missing.includes(`${entry.code}_contract`)) {
      continue
    }
    putSplit(entry.code, feepayer ?? 0n, entry.issuer)
  }

  if (missing.length > 0) {
    result.partial = true
    result.missing = missing
  }
  return result
}
