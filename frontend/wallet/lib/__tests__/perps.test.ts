/**
 * @jest-environment node
 */
import {
  Account,
  Address,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  scValToNative,
  xdr,
  type Operation,
  type Transaction,
} from '@stellar/stellar-sdk'

import fixtures from './fixtures/perps-testnet.json'
import {
  NotListedError,
  buildCloseXdr,
  buildOpenXdr,
  formatPnl,
  formatUsdc,
  leverageOf,
  matchesListing,
  openProblem,
  parseMarket,
  parsePositions,
  parseQuotes,
  parseUsdc,
  percentFrom,
  perpsErrorMessage,
  previewOpen,
  readHoldings,
  readMarket,
  readReturned,
  wholeCents,
  type Listing,
  type PerpsMarket,
} from '../perps'
import { DEFAULT_MARKET } from '../perpsMarkets'

const scval = (base64: string) => xdr.ScVal.fromXDR(base64, 'base64')
const net = { rpcUrl: 'https://rpc.invalid', networkPassphrase: 'Test SDF Network ; September 2015' }
const OWNER = 'GCUDJVB7XYPYOX6QUJVQSVWFX35FUTBKDCFEOJVJ6AI2DMGGDFXMPGMK'
const USDC = 10_000_000n

/** A contract id made up for a test, never one that is deployed. */
const madeUpContract = (fill: number) => StrKey.encodeContract(Buffer.alloc(32, fill))

let contracts = 100
/**
 * A listing like the XLM market's, on a contract of its own: what a contract
 * has answered is remembered, so no two tests share one.
 */
const listing = (change: Partial<Listing> = {}): Listing => ({
  code: DEFAULT_MARKET.code,
  contract: madeUpContract(++contracts),
  guard: DEFAULT_MARKET.guard,
  asset: DEFAULT_MARKET.asset,
  ...change,
})

/** The deployed market's answer to market(), with another guard or asset in it. */
function marketAnswer(change: { guard?: string; asset?: xdr.ScVal } = {}): xdr.ScVal {
  const entries = scval(fixtures.market)
    .map()!
    .map((entry) => {
      const key = entry.key().sym().toString()
      if (key === 'guard' && change.guard) return new xdr.ScMapEntry({ key: entry.key(), val: new Address(change.guard).toScVal() })
      if (key === 'asset' && change.asset) return new xdr.ScMapEntry({ key: entry.key(), val: change.asset })
      return entry
    })
  return xdr.ScVal.scvMap(entries)
}
/** SEP-40's `Asset::Stellar(contract)` and `Asset::Other(symbol)`, as a market answers them. */
const stellarAsset = (contract: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), new Address(contract).toScVal()])
const otherAsset = (symbol: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(symbol)])

type Simulated = { transactionData: object; result: { retval: xdr.ScVal } } | { error: string }
const answer = (retval: xdr.ScVal): Simulated => ({ transactionData: {}, result: { retval } })
const refusal = (code: number): Simulated => ({ error: `HostError: Error(Contract, #${code})` })

/** The contract call a transaction makes. */
const callIn = (tx: Transaction) => (tx.operations[0] as Operation.InvokeHostFunction).func.invokeContract()

/**
 * Answers each simulation by the contract function it calls, as `answers`
 * stands when it is asked, and gives back the functions asked, in order.
 */
function answering(answers: Record<string, Simulated>): string[] {
  const asked: string[] = []
  jest.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction').mockImplementation(async (tx) => {
    const fn = callIn(tx as Transaction).functionName().toString()
    asked.push(fn)
    return (answers[fn] ?? { error: `Nothing answers ${fn}.` }) as never
  })
  return asked
}

