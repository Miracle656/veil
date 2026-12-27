/**
 * Swaps, payments by way of another coin and pools, as the network tells of them: the operations
 * of Horizon, and the transfers in the events of the RPC. The shapes and the amounts are those
 * of real transactions of November and December 2026. The accounts are the test's own, and the
 * hashes are made up. The app's tests read this too.
 */

export interface People {
  me: string
  exchange: string
  friend: string
  /** Whose offers on the exchange are taken, or the contract that a swap goes through. */
  other: string
  issuer: string
}

/** A coin as the events name it: "native", or its code and its issuer. */
export const XLM = 'native'
export const USDC = 'USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'

export interface Transfer {
  /** The place of its operation in the transaction, from 0. */
  operation: number
  from: string
  to: string
  coin: string
  units: bigint
  /** What the event says of the address that was paid: its number, or the message of the transaction. */
  noted?: string | bigint
}

export interface Operation {
  id: string
  paging_token: string
  type: string
  created_at: string
  transaction_hash: string
  from?: string
  to?: string
  amount?: string
  [field: string]: unknown
}

export interface Told {
  ledger: number
  hash: string
  at: string
  /** In the order of the transaction. Horizon gives them newest first. */
  operations: Operation[]
  transfers: Transfer[]
}

const operationId = (ledger: number, place: number) => ((BigInt(ledger) << 32n) + 4096n + BigInt(place)).toString()
const words = (units: bigint) => `${units / 10_000_000n}.${(units % 10_000_000n).toString().padStart(7, '0')}`
const asset = (coin: string, prefix = '') => {
  const [code, issuer] = coin.split(':')
  return coin === XLM
    ? { [`${prefix}asset_type`]: 'native' }
    : { [`${prefix}asset_type`]: 'credit_alphanum4', [`${prefix}asset_code`]: code, [`${prefix}asset_issuer`]: issuer }
}

type Done = { type: string; [field: string]: unknown }

/** A transaction whose operations are these. */
function transaction(ledger: number, ops: Done[], transfers: Transfer[]): Told {
  const hash = ledger.toString(16).padStart(64, '0')
  const at = new Date(1_797_300_000_000 + (ledger - 66_000_000) * 5_000).toISOString()
  const operations = ops.map((op, i) => {
    const id = operationId(ledger, i + 1)
    return { id, paging_token: id, transaction_successful: true, created_at: at, transaction_hash: hash, ...op }
  })
  return { ledger, hash, at, operations, transfers }
}

export const payment = (from: string, to: string, coin: string, units: bigint, more: object = {}) => ({ type: 'payment', source_account: from, from, to, ...asset(coin), amount: words(units), ...more })

/** One coin for another, with whoever offers it. */
interface Step {
  gives: string
  gets: string
  /** What each offer took, and what it gave for that. */
  offers: readonly (readonly [bigint, bigint])[]
}
/** Several steps are one after the other, with a coin in between that only passes through. */
interface Trade {
  from: string
  to: string
  steps: readonly Step[]
}

const sum = ({ offers }: Step, side: 0 | 1) => offers.reduce((so, offer) => so + offer[side], 0n)

function pathPayment({ from, to, steps }: Trade, kind = 'path_payment_strict_send') {
  const [first, last] = [steps[0], steps[steps.length - 1]]
  return { type: kind, source_account: from, from, to, ...asset(last.gets), amount: words(sum(last, 1)), path: [], source_amount: words(sum(first, 0)), destination_min: words((sum(last, 1) * 199n) / 200n), ...asset(first.gives, 'source_') }
}

/** Its events: each offer that is taken, there and back, and then the whole of what came, to whoever gets it. */
function pathTransfers({ from, to, steps }: Trade, other: string, noted: string): Transfer[] {
  const last = steps[steps.length - 1]
  return [
    ...steps.flatMap(({ gives, gets, offers }) =>
      offers.flatMap(([took, gave]) => [
        { operation: 0, from, to: other, coin: gives, units: took },
        { operation: 0, from: other, to: from, coin: gets, units: gave },
      ]),
    ),
    { operation: 0, from, to, coin: last.gets, units: sum(last, 1), noted },
  ]
}

const MESSAGE = 'SoroswapAggregator-0a1b2c3d4'

