/**
 * @jest-environment node
 *
 * Getting Blend's test USDC with test XLM through Soroswap's testnet router:
 * the router calls as its live interface takes them, the minimum and the
 * deadline, and the one passkey approval that covers the trustline and the swap.
 * Also what the wallet calls the asset: "USDC (Blend test)", never Circle's USDC.
 */
import {
  Account,
  Address,
  Asset,
  Horizon,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk'

import fixtures from './fixtures/yield-testnet.json'
import { BLEND_TEST_USDC_LABEL, USDC_TESTNET_ISSUER, formatAssetLabel, verifiedAsset } from '../assets'
import { reserveLabel, verifiedCodeForContract } from '../blendReserves'
import { getNetwork } from '../network'
import type { HorizonBalanceLike } from '../trustlines'
import { UnconfirmedTransactionError } from '../txUnconfirmed'
import { TX_VALID_SECONDS } from '../txValidity'
import { BLEND_TEST_USDC, SOROSWAP_ROUTER_TESTNET, TESTNET_XLM_CONTRACT } from '../yield/testnet'
import {
  DEFAULT_XLM_IN,
  SWAP_DEADLINE_SECONDS,
  TEST_USDC_PATH,
  amountOut,
  buildSwapXdr,
  canHoldTestUsdc,
  formatUnits,
  getBlendTestUsdc,
  minimumOut,
  parseUnits,
  quoteTestUsdc,
  swapDeadline,
  swapErrorMessage,
} from '../yield/testUsdc'

jest.mock('../network', () => {
  const testnet = {
    name: 'testnet',
    rpcUrl: 'https://rpc.invalid',
    horizonUrl: 'https://horizon.invalid',
    networkPassphrase: 'Test SDF Network ; September 2015',
  }
  return { getNetwork: jest.fn(() => testnet), getNetworkName: () => 'testnet' }
})
const mockApprove = jest.fn()
jest.mock('../passkeyAuth', () => ({ requirePasskey: () => mockApprove() }))
const mockPayer = jest.fn()
jest.mock('../passkeySigner', () => ({ getFeePayerKeypair: () => mockPayer() }))
const mockSend = jest.fn()
jest.mock('../sorobanTx', () => ({ signAndSubmitSorobanXdr: (...args: unknown[]) => mockSend(...args) }))

const PASSPHRASE = 'Test SDF Network ; September 2015'
const TRUST_HASH = 'a'.repeat(64)
const SWAP_HASH = 'b'.repeat(64)

const scval = (base64: string) => xdr.ScVal.fromXDR(base64, 'base64')
const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
const parse = (built: string) => TransactionBuilder.fromXDR(built, PASSPHRASE) as Transaction
/** The contract call a transaction makes. */
const callIn = (tx: Transaction) => (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()

/** The router's live quote, 18 December 2026: 100 test XLM for 21.9686332 of Blend's test USDC. */
const [QUOTED_IN, QUOTED] = scValToNative(scval(fixtures.quote)) as bigint[]

const usdcLine = (issuer: string): HorizonBalanceLike => ({
  asset_type: 'credit_alphanum4',
  asset_code: 'USDC',
  asset_issuer: issuer,
  balance: '0.0000000',
})

/** The spending account as Horizon gives it: `xlm` test XLM, and a subentry for each trustline. */
function spendingAccount(id: string, xlm: string, lines: HorizonBalanceLike[] = []) {
  return Object.assign(new Account(id, '100'), {
    subentry_count: lines.length,
    balances: [...lines, { asset_type: 'native', balance: xlm }],
  })
}

describe('what the wallet calls Blend’s test USDC', () => {
  it('names it “USDC (Blend test)” and verifies it, on testnet only', () => {
    expect(BLEND_TEST_USDC.label).toBe('USDC (Blend test)')
    expect(BLEND_TEST_USDC_LABEL).toBe(BLEND_TEST_USDC.label)
    expect(verifiedAsset('USDC', BLEND_TEST_USDC.issuer, 'testnet')).toMatchObject({
      code: 'USDC',
      issuer: BLEND_TEST_USDC.issuer,
      name: 'USDC (Blend test)',
      issuerName: 'Blend',
    })
    expect(formatAssetLabel('USDC', BLEND_TEST_USDC.issuer, 'testnet')).toBe('USDC (Blend test)')
    expect(verifiedAsset('USDC', BLEND_TEST_USDC.issuer, 'mainnet')).toBeNull()
    expect(formatAssetLabel('USDC', BLEND_TEST_USDC.issuer, 'mainnet')).toBe(
      `Unverified: USDC (issuer ${BLEND_TEST_USDC.issuer.slice(0, 4)}…)`,
    )
    // Another code from the same issuer is not it.
    expect(verifiedAsset('usdc', BLEND_TEST_USDC.issuer, 'testnet')).toBeNull()
  })

  it('leaves Circle’s testnet USDC its own name', () => {
    expect(verifiedAsset('USDC', USDC_TESTNET_ISSUER, 'testnet')?.name).toBe('USD Coin')
    expect(formatAssetLabel('USDC', USDC_TESTNET_ISSUER, 'testnet')).toBe('USDC')
  })

  it('names the reserve in Blend’s testnet pools by its contract, which derives from Blend’s issuer', () => {
    expect(new Asset('USDC', BLEND_TEST_USDC.issuer).contractId(Networks.TESTNET)).toBe(BLEND_TEST_USDC.contract)
    const code = verifiedCodeForContract(BLEND_TEST_USDC.contract, 'testnet', Networks.TESTNET)
    expect(code).toBe('USDC (Blend test)')
    expect(reserveLabel({ asset: BLEND_TEST_USDC.contract, code })).toBe('USDC (Blend test)')
    // The same asset's contract on mainnet is not one Veil has verified.
    const onMainnet = new Asset('USDC', BLEND_TEST_USDC.issuer).contractId(Networks.PUBLIC)
    expect(verifiedCodeForContract(onMainnet, 'mainnet', Networks.PUBLIC)).toBeNull()
    // Circle's testnet USDC is never taken for it.
    const circle = new Asset('USDC', USDC_TESTNET_ISSUER).contractId(Networks.TESTNET)
    expect(verifiedCodeForContract(circle, 'testnet', Networks.TESTNET)).not.toBe(BLEND_TEST_USDC_LABEL)
  })
})

describe('the numbers of a swap', () => {
  it('reads the router’s live answers: the quote, and a swap that paid exactly the quote', () => {
    expect(QUOTED_IN).toBe(1_000_000_000n)
    expect(QUOTED).toBe(219_686_332n)
    expect(amountOut(scValToNative(scval(fixtures.quote)))).toBe(QUOTED)
    expect(amountOut(scValToNative(scval(fixtures.swap)))).toBe(QUOTED)
  })

  it('takes 1% off a fresh quote, rounding down', () => {
    expect(minimumOut(QUOTED)).toBe(217_489_468n)
    expect(minimumOut(100n)).toBe(99n)
    expect(minimumOut(199n)).toBe(197n)
    expect(minimumOut(1n)).toBe(0n)
    expect(minimumOut(0n)).toBe(0n)
    expect(minimumOut(-100n)).toBe(0n)
    expect(minimumOut(1_000n, 0n)).toBe(1_000n)
  })

  it('sets the deadline when the transaction itself stops being valid, 90 seconds ahead, in whole Unix seconds', () => {
    expect(SWAP_DEADLINE_SECONDS).toBe(TX_VALID_SECONDS)
    expect(SWAP_DEADLINE_SECONDS).toBe(90)
    expect(swapDeadline(1_800_000_000_999)).toBe(1_800_000_090n)
    expect(swapDeadline(1_800_000_000_000, 60)).toBe(1_800_000_060n)
  })

  it('reads the amount out as the last number of a router answer, and nothing else', () => {
    expect(amountOut([1n, 2n, 3n])).toBe(3n)
    expect(amountOut([5n])).toBeNull()
    expect(amountOut([1n, 'two'])).toBeNull()
    expect(amountOut('219686332')).toBeNull()
    expect(amountOut(null)).toBeNull()
  })

  it('writes and reads amounts with 7 decimals', () => {
    expect(formatUnits(QUOTED)).toBe('21.9686332')
    expect(formatUnits(10_000_000n)).toBe('1')
    expect(formatUnits(5n)).toBe('0.0000005')
    expect(formatUnits(0n)).toBe('0')
    expect(parseUnits('1000')).toBe(DEFAULT_XLM_IN)
    expect(parseUnits(' 2.5 ')).toBe(25_000_000n)
    expect(parseUnits('5.')).toBe(50_000_000n)
    expect(parseUnits('0.0000001')).toBe(1n)
    expect(parseUnits('0')).toBeNull()
    expect(parseUnits('1.12345678')).toBeNull()
    expect(parseUnits('-1')).toBeNull()
    expect(parseUnits('1e3')).toBeNull()
  })

  it('counts only a trustline to Blend’s issuer as one that can hold it', () => {
    expect(canHoldTestUsdc([usdcLine(BLEND_TEST_USDC.issuer)])).toBe(true)
    // Circle's testnet USDC, or any other issuer's, has the same code.
    expect(canHoldTestUsdc([usdcLine(Keypair.random().publicKey())])).toBe(false)
    expect(canHoldTestUsdc([])).toBe(false)
  })

  it('says so in plain words when the rate moved past the minimum, and keeps any other message', () => {
    expect(swapErrorMessage(new Error('Simulation failed: HostError: Error(Contract, #507)'))).toBe(
      'The rate moved before the swap went through, and it would have paid less than its minimum. Nothing was swapped. Try again.',
    )
    expect(swapErrorMessage(new Error('Transaction timed out - check status manually'))).toBe(
      'Transaction timed out - check status manually',
    )
  })
})

describe('asking the router', () => {
  afterEach(() => jest.restoreAllMocks())

  /** Answers router_get_amounts_out with `quote`, or refuses it with that error number; gives back the calls. */
  function routerAnswering(quote: xdr.ScVal | number): xdr.InvokeContractArgs[] {
    const calls: xdr.InvokeContractArgs[] = []
    jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
      const call = callIn(tx as Transaction)
      calls.push(call)
      if (typeof quote === 'number' || call.functionName().toString() !== 'router_get_amounts_out') {
        return { error: `HostError: Error(Contract, #${typeof quote === 'number' ? quote : 0})` } as never
      }
      return { transactionData: {}, result: { retval: quote } } as never
    })
    return calls
  }

  it('asks Soroswap’s router for router_get_amounts_out(amount_in, path), from test XLM to Blend’s test USDC', async () => {
    const calls = routerAnswering(scval(fixtures.quote))
    expect(await quoteTestUsdc(DEFAULT_XLM_IN)).toBe(QUOTED)
    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(SOROSWAP_ROUTER_TESTNET)
    expect(call.functionName().toString()).toBe('router_get_amounts_out')
    expect(call.args().map((arg) => arg.switch().name)).toEqual(['scvI128', 'scvVec'])
    expect(call.args().map((arg) => scValToNative(arg))).toEqual([DEFAULT_XLM_IN, [TESTNET_XLM_CONTRACT, BLEND_TEST_USDC.contract]])
    expect(TEST_USDC_PATH).toEqual([TESTNET_XLM_CONTRACT, BLEND_TEST_USDC.contract])
  })

  it('has no quote when the router refuses, for nothing, or off testnet', async () => {
    const calls = routerAnswering(509)
    expect(await quoteTestUsdc(DEFAULT_XLM_IN)).toBeNull()
    expect(await quoteTestUsdc(0n)).toBeNull()
    jest.mocked(getNetwork).mockReturnValueOnce({ name: 'mainnet' } as never)
    expect(await quoteTestUsdc(DEFAULT_XLM_IN)).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('swaps with swap_exact_tokens_for_tokens(amount_in, amount_out_min, path, to, deadline), paid to the account that sends it', () => {
    const owner = Keypair.random().publicKey()
    const swap = parse(buildSwapXdr(new Account(owner, '41'), { xlmIn: DEFAULT_XLM_IN, minOut: 217_489_468n, deadline: 1_800_000_300n }))
    expect(swap.source).toBe(owner)
    expect(swap.sequence).toBe('42')
    expect(swap.operations).toHaveLength(1)
    const call = callIn(swap)
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(SOROSWAP_ROUTER_TESTNET)
    expect(call.functionName().toString()).toBe('swap_exact_tokens_for_tokens')
    expect(call.args().map((arg) => arg.switch().name)).toEqual(['scvI128', 'scvI128', 'scvVec', 'scvAddress', 'scvU64'])
    expect(call.args().map((arg) => scValToNative(arg))).toEqual([
      DEFAULT_XLM_IN,
      217_489_468n,
      [TESTNET_XLM_CONTRACT, BLEND_TEST_USDC.contract],
      owner,
      1_800_000_300n,
    ])
  })
})

describe('getting test USDC', () => {
  const NOW = 1_800_000_000_500
  let payer: Keypair
  /** What happened, in order: the passkey, the trustline, each simulation by its function, the swap. */
  let events: string[]

  beforeEach(() => {
    events = []
    payer = Keypair.random()
    mockPayer.mockReset().mockReturnValue(payer)
    mockApprove.mockReset().mockImplementation(async () => void events.push('passkey'))
    mockSend.mockReset().mockImplementation(async () => {
      events.push('swap')
      return SWAP_HASH
    })
    jest.spyOn(Date, 'now').mockReturnValue(NOW)
  })
  afterEach(() => jest.restoreAllMocks())

  /** Horizon with `account` on it, the router quoting `quote` (or refusing with that number), and the swap's live answer. */
  function network(account: Account, quote: xdr.ScVal | number = scval(fixtures.quote)) {
    jest.spyOn(Horizon.Server.prototype, 'loadAccount').mockResolvedValue(account as never)
    const submit = jest.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async () => {
      events.push('trustline')
      return { hash: TRUST_HASH } as never
    })
    jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
      events.push(callIn(tx as Transaction).functionName().toString())
      if (typeof quote === 'number') return { error: `HostError: Error(Contract, #${quote})` } as never
      return { transactionData: {}, result: { retval: quote } } as never
    })
    jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockResolvedValue({
      status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
      returnValue: scval(fixtures.swap),
    } as never)
    return { submit }
  }

  /** The one transaction lib/sorobanTx.ts was asked to sign and send. */
  function sentSwap() {
    expect(mockSend).toHaveBeenCalledTimes(1)
    const sent = mockSend.mock.calls[0][0] as { xdr: string; signerSecret: string; rpcUrl: string; networkPassphrase: string }
    expect(sent.signerSecret).toBe(payer.secret())
    expect(sent.rpcUrl).toBe('https://rpc.invalid')
    expect(sent.networkPassphrase).toBe(PASSPHRASE)
    return parse(sent.xdr)
  }

  it('adds the trustline, asks for a fresh quote, then swaps for at least that less 1%, all after one approval', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '10000'))

    expect(await getBlendTestUsdc()).toEqual({
      trustlineHash: TRUST_HASH,
      swapHash: SWAP_HASH,
      quoted: QUOTED,
      minimum: 217_489_468n,
      received: QUOTED,
    })
    expect(events).toEqual(['passkey', 'trustline', 'router_get_amounts_out', 'swap'])

    expect(submit).toHaveBeenCalledTimes(1)
    const trust = submit.mock.calls[0][0] as Transaction
    expect(trust.source).toBe(payer.publicKey())
    expect(trust.operations).toHaveLength(1)
    expect(trust.operations[0].type).toBe('changeTrust')
    const line = (trust.operations[0] as Operation.ChangeTrust).line as Asset
    expect(line).toBeInstanceOf(Asset)
    expect([line.getCode(), line.getIssuer()]).toEqual(['USDC', BLEND_TEST_USDC.issuer])
    expect(trust.signatures).toHaveLength(1)
    expect(payer.verify(trust.hash(), trust.signatures[0].signature())).toBe(true)

    const swap = sentSwap()
    expect(swap.source).toBe(payer.publicKey())
    expect(BigInt(swap.sequence)).toBe(BigInt(trust.sequence) + 1n)
    expect(callIn(swap).functionName().toString()).toBe('swap_exact_tokens_for_tokens')
    expect(callIn(swap).args().map((arg) => scValToNative(arg))).toEqual([
      DEFAULT_XLM_IN,
      217_489_468n,
      [TESTNET_XLM_CONTRACT, BLEND_TEST_USDC.contract],
      payer.publicKey(),
      BigInt(Math.floor(NOW / 1000) + SWAP_DEADLINE_SECONDS),
    ])
  })

  it('adds no trustline when the account already has one to Blend’s issuer', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    const bought = await getBlendTestUsdc()
    expect(bought.trustlineHash).toBeNull()
    expect(submit).not.toHaveBeenCalled()
    expect(events).toEqual(['passkey', 'router_get_amounts_out', 'swap'])
    expect(sentSwap().sequence).toBe('101')
  })

  it('adds one when the account holds only another issuer’s USDC', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '10000', [usdcLine(Keypair.random().publicKey())]))
    expect((await getBlendTestUsdc()).trustlineHash).toBe(TRUST_HASH)
    expect(submit).toHaveBeenCalledTimes(1)
  })

  it('takes the minimum from the quote of the moment, for the amount asked', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]), xdr.ScVal.scvVec([i128(250_000_000n), i128(50_000_000n)]))
    const bought = await getBlendTestUsdc(250_000_000n)
    expect(bought).toMatchObject({ quoted: 50_000_000n, minimum: 49_500_000n })
    expect(callIn(sentSwap()).args().map((arg) => scValToNative(arg)).slice(0, 2)).toEqual([250_000_000n, 49_500_000n])
  })

  it('checks the test XLM first: short of it, it asks for no passkey and sends nothing', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '50'))
    await expect(getBlendTestUsdc()).rejects.toThrow(
      'Your spending account has 49 test XLM free, and this needs 1001.5: 1000 to swap, 0.5 locked so it can hold USDC (Blend test), ' +
        'and 1 kept for fees. Swap less, or add test XLM first.',
    )
    network(spendingAccount(payer.publicKey(), '102', [usdcLine(BLEND_TEST_USDC.issuer)]))
    await expect(getBlendTestUsdc()).rejects.toThrow(
      'Your spending account has 100.5 test XLM free, and this needs 1001: 1000 to swap, and 1 kept for fees. Swap less, or add test XLM first.',
    )
    expect(events).toEqual([])
    expect(submit).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('sends nothing when the passkey is cancelled', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '10000'))
    mockApprove.mockReset().mockRejectedValue(new Error('The passkey prompt was closed.'))
    await expect(getBlendTestUsdc()).rejects.toThrow('The passkey prompt was closed.')
    expect(submit).not.toHaveBeenCalled()
    expect(events).toEqual([])
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('stops before the swap when the trustline is refused, saying why when Horizon does', async () => {
    const { submit } = network(spendingAccount(payer.publicKey(), '10000'))
    submit.mockRejectedValueOnce(new Error('offline'))
    await expect(getBlendTestUsdc()).rejects.toThrow(
      'Could not let your spending account hold USDC (Blend test) just now. Nothing was swapped. Try again in a moment.',
    )
    submit.mockRejectedValueOnce({ response: { data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_low_reserve'] } } } } })
    await expect(getBlendTestUsdc()).rejects.toThrow('This would leave the account below its reserve.')
    expect(events).toEqual(['passkey', 'passkey'])
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('swaps nothing when the router gives no quote', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]), 509)
    await expect(getBlendTestUsdc()).rejects.toThrow(
      'Soroswap did not quote test XLM to USDC (Blend test) just now. Nothing was swapped. Try again in a moment.',
    )
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('names a swap the router refused because the rate moved', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    mockSend.mockReset().mockRejectedValue(new Error('Simulation failed: HostError: Error(Contract, #507)'))
    await expect(getBlendTestUsdc()).rejects.toThrow(
      'The rate moved before the swap went through, and it would have paid less than its minimum.',
    )
  })

  it('never swaps for less than the least the screen showed, when that is more than the fresh quote less 1%', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    // Shown a minute before: more than 217.489468, the fresh quote less 1%, and less than the fresh quote.
    const bought = await getBlendTestUsdc(DEFAULT_XLM_IN, 218_000_000n)
    expect(bought).toMatchObject({ quoted: QUOTED, minimum: 218_000_000n })
    expect(callIn(sentSwap()).args().map((arg) => scValToNative(arg)).slice(0, 2)).toEqual([DEFAULT_XLM_IN, 218_000_000n])
  })

  it('swaps for the fresh quote less 1% when that is more than the least the screen showed', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    const bought = await getBlendTestUsdc(DEFAULT_XLM_IN, 200_000_000n)
    expect(bought).toMatchObject({ quoted: QUOTED, minimum: 217_489_468n })
    expect(callIn(sentSwap()).args().map((arg) => scValToNative(arg)).slice(0, 2)).toEqual([DEFAULT_XLM_IN, 217_489_468n])
  })

  it('swaps nothing when the fresh quote is already below the least the screen showed', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    await expect(getBlendTestUsdc(DEFAULT_XLM_IN, 220_000_000n)).rejects.toThrow(
      'Soroswap quotes 21.9686332 USDC (Blend test) for it now, less than the 22 shown as the least. ' +
        'Nothing was swapped. Look at the new quote and try again.',
    )
    expect(events).toEqual(['passkey', 'router_get_amounts_out'])
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('passes on a swap the network did not confirm as it is, with its hash, since it may still go through', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    const unconfirmed = new UnconfirmedTransactionError('Transaction timed out - check status manually', SWAP_HASH, 1_800_000_090)
    mockSend.mockReset().mockRejectedValue(unconfirmed)
    await expect(getBlendTestUsdc()).rejects.toBe(unconfirmed)
  })

  it('says nothing was received when the swap’s answer cannot be read', async () => {
    network(spendingAccount(payer.publicKey(), '10000', [usdcLine(BLEND_TEST_USDC.issuer)]))
    jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction').mockResolvedValue({
      status: SorobanRpc.Api.GetTransactionStatus.NOT_FOUND,
    } as never)
    expect((await getBlendTestUsdc()).received).toBeNull()
  })

  it('refuses off testnet, and an amount of nothing, before anything else', async () => {
    jest.mocked(getNetwork).mockReturnValueOnce({ name: 'mainnet' } as never)
    await expect(getBlendTestUsdc()).rejects.toThrow('USDC (Blend test) exists on testnet only.')
    await expect(getBlendTestUsdc(0n)).rejects.toThrow('Enter how much test XLM to swap.')
    expect(mockPayer).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })
})