describe('reading the deployed market', () => {
  it('reads market() as the contract answers it', () => {
    const market = parseMarket(scval(fixtures.market))
    expect(market.guard).toBe('CB4TJLB5S2HZPTCNKKMEKW2IXFIWHMBY6EHR7HD2AJHDUT7QZGE54PYD')
    expect(market.asset).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC')
    expect(market.token).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
    expect(market.config).toEqual({
      maxLeverage: 10,
      feeBps: 10n,
      holdBpsPerDay: 3n,
      maintBps: 100n,
      liqFeeBps: 20n,
      minCollateral: 1_000_000n,
      maxPositions: 10,
    })
    expect(market.pool).toBe(3_000_520_014n)
    expect(market.reserved).toBe(20_000_000n)
    expect(market.shortSize).toBe(20_000_000n)
    expect(market.longSize).toBe(0n)
    expect(market.price).toBe(11_963_246_771_929n)
  })

  it('reads a None price as null', () => {
    const native = xdr.ScVal.fromXDR(fixtures.market, 'base64')
    const entries = native.map()!.map((entry) =>
      entry.key().sym().toString() === 'price' ? new xdr.ScMapEntry({ key: entry.key(), val: xdr.ScVal.scvVoid() }) : entry,
    )
    expect(parseMarket(xdr.ScVal.scvMap(entries)).price).toBeNull()
  })

  it('reads quotes() and positions() as the contract answers them', () => {
    const [quote] = parseQuotes(scval(fixtures.quotes))
    expect(quote.position).toEqual({
      id: 2n,
      owner: OWNER,
      long: false,
      collateral: 9_980_000n,
      size: 20_000_000n,
      entryPrice: 11_963_246_771_929n,
      openedAt: 1_797_513_689,
    })
    expect(quote.closeFee).toBe(20_000n)
    expect(quote.equity).toBe(9_959_999n)
    expect(quote.liquidationPrice).toBe(17_801_310_598_469n)
    expect(quote.liquidatable).toBe(false)
    expect(parsePositions(scval(fixtures.positions))).toEqual([quote.position])
  })

  it('refuses an answer of another shape', () => {
    expect(() => parseMarket(xdr.ScVal.scvU32(7))).toThrow('unexpected shape')
    expect(() => parseQuotes(scval(fixtures.market))).toThrow('unexpected shape')
  })
})

describe('what opening would do', () => {
  const market = parseMarket(scval(fixtures.market))

  it('matches the position the contract opened', () => {
    const [quote] = parseQuotes(scval(fixtures.quotes))
    const { position } = quote
    const preview = previewOpen(market.config, 1n * USDC, 2, false, position.entryPrice)
    expect(preview.size).toBe(position.size)
    expect(preview.collateral).toBe(position.collateral)
    expect(preview.openFee).toBe(20_000n)
    expect(preview.closeFee).toBe(quote.closeFee)
    // The contract's quote already includes one unit of holding fee, which
    // moves the liquidation price by about entry / size: 6e-9 dollars here.
    const step = (2n * position.entryPrice) / position.size
    const diff = preview.liquidationPrice - quote.liquidationPrice
    expect(diff >= -step && diff <= step).toBe(true)
  })

  it('puts a long’s liquidation price below and a short’s above', () => {
    const price = 12_000_000_000_000n
    const long = previewOpen(market.config, 5n * USDC, 5, true, price)
    const short = previewOpen(market.config, 5n * USDC, 5, false, price)
    expect(long.liquidationPrice).toBeLessThan(price)
    expect(short.liquidationPrice).toBeGreaterThan(price)
    // 5x leaves about 19% of room: the collateral less the fees and the 1% margin.
    expect(percentFrom(price, long.liquidationPrice)).toBeCloseTo(-18.8, 0)
    expect(long.holdFeePerDay).toBe(75_000n)
  })
})