/** 152,277.8529544 XLM for 16,756.9687175 USDC. 0.1% of it is a payment to the exchange. It took 24 offers. */
export function swapWithTenth({ me, exchange, other }: People, ledger = 66_000_100): Told {
  const offers: Step['offers'] = [
    [8807941n, 973156n], [451372290n, 49869732n], [10506293n, 1160583n], [9990000000n, 1103399496n], [19200000000n, 2119968000n], [265566703n, 29322498n],
    [93775n, 10354n], [50000000000n, 5520335000n], [40009999990n, 4415971716n], [200000000n, 22070380n], [452697297743n, 49950000000n], [3803068192n, 419606585n],
    [3300000000n, 363801570n], [2268450225n, 250000000n], [60000000000n, 6612054600n], [24000000000n, 2644821840n], [12000000000n, 1322410920n], [20882370762n, 2300583919n],
    [12180706330n, 1341905784n], [37184988364n, 4096000000n], [272573274n, 30000000n], [6780099999n, 745812356n], [454545450n, 50000000n], [765295303684n, 84179608686n],
  ]
  const trade: Trade = { from: me, to: me, steps: [{ gives: XLM, gets: USDC, offers }] }
  return transaction(
    ledger,
    [pathPayment(trade), payment(me, exchange, XLM, 1522778529n)],
    [...pathTransfers(trade, other, MESSAGE), { operation: 1, from: me, to: exchange, coin: XLM, units: 1522778529n, noted: MESSAGE }],
  )
}

/** 9.3735629 USDC for 80.662623 XLM. 0.25% of it is a payment to the exchange, whose address has a number. */
export function swapWithQuarter({ me, exchange, other }: People, ledger = 66_000_200, beside: { op: Done; transfer: Omit<Transfer, 'operation'> }[] = []): Told {
  const trade: Trade = { from: me, to: me, steps: [{ gives: USDC, gets: XLM, offers: [[93500470n, 806619157n], [820n, 7073n]] }] }
  return transaction(
    ledger,
    [pathPayment(trade), payment(me, exchange, USDC, 234339n, { to_muxed: 'M…', to_muxed_id: '15266350798' }), ...beside.map(({ op }) => op)],
    [
      ...pathTransfers(trade, other, MESSAGE),
      { operation: 1, from: me, to: exchange, coin: USDC, units: 234339n, noted: 15266350798n },
      ...beside.map(({ transfer }, i) => ({ operation: i + 2, ...transfer })),
    ],
  )
}

/** The same swap, and in the same transaction 5 USDC to a friend. */
export const swapAndFriend = (people: People, ledger?: number, units = 50000000n, coin = USDC): Told =>
  swapWithQuarter(people, ledger, [{ op: payment(people.me, people.friend, coin, units), transfer: { from: people.me, to: people.friend, coin, units } }])

type Move = Omit<Transfer, 'operation'>

/** A contract call that moves these. Horizon lists each of them with the call, and the network has an event for each. */
export function contractCall(me: string, moves: Move[], ledger = 66_000_700): Told {
  const changes = moves.map(({ from, to, coin, units, noted }) => ({ ...asset(coin), type: 'transfer', from, to, amount: words(units), ...(noted !== undefined && { destination_muxed_id: String(noted) }) }))
  return transaction(
    ledger,
    [{ type: 'invoke_host_function', source_account: me, function: 'HostFunctionTypeHostFunctionTypeInvokeContract', asset_balance_changes: changes }],
    moves.map((one) => ({ operation: 0, ...one })),
  )
}

const move = (from: string, to: string, coin: string, units: bigint, noted?: bigint): Move => ({ from, to, coin, units, ...(noted !== undefined && { noted }) })

/** 18 XLM for 2.0986253 USDC through a contract, which takes its 1% itself. */
export function swapByContract({ me, exchange, other }: People, ledger = 66_000_300): Told {
  const told = contractCall(me, [
    move(me, other, XLM, 180000000n), move(other, exchange, XLM, 1800000n), move(other, 'its router', XLM, 178200000n), move('its router', 'a pool', XLM, 178200000n),
    move('a pool', 'its router', USDC, 20986253n), move('its router', other, USDC, 20986253n), move(other, me, USDC, 20986253n),
  ], ledger)
  return { ...told, transfers: told.transfers.filter(({ from, to }) => from === me || to === me) }
}

