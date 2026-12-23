import {
  Horizon,
  TransactionBuilder,
  Operation,
  Asset,
  BASE_FEE,
  rpc as SorobanRpc,
  Contract,
  Account,
  Keypair,
  nativeToScVal,
  scValToNative,
  StrKey,
} from '@stellar/stellar-sdk'
import { HORIZON_URL, NETWORK, NETWORK_PASSPHRASE, SOROBAN_RPC_URL, type StellarNetwork } from './network.js'
import { getRegisteredAsset, isRegisteredIssuer, registeredAsset } from './assets.js'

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
 * Fetch XLM + token balances.
 * @param feePayerAddress  G... classic account (Horizon)
 * @param contractAddress  C... Soroban wallet contract (Soroban RPC) — optional
 *
 * Returns balances with XLM split into:
 *   XLM_contract   — native XLM held in the smart wallet contract
 *   XLM_feepayer   — native XLM in the fee-payer classic account
 *   XLM            — combined total
 *   plus any token balances (e.g. USDC:ISSUER)
 */
export async function getBalances(
  feePayerAddress: string,
  contractAddress?: string,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {}

  // ── 1. Fee-payer G... account via Horizon ────────────────────────────────
  const account = await horizon.loadAccount(feePayerAddress)
  let feePayerXlm = 0
  for (const balance of account.balances) {
    if (balance.asset_type === 'native') {
      feePayerXlm = parseFloat(balance.balance)
      result['XLM_feepayer'] = balance.balance
    } else if (balance.asset_type === 'liquidity_pool_shares') {
      // Shares of a pool have no code and no issuer. The answer says that there are some, so that it does not look complete.
      if (parseFloat(balance.balance) > 0) {
        result['LIQUIDITY_POOLS'] = 'Some money is in liquidity pools and is not in these figures. Pools in the web wallet shows it.'
      }
    } else {
      const code = (balance as any).asset_code
      const issuer = (balance as any).asset_issuer
      const key = `${code}:${issuer}`
      result[key] = balance.balance
      const registered = getRegisteredAsset(code)
      if (registered && isRegisteredIssuer(code, issuer)) {
        result[registered.code] = balance.balance
      }
    }
  }

  // ── 2. Smart wallet C... contract via Soroban RPC ────────────────────────
  let contractXlm = 0
  if (contractAddress) {
    try {
      const rpcUrl = SOROBAN_RPC_URL
      const rpc = new SorobanRpc.Server(rpcUrl)
      const sacAddress = Asset.native().contractId(networkPassphrase)
      const sacContract = new Contract(sacAddress)
      const dummyKp = Keypair.random()
      const dummyAcct = new Account(dummyKp.publicKey(), '0')
      const tx = new TransactionBuilder(dummyAcct, { fee: BASE_FEE, networkPassphrase })
        .addOperation(sacContract.call('balance', nativeToScVal(contractAddress, { type: 'address' })))
        .setTimeout(30)
        .build()
      const sim = await rpc.simulateTransaction(tx)
      if (!SorobanRpc.Api.isSimulationError(sim)) {
        const ret = (sim as SorobanRpc.Api.SimulateTransactionSuccessResponse).result
        if (ret) contractXlm = Number(scValToNative(ret.retval) as bigint) / 10_000_000
      }
      result['XLM_contract'] = contractXlm.toFixed(7)
    } catch { /* contract has no balance yet */ }
  }

  // ── 3. Combined XLM total ─────────────────────────────────────────────────
  result['XLM'] = (feePayerXlm + contractXlm).toFixed(7)

  return result
}