describe('openProblem', () => {
  const market: PerpsMarket = parseMarket(scval(fixtures.market))
  const ok = { market, collateral: 5n * USDC, leverage: 5, held: 10n * USDC, openCount: 0 }

  it('allows a position the contract would open', () => {
    expect(openProblem(ok)).toBeNull()
  })

  it('says what is wrong, in the order a person can fix it', () => {
    expect(openProblem({ ...ok, market: { ...market, price: null } })).toMatch('no agreed price for this market')
    expect(openProblem({ ...ok, collateral: null })).toBe('Enter how much USDC to put in.')
    expect(openProblem({ ...ok, collateral: 0n })).toBe('Enter how much USDC to put in.')
    expect(openProblem({ ...ok, leverage: 11 })).toBe('Choose leverage from 1x to 10x.')
    // 0.1 USDC at 10x pays a 0.001 fee and keeps 0.099: under the minimum.
    expect(openProblem({ ...ok, collateral: 1_000_000n, leverage: 10 })).toMatch('at least 0.10 USDC must stay')
    expect(openProblem({ ...ok, openCount: 10 })).toMatch('10 open positions')
    expect(openProblem({ ...ok, collateral: 100n * USDC, held: 1_000n * USDC })).toMatch(
      'The pool can back a position of up to 298.552 USDC',
    )
    expect(openProblem({ ...ok, held: null })).toMatch('has no USDC yet')
    expect(openProblem({ ...ok, held: 2n * USDC })).toBe(
      'Your spending account has 2.00 USDC. Put in less, or get more test USDC.',
    )
    expect(openProblem({ ...ok, held: undefined })).toBeNull()
  })
})

describe('errors', () => {
  it('turns the codes seen on testnet into sentences', () => {
    expect(perpsErrorMessage('Simulation failed: HostError: Error(Contract, #5)\n\nEvent log')).toMatch('pool cannot back')
    expect(perpsErrorMessage('HostError: Error(Contract, #10)')).toBe('Your spending account does not hold enough USDC for this.')
    expect(perpsErrorMessage('HostError: Error(Contract, #13)')).toMatch('cannot hold USDC yet')
    expect(perpsErrorMessage('Transaction timed out - check status manually\nmore')).toBe(
      'Transaction timed out - check status manually',
    )
  })
})

describe('readHoldings', () => {
  afterEach(() => jest.restoreAllMocks())

  it('values positions when the guard has a price', async () => {
    answering({ market: answer(marketAnswer()), quotes: answer(scval(fixtures.quotes)) })
    const [holding] = await readHoldings(net, listing(), OWNER)
    expect(holding.position.id).toBe(2n)
    expect(holding.quote?.equity).toBe(9_959_999n)
  })

  it('still lists positions, without values, when the guard has none', async () => {
    const asked = answering({ market: answer(marketAnswer()), quotes: refusal(1), positions: answer(scval(fixtures.positions)) })
    const holdings = await readHoldings(net, listing(), OWNER)
    expect([...asked].sort()).toEqual(['market', 'positions', 'quotes'])
    expect(holdings).toEqual([{ position: expect.objectContaining({ id: 2n }), quote: null }])
  })

  it('passes any other refusal on as a sentence', async () => {
    answering({ market: answer(marketAnswer()), quotes: refusal(7) })
    await expect(readHoldings(net, listing(), OWNER)).rejects.toThrow('That position is already closed.')
  })
})