/** What contract calls move for the person who makes them. `other` is the contract, and `exchange` another one. The sums of the first two are those of real calls. */
export const CALLS = {
  /** 274.5153571 USDC for XLM, which came in two parts. */
  inParts: ({ me, other }: People): Move[] => [move(me, other, USDC, 2745153571n), move(other, me, XLM, 22703771092n), move(other, me, XLM, 928525892n)],
  /** A friend gets 568.3743568 USDC, for XLM. Two others are paid for that, and a part of the XLM comes back. */
  paysInAnotherCoin: ({ me, other, exchange, friend, issuer }: People): Move[] => [
    move(me, exchange, XLM, 87682868n), move(me, issuer, XLM, 399444180n), move(me, other, XLM, 48225577916n), move(other, me, XLM, 483708266n), move(other, me, USDC, 5683743568n), move(me, friend, USDC, 5683743568n),
  ],
  givesBack: ({ me, other, exchange }: People): Move[] => [move(me, other, XLM, 180000000n), move(other, me, USDC, 20986253n), move(exchange, me, XLM, 5000000n)],
  takesTwoForOne: ({ me, other, issuer }: People): Move[] => [move(me, other, XLM, 180000000n), move(other, me, USDC, 20986253n), move(me, other, `AQUA:${issuer}`, 30000000n)],
  givesTwoForOne: ({ me, other, issuer }: People): Move[] => [move(me, other, XLM, 180000000n), move(other, me, USDC, 20986253n), move(other, me, `AQUA:${issuer}`, 30000000n)],
  putsInTwo: ({ me, other }: People): Move[] => [move(me, other, USDC, 1000000000n), move(me, other, XLM, 8000000000n)],
  paysThree: ({ me, other, friend, exchange }: People): Move[] => [move(me, friend, USDC, 50000000n), move(me, other, USDC, 30000000n), move(me, exchange, USDC, 20000000n), move(me, friend, USDC, 10000000n)],
  /** Of what a swap brought, a friend gets the most at once. */
  swapsAndPays: ({ me, other, friend }: People): Move[] => [move(me, other, XLM, 180000000n), move(other, me, USDC, 20986253n), move(me, friend, USDC, 20000000n)],
  /** Out of one contract and into another. */
  movesOn: ({ me, other, exchange }: People): Move[] => [move(other, me, USDC, 2107798n), move(me, exchange, USDC, 2107798n)],
  givesAllBack: ({ me, other }: People): Move[] => [move(me, other, XLM, 44812307n), move(other, me, XLM, 44812307n)],
}

/** `from` pays 22.82 EURZ, and 24.6443494 USDZ arrive at `to`. */
export function byWayOfAnotherCoin({ from, to, other, issuer }: { from: string; to: string } & Pick<People, 'other' | 'issuer'>, ledger = 66_000_400, kind?: string): Told {
  const trade: Trade = { from, to, steps: [{ gives: `EURZ:${issuer}`, gets: `USDZ:${issuer}`, offers: [[228199999n, 246443493n], [1n, 1n]] }] }
  return transaction(ledger, [pathPayment(trade, kind)], pathTransfers(trade, other, 'rent'))
}

/** `from` pays 10,005 BTCZ, which are USDZ and then USDC on the way, and 88.6315811 ZARZ arrive at `to`. One of the offers was so small that it gave nothing. */
export function byWayOfThreeCoins({ from, to, other, issuer }: { from: string; to: string } & Pick<People, 'other' | 'issuer'>, ledger = 66_000_600): Told {
  const [BTCZ, USDZ, ZARZ] = ['BTCZ', 'USDZ', 'ZARZ'].map((code) => `${code}:${issuer}`)
  const steps: Step[] = [
    { gives: BTCZ, gets: USDZ, offers: [[100049999670n, 49783871n], [330n, 0n]] },
    { gives: USDZ, gets: USDC, offers: [[49783871n, 49745478n]] },
    { gives: USDC, gets: ZARZ, offers: [[49745478n, 886315811n]] },
  ]
  return transaction(ledger, [pathPayment({ from, to, steps })], pathTransfers({ from, to, steps }, other, 'rent'))
}

/** 1.6334094 XLM and 999.9999412 AQUA into one of Stellar's own pools, whose address is `pool`, or 4.1055105 XLM and 2,499.2961646 AQUA out of it. */
export function poolMove({ me, issuer }: People, pool: string, way: 'in' | 'out', ledger = 66_000_500): Told {
  const sums = [XLM, `AQUA:${issuer}`].map((coin, i) => ({ coin, units: (way === 'in' ? [16334094n, 9999999412n] : [41055105n, 24992961646n])[i] }))
  const [type, reserves] = way === 'in' ? ['liquidity_pool_deposit', 'reserves_deposited'] : ['liquidity_pool_withdraw', 'reserves_received']
  const [from, to] = way === 'in' ? [me, pool] : [pool, me]
  return transaction(
    ledger,
    [{ type, source_account: me, liquidity_pool_id: 'ab'.repeat(32), [reserves]: sums.map(({ coin, units }) => ({ asset: coin, amount: words(units) })) }],
    sums.map((one) => ({ operation: 0, from, to, ...one })),
  )
}
