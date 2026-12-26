/**
 * @jest-environment node
 */

/** Taking the money of a link (lib/claimMoney.ts), against a ledger that the test keeps. */
import { Asset, Keypair, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'

jest.mock('../txValidity', () => ({ ...jest.requireActual('../txValidity'), applyTxDeadline: async (builder: { setTimebounds(min: number, max: number): void }) => builder.setTimebounds(0, 1_900_000_000) }))

import { canTake, lookUp, takeMoney, type Looked } from '../claimMoney'
import { linkKey, type LinkAccount } from '../moneyLink'
import { getUsdcIssuer } from '@veil/sdk'

const sender = Keypair.random()
const link = linkKey(sender, 'testnet', '1')
const person = Keypair.random()
const L = link.publicKey()
const P = person.publicKey()
const ISSUER = getUsdcIssuer('testnet')
const OLD_ID = `${'0'.repeat(8)}${'ab'.repeat(32)}`

type Line = LinkAccount['balances'][number]
const xlm = (balance: string): Line => ({ asset_type: 'native', balance })
const usdc = (balance: string, issuer = ISSUER): Line => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance, limit: '1000.0000000', is_authorized: true })
const account = (id: string, balances: Line[], more: Partial<LinkAccount> = {}): LinkAccount => ({ account_id: id, sequence: '5', subentry_count: balances.length - 1, balances, signers: [{ key: id, weight: 1 }], ...more })
const linkAccount = (balances: Line[] = [usdc('5.0000000'), xlm('3.5000000')]) =>
  account(L, balances, { subentry_count: balances.length, signers: [{ key: sender.publicKey(), weight: 1 }, { key: L, weight: 1 }] })

// ── The ledger ─────────────────────────────────────────────────────────────

let accounts: Record<string, LinkAccount>
let balances: Record<string, { id: string; asset: string; amount: string; claimants: { destination: string }[] }>
/** Newest first, of accounts and of balances. */
let history: Record<string, Record<string, unknown>[]>
let sent: Transaction[]
/** What Horizon says to a transaction, and what it does to the ledger. */
let answers: ((tx: Transaction) => { status: number; body?: unknown } | 'no answer')[]
let asked: string[]
let down: boolean

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status })
const opsOf = (tx: Transaction) => tx.operations.map(({ type }) => type)
/** What a taking leaves behind when it lands. */
const land = (tx: Transaction) => {
  const merge = tx.operations.at(-1)! as unknown as { destination: string }
  delete accounts[L]
  delete balances[OLD_ID]
  history[L] = [
    { type: 'account_merge', account: L, into: merge.destination },
    ...(tx.operations.some(({ type }) => type === 'payment') ? [{ type: 'payment', to: merge.destination, amount: '5.0000000', asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER }] : []),
    ...(history[L] ?? []),
  ]
}
const refuse = (transaction: string) => () => ({ status: 400, body: { extras: { result_codes: { transaction } } } })
const lands = (tx: Transaction) => { land(tx); return { status: 200, body: { hash: tx.hash().toString('hex') } } }

const realFetch = globalThis.fetch
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'], advanceTimers: true })
  accounts = { [L]: linkAccount() }
  balances = {}
  history = { [L]: [{ type: 'set_options', signer_key: sender.publicKey() }, { type: 'create_account', account: L }] }
  sent = []
  answers = []
  asked = []
  down = false
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input)
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
    if (down) throw new TypeError('Failed to fetch')
    if (init?.method === 'POST') {
      const tx = TransactionBuilder.fromXDR(new URLSearchParams(String(init.body)).get('tx')!, Networks.TESTNET) as Transaction
      sent.push(tx)
      const answer = (answers.shift() ?? lands)(tx)
      if (answer === 'no answer') throw new TypeError('Failed to fetch')
      return json(answer.status, answer.body)
    }
    const [, kind, id, more] = url.pathname.split('/')
    if (kind === 'ledgers') return json(200, { _embedded: { records: [{ base_reserve_in_stroops: 5_000_000 }] } })
    if (kind === 'fee_stats') return json(200, { fee_charged: { p99: '20000' } })
    if (more === 'operations') {
      const all = history[id]
      if (!all) return json(404)
      return json(200, { _embedded: { records: url.searchParams.get('order') === 'asc' ? [...all].reverse() : all } })
    }
    const found = kind === 'accounts' ? accounts[id] : balances[id]
    return found ? json(200, found) : json(404)
  }) as typeof fetch
})
afterEach(() => {
  jest.useRealTimers()
  globalThis.fetch = realFetch
})