describe('a contract is read and traded only as the market Veil lists', () => {
  afterEach(() => jest.restoreAllMocks())

  const otherGuard = () => madeUpContract(1)
  const anotherAsset = () => madeUpContract(2)
  /** For a trade that must not get as far as the account it is from. */
  const watchAccounts = () => jest.spyOn(SorobanRpc.Server.prototype, 'getAccount').mockResolvedValue(new Account(OWNER, '7'))

  it('takes an answer that names the listed guard and asset for that market', () => {
    const market = parseMarket(marketAnswer())
    expect(matchesListing(market, DEFAULT_MARKET)).toBe(true)
    expect(matchesListing(market, { ...DEFAULT_MARKET, guard: otherGuard() })).toBe(false)
    expect(matchesListing(market, { ...DEFAULT_MARKET, asset: { stellar: anotherAsset() } })).toBe(false)
    expect(matchesListing(market, { ...DEFAULT_MARKET, asset: { symbol: 'XLM' } })).toBe(false)
  })

  it('compares an asset known by its symbol, as BTC and ETH are', () => {
    const btc = parseMarket(marketAnswer({ asset: otherAsset('BTC') }))
    expect(btc.asset).toBe('BTC')
    expect(matchesListing(btc, { guard: DEFAULT_MARKET.guard, asset: { symbol: 'BTC' } })).toBe(true)
    expect(matchesListing(btc, { guard: DEFAULT_MARKET.guard, asset: { symbol: 'ETH' } })).toBe(false)
    expect(matchesListing(btc, { guard: DEFAULT_MARKET.guard, asset: DEFAULT_MARKET.asset })).toBe(false)
    const swapped = parseMarket(marketAnswer({ asset: stellarAsset(anotherAsset()) }))
    expect(matchesListing(swapped, DEFAULT_MARKET)).toBe(false)
  })

  it('reads a market whose answer matches its listing', async () => {
    answering({ market: answer(marketAnswer({ asset: otherAsset('BTC') })) })
    const market = await readMarket(net, listing({ code: 'BTC', asset: { symbol: 'BTC' } }))
    expect(market.guard).toBe(DEFAULT_MARKET.guard)
    expect(market.price).toBe(11_963_246_771_929n)
  })

  it('refuses a contract deployed with another guard, in a sentence that says so', async () => {
    answering({ market: answer(marketAnswer({ guard: otherGuard(), asset: otherAsset('BTC') })) })
    const reading = readMarket(net, listing({ code: 'BTC', asset: { symbol: 'BTC' } }))
    await expect(reading).rejects.toThrow(NotListedError)
    await expect(reading).rejects.toThrow('The BTC-USD contract does not match Veil’s list, so trading it is off.')
  })

  it('refuses a contract deployed for another asset, of either kind', async () => {
    answering({ market: answer(marketAnswer({ asset: stellarAsset(anotherAsset()) })) })
    await expect(readMarket(net, listing())).rejects.toThrow(NotListedError)
    jest.restoreAllMocks()
    answering({ market: answer(marketAnswer({ asset: otherAsset('ETH') })) })
    await expect(readMarket(net, listing({ code: 'BTC', asset: { symbol: 'BTC' } }))).rejects.toThrow(NotListedError)
  })

  it('reads no positions from a contract that is not the market listed, though it answers', async () => {
    const asked = answering({ market: answer(marketAnswer({ guard: otherGuard() })), quotes: answer(scval(fixtures.quotes)) })
    await expect(readHoldings(net, listing(), OWNER)).rejects.toThrow(NotListedError)
    expect(asked).toContain('market')
  })

  it('builds no trade for a contract that is not the market listed', async () => {
    answering({ market: answer(marketAnswer({ asset: stellarAsset(anotherAsset()) })) })
    const accounts = watchAccounts()
    const odd = listing()
    await expect(buildOpenXdr(net, odd, OWNER, true, 2n * USDC, 5)).rejects.toThrow(NotListedError)
    await expect(buildCloseXdr(net, odd, OWNER, 2n)).rejects.toThrow(NotListedError)
    expect(accounts).not.toHaveBeenCalled()
  })

  it('builds the trade on the listed contract, and asks it what it is only once', async () => {
    const asked = answering({ market: answer(marketAnswer()) })
    watchAccounts()
    const xlm = listing()
    const built = await buildOpenXdr(net, xlm, OWNER, true, 2n * USDC, 5)
    const open = callIn(TransactionBuilder.fromXDR(built, net.networkPassphrase) as Transaction)
    expect(Address.fromScAddress(open.contractAddress()).toString()).toBe(xlm.contract)
    expect(open.functionName().toString()).toBe('open')
    expect(open.args().map((arg) => scValToNative(arg))).toEqual([OWNER, true, 2n * USDC, 5])

    const closed = await buildCloseXdr(net, xlm, OWNER, 2n)
    const close = callIn(TransactionBuilder.fromXDR(closed, net.networkPassphrase) as Transaction)
    expect(close.functionName().toString()).toBe('close')
    expect(asked).toEqual(['market'])
  })

  it('asks a contract once for the readers who come while it answers', async () => {
    const asked = answering({ market: answer(marketAnswer()), quotes: answer(scval(fixtures.quotes)) })
    const xlm = listing()
    const [market, holdings] = await Promise.all([readMarket(net, xlm), readHoldings(net, xlm, OWNER), readMarket(net, xlm)])
    expect(market.guard).toBe(DEFAULT_MARKET.guard)
    expect(holdings[0].position.id).toBe(2n)
    expect(asked.filter((fn) => fn === 'market')).toHaveLength(1)
  })

  it('asks again once a contract has answered as another market', async () => {
    const answers = { market: answer(marketAnswer()) }
    const asked = answering(answers)
    const accounts = watchAccounts()
    const xlm = listing()
    await readMarket(net, xlm)
    answers.market = answer(marketAnswer({ guard: otherGuard() }))
    await expect(readMarket(net, xlm)).rejects.toThrow(NotListedError)
    await expect(buildCloseXdr(net, xlm, OWNER, 2n)).rejects.toThrow(NotListedError)
    expect(accounts).not.toHaveBeenCalled()
    expect(asked).toEqual(['market', 'market', 'market'])
  })
})