/** Lets `ms` go by, with everything that is asked meanwhile. */
async function goesBy(ms: number) {
  for (let gone = 0; gone < ms; gone += 500) {
    await jest.advanceTimersByTimeAsync(500)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const look = (more = {}) => lookUp({ network: 'testnet', account: L, oldId: null, me: null, ...more })
const take = (more = {}) => takeMoney({ network: 'testnet', key: link, oldId: null, spending: person, ...more })

// ── Reading ────────────────────────────────────────────────────────────────

describe('what is in a link', () => {
  it('is read from the ledger, with who sent it', async () => {
    expect(await look()).toMatchObject({ found: { is: 'open', asset: 'USDC', amount: 50_000_000n, beside: 35_000_000n, sender: sender.publicKey() }, taker: null })
    accounts[L] = linkAccount([xlm('6.5000000')])
    expect((await look()).found).toMatchObject({ is: 'open', asset: 'XLM', amount: 65_000_000n, beside: 0n })
  })

  // Breaks: a coin that only calls itself USDC is shown to somebody as money.
  it('is not shown when it is another coin, or more than one', async () => {
    for (const other of [[usdc('5.0000000', Keypair.random().publicKey()), xlm('3.5000000')], [usdc('5.0000000'), usdc('1.0000000', sender.publicKey()), xlm('3.5000000')], [{ asset_type: 'liquidity_pool_shares', balance: '1.0000000' }, xlm('3.5000000')]]) {
      accounts[L] = linkAccount(other)
      expect((await look()).found).toEqual({ is: 'other-coin' })
    }
  })

  it('went to whoever closed the link', async () => {
    land({ operations: [{ type: 'payment' }, { type: 'accountMerge', destination: P }] } as unknown as Transaction)
    expect((await look()).found).toEqual({ is: 'gone', into: P, sender: sender.publicKey(), money: { asset: 'USDC', amount: 50_000_000n } })
  })

  it('is nothing known when the link was never made', async () => {
    accounts = {}
    history = {}
    expect((await look()).found).toEqual({ is: 'gone', into: null, sender: null, money: null })
  })

  // Breaks: a connection that dropped reads as "somebody took it".
  it('is not said when Stellar does not answer', async () => {
    down = true
    await expect(look()).rejects.toThrow()
  })
})

describe('whether this person can take it', () => {
  const can = async (taker: LinkAccount | null, balancesOfLink?: Line[]) => {
    if (balancesOfLink) accounts[L] = linkAccount(balancesOfLink)
    if (taker) accounts[P] = taker
    return canTake(await look({ me: P }), 'testnet')
  }
  it('yes, with no account of their own', async () => expect(await can(null)).toBe('yes'))
  it('no, when the XLM does not open one', async () => expect(await can(null, [usdc('5.0000000'), xlm('2.5000000')])).toBe('too-little'))
  it('yes, with an account, from the same link', async () => expect(await can(account(P, [xlm('5.0000000')]), [usdc('5.0000000'), xlm('2.5000000')])).toBe('yes'))
  it('no, when the issuer closed the coin to it', async () => expect(await can(account(P, [{ ...usdc('0.0000000'), is_authorized: false }, xlm('5.0000000')]))).toBe('closed-to-you'))
})

// ── Taking ─────────────────────────────────────────────────────────────────

describe('taking it', () => {
  it('sends one transaction, all of it to the person', async () => {
    const sending = jest.fn()
    expect(await take({ onSending: sending })).toEqual({ is: 'taken', hash: sent[0].hash().toString('hex') })
    expect(sent).toHaveLength(1)
    expect(sending).toHaveBeenCalledTimes(1)
    expect(sent[0].source).toBe(L)
    expect(opsOf(sent[0])).toEqual(['setOptions', 'createAccount', 'changeTrust', 'payment', 'changeTrust', 'accountMerge'])
    for (const op of sent[0].operations as { destination?: string }[]) if (op.destination) expect(op.destination).toBe(P)
  })

  // Breaks: the key of the link goes to a server.
  it('sends the key to nobody', async () => {
    await take()
    expect(JSON.stringify([asked, sent.map((tx) => tx.toXDR())])).not.toContain(link.secret())
    expect(sent[0].toEnvelope().toXDR().includes(link.rawSecretKey())).toBe(false)
  })

  // Breaks: "It did not go through" for money that came, or a second taking for a lost answer.
  it('asks the ledger when the answer was lost, and it was taken', async () => {
    answers = [(tx) => { land(tx); return 'no answer' }]
    expect(await take()).toMatchObject({ is: 'taken' })
    expect(sent).toHaveLength(1)
  })

  it('says that somebody was first', async () => {
    const other = Keypair.random().publicKey()
    answers = [() => { land({ operations: [{ type: 'accountMerge', destination: other }] } as unknown as Transaction); return { status: 504 } }]
    expect(await take()).toEqual({ is: 'gone', into: other })
  })

  it('says that the sender took it back', async () => {
    answers = [(tx) => { land({ operations: [{ type: 'accountMerge', destination: sender.publicKey() }] } as unknown as Transaction); return refuse('tx_no_source_account')() }]
    expect(await take()).toEqual({ is: 'gone', into: sender.publicKey() })
  })

  it('keeps asking until the transaction can no longer go through, and only then offers it again', async () => {
    const late = jest.fn()
    answers = [() => ({ status: 504 })]
    const started = Date.now()
    let end: unknown = null
    void take({ onLate: late }).then((is) => { end = is })
    await goesBy(60_000)
    expect(end).toBeNull()
    await goesBy(45_000)
    expect(end).toEqual({ is: 'refused' })
    expect(late).toHaveBeenCalledTimes(1)
    expect(asked.filter((one) => one === `GET /accounts/${L}`).length).toBeGreaterThan(20)
    expect(Date.now() - started).toBeGreaterThanOrEqual(90_000)
    expect(sent).toHaveLength(1)
  })

  // Breaks: the line drops, and the page says that nothing was taken.
  it('does not say how it ended while Stellar cannot be reached', async () => {
    answers = [(tx) => { land(tx); down = true; return 'no answer' }]
    let end: unknown = null
    void take().then((is) => { end = is })
    await goesBy(150_000)
    expect(end).toBeNull()
    down = false
    await goesBy(20_000)
    expect(end).toMatchObject({ is: 'taken' })
  })

  it('bids more once when the network asks for more, and no more than the link bears', async () => {
    answers = [refuse('tx_insufficient_fee')]
    expect(await take()).toMatchObject({ is: 'taken' })
    expect(sent.map(({ fee }) => fee)).toEqual(['600', '240000'])
    accounts[L] = linkAccount()
    sent = []
    answers = [refuse('tx_insufficient_fee'), refuse('tx_insufficient_fee')]
    expect(await take()).toEqual({ is: 'busy' })
    expect(sent).toHaveLength(2)
  })

  it('says so when Stellar refuses it and the money is still there', async () => {
    answers = [refuse('tx_failed')]
    expect(await take()).toEqual({ is: 'refused' })
  })

  it('asks for nothing that cannot work', async () => {
    accounts[L] = linkAccount([usdc('5.0000000'), xlm('2.5000000')])
    expect(await take()).toEqual({ is: 'too-little' })
    expect(sent).toHaveLength(0)
  })

  it('takes it back with the sender’s key', async () => {
    accounts[sender.publicKey()] = account(sender.publicKey(), [usdc('1.0000000'), xlm('9.0000000')])
    expect(await take({ spending: sender })).toMatchObject({ is: 'taken' })
    expect(opsOf(sent[0])).toEqual(['setOptions', 'payment', 'changeTrust', 'accountMerge'])
  })
})

// ── Links of the older kind ────────────────────────────────────────────────

describe('an older link', () => {
  const waiting = () => { balances[OLD_ID] = { id: OLD_ID, asset: `USDC:${ISSUER}`, amount: '5.0000000', claimants: [{ destination: L }, { destination: sender.publicKey() }] } }
  const old = { oldId: OLD_ID }
  beforeEach(() => {
    accounts = {}
    history = { [OLD_ID]: [{ type: 'create_claimable_balance', source_account: sender.publicKey(), sponsor: sender.publicKey() }] }
    waiting()
  })

  it('waits for its sender when somebody new opens it', async () => {
    const looked = await look(old)
    expect(looked.found).toMatchObject({ is: 'open', asset: 'USDC', amount: 50_000_000n, sender: sender.publicKey(), link: null })
    expect(canTake(looked, 'testnet')).toBe('not-ready')
    expect(await take(old)).toEqual({ is: 'not-ready' })
    expect(sent).toHaveLength(0)
  })

  it('is taken in one transaction once its account is open', async () => {
    accounts[L] = account(L, [xlm('3.5000000')])
    expect(canTake(await look(old), 'testnet')).toBe('yes')
    expect(await take(old)).toMatchObject({ is: 'taken' })
    expect(opsOf(sent[0]).slice(0, 3)).toEqual(['changeTrust', 'claimClaimableBalance', 'createAccount'])
  })

  it('is opened with the person’s own XLM for a moment when they have an account', async () => {
    accounts[P] = account(P, [xlm('5.0000000')])
    expect(canTake(await look({ ...old, me: P }), 'testnet')).toBe('lends')
    answers = [() => { accounts[L] = account(L, [xlm('2.2000000')]); return { status: 200, body: { hash: 'one' } } }]
    expect(await take(old)).toMatchObject({ is: 'taken' })
    expect(sent.map(opsOf)).toEqual([['createAccount'], ['changeTrust', 'claimClaimableBalance', 'changeTrust', 'payment', 'changeTrust', 'accountMerge']])
    expect(sent[0]).toMatchObject({ source: P, operations: [{ destination: L, startingBalance: '2.2000000' }] })
  })

  it('needs that XLM to be free', async () => {
    accounts[P] = account(P, [xlm('3.0000000')])
    expect(canTake(await look({ ...old, me: P }), 'testnet')).toBe('cannot-lend')
    expect(await take(old)).toEqual({ is: 'cannot-lend' })
    expect(sent).toHaveLength(0)
  })

  it('was taken back, or taken by somebody', async () => {
    balances = {}
    history[OLD_ID].unshift({ type: 'claim_claimable_balance', claimant: sender.publicKey() })
    expect((await look(old)).found).toMatchObject({ is: 'gone', into: sender.publicKey(), sender: sender.publicKey() })
    history[OLD_ID][0] = { type: 'claim_claimable_balance', claimant: L }
    history[L] = [{ type: 'account_merge', into: P }]
    expect((await look(old)).found).toMatchObject({ is: 'gone', into: P, sender: sender.publicKey() })
  })

  // Its sender made it ready and took the money back: the XLM is still on the link's account.
  it('gives the XLM that is left on its account', async () => {
    balances = {}
    accounts[L] = account(L, [xlm('3.5000000')])
    expect((await look(old)).found).toMatchObject({ is: 'open', asset: 'XLM', amount: 35_000_000n, old: null })
  })
})

it('has the network’s own reserve', async () => {
  const looked: Looked = await look()
  expect(looked.base).toBe(5_000_000n)
  expect(new Asset('USDC', ISSUER).getIssuer()).toBe(ISSUER)
})