describe('leverageOf and readReturned', () => {
  afterEach(() => jest.restoreAllMocks())

  it('gives back the leverage a position was opened with', () => {
    const market = parseMarket(scval(fixtures.market))
    const [position] = parsePositions(scval(fixtures.positions))
    expect(leverageOf(position, market.config)).toBe(2)
    const tenX = previewOpen(market.config, 3n * USDC, 10, true, 12_000_000_000_000n)
    expect(leverageOf({ ...position, collateral: tenX.collateral, size: tenX.size }, market.config)).toBe(10)
  })

  it('reads what a confirmed close paid, and nothing from a failed one', async () => {
    const getTransaction = jest.spyOn(SorobanRpc.Server.prototype, 'getTransaction')
    getTransaction.mockResolvedValueOnce({
      status: SorobanRpc.Api.GetTransactionStatus.SUCCESS,
      returnValue: nativeToScVal(9_959_997n, { type: 'i128' }),
    } as never)
    expect(await readReturned(net, 'a'.repeat(64))).toBe(9_959_997n)
    getTransaction.mockResolvedValueOnce({ status: SorobanRpc.Api.GetTransactionStatus.FAILED } as never)
    expect(await readReturned(net, 'b'.repeat(64))).toBeNull()
    getTransaction.mockRejectedValueOnce(new Error('offline'))
    expect(await readReturned(net, 'c'.repeat(64))).toBeNull()
  })
})

describe('amounts for people', () => {
  it('reads what a person types', () => {
    expect(parseUsdc('5')).toBe(50_000_000n)
    expect(parseUsdc(' 2.5 ')).toBe(25_000_000n)
    expect(parseUsdc('0.1234567')).toBe(1_234_567n)
    expect(parseUsdc('0.12345678')).toBeNull()
    expect(parseUsdc('-1')).toBeNull()
    expect(parseUsdc('1e3')).toBeNull()
    expect(parseUsdc('')).toBeNull()
  })

  it('shows amounts and gains', () => {
    expect(formatUsdc(49_499_986n)).toBe('4.95')
    expect(formatUsdc(250_000n)).toBe('0.025')
    expect(formatUsdc(3_000_520_014n)).toBe('300.052')
    expect(formatUsdc(-12_345n)).toBe('-0.0012')
    expect(formatUsdc(-1n)).toBe('0.00')
    expect(formatPnl(4_200_000n)).toBe('+0.42')
    expect(formatPnl(-10_800_000n)).toBe('-1.08')
    expect(formatPnl(0n)).toBe('0.00')
    // To the cent, money held or due is rounded down.
    expect(formatUsdc(12_374_999n, 2)).toBe('1.24')
    expect(formatUsdc(wholeCents(12_374_999n), 2)).toBe('1.23')
    expect(wholeCents(12_300_000n)).toBe(12_300_000n)
  })
})
