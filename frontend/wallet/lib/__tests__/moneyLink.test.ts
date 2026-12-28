/**
 * @jest-environment node
 */

/** The transactions of a money link (lib/moneyLink.ts): its key, making it, taking it and taking it back. */
import { Asset, Keypair, Networks, StrKey, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk'

import { START, START_FOR_WALLET, amountUnits, contentOf, linkCode, linkKey, linkUrl, makeTx, markOf, sequenceOf, signLink, takeTx, type LinkAccount } from '../moneyLink'
import { readClaimLink } from '../claimLink'

const spending = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7))
const NUMBER = '27707000000000001'
const link = linkKey(spending, 'testnet', NUMBER)
const person = Keypair.random()
const USDC = new Asset('USDC', Keypair.random().publicKey())
const BASE = 5_000_000n
const UNTIL = 1_900_000_000
const PASS = Networks.TESTNET

type Line = LinkAccount['balances'][number]
const xlm = (balance: string, more: Partial<Line> = {}): Line => ({ asset_type: 'native', balance, buying_liabilities: '0.0000000', selling_liabilities: '0.0000000', ...more })
const usdc = (balance: string, more: Partial<Line> = {}): Line => ({
  asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC.getIssuer(), balance, limit: '922337203685.4775807', buying_liabilities: '0.0000000', is_authorized: true, ...more,
})
const account = (id: string, balances: Line[], more: Partial<LinkAccount> = {}): LinkAccount => ({
  account_id: id, sequence: '100', subentry_count: balances.length - 1, num_sponsoring: 0, num_sponsored: 0, balances, signers: [{ key: id, weight: 1 }], ...more,
})
const linkAccount = (balances: Line[], signers = [{ key: spending.publicKey(), weight: 1 }]) =>
  account(link.publicKey(), balances, { subentry_count: balances.length - 1 + signers.length, signers: [...signers, { key: link.publicKey(), weight: 1 }] })
const usdcLink = (start = '3.5000000') => linkAccount([usdc('5.0000000'), xlm(start)])

const take = (more: Partial<Parameters<typeof takeTx>[0]> = {}) =>
  takeTx({ link: usdcLink(), taker: null, to: person.publicKey(), base: BASE, feeEach: '100000', passphrase: PASS, until: UNTIL, ...more })
/** What the finished bytes say, in short. */
const said = (tx: Transaction) => {
  const read = TransactionBuilder.fromXDR(tx.toXDR(), PASS) as Transaction
  return read.operations.map((op: Operation) => {
    const by = op.source === person.publicKey() ? 'person ' : ''
    switch (op.type) {
      case 'createAccount': return `${by}opens ${op.destination === person.publicKey() ? 'person' : 'other'} with ${op.startingBalance}`
      case 'changeTrust': return `${by}${op.limit === '0.0000000' ? 'turns the coin off' : 'turns the coin on'}`
      case 'payment': return `${by}pays ${op.destination === person.publicKey() ? 'person' : 'other'} ${op.amount} ${op.asset.getCode()}`
      case 'setOptions': return `${by}signer ${(op.signer as { weight?: number } | undefined)?.weight}`
      case 'accountMerge': return `${by}closes into ${op.destination === person.publicKey() ? 'person' : 'other'}`
      case 'claimClaimableBalance': return `${by}claims`
      default: return `${by}${op.type}`
    }
  })
}
const signedBy = (tx: Transaction, key: Keypair) => tx.signatures.some((one) => key.verify(tx.hash(), one.signature()))

describe('the key of a link', () => {
  // Breaks: the app and the website make two different links, and the sender finds neither of them again.
  it('is the one that the app makes of the same spending key and number', () => {
    expect(link.publicKey()).toBe('GDDAUTH33CVZJGWHRDHVQ76GBL5Y5HLFDP4PETDONFRCHRLTF65SABG2')
    expect(linkKey(spending, 'mainnet', NUMBER).publicKey()).toBe('GBBC7TML6X7BVPAFSAXAVNAYKSKAS5PAFJ5NPR6F7N4JCU6C5FKQEX2P')
    expect(linkCode(spending, 'testnet', NUMBER)).toBe('9hb49quAnHYENiZW69YDuPR65')
    expect(linkCode(spending, 'mainnet', NUMBER)).toBe('5v9cmkFT11VW1CFFTQmSmBDoR')
  })

  it('is another one for the next number, and for another spending key', () => {
    const keys = [link, linkKey(spending, 'testnet', '27707000000000002'), linkKey(person, 'testnet', NUMBER)].map((key) => key.publicKey())
    expect(new Set(keys).size).toBe(3)
  })

  it('has its number in the note on its account, there and back', () => {
    expect(markOf(NUMBER)).toBe('7ktb82ygjcx.useveilapp.xyz')
    expect(sequenceOf(markOf(NUMBER))).toBe(NUMBER)
    // The longest number there is still fits in 32 characters.
    expect(markOf((2n ** 63n - 1n).toString()).length).toBeLessThanOrEqual(32)
    for (const other of [undefined, null, '', 'useveilapp.xyz', 'x.example.com', 'A.useveilapp.xyz', 'a.b.useveilapp.xyz']) expect(sequenceOf(other)).toBeNull()
  })
})

describe('making a link', () => {
  const from = account(spending.publicKey(), [usdc('50.0000000'), xlm('20.0000000')], { sequence: (BigInt(NUMBER) - 1n).toString() })
  const make = (asset: Asset, amount: string) =>
    makeTx({ account: from, spending, network: 'testnet', passphrase: PASS, asset, amount: amountUnits(amount), fee: '100000', until: UNTIL })

  it('opens the link’s account with the money, 3.5 XLM and the sender as a second signer', () => {
    const { tx, link: made } = make(USDC, '5')
    expect(made.publicKey()).toBe(link.publicKey())
    expect(tx.sequence).toBe(NUMBER)
    const [opens, trusts, pays, options] = tx.operations as [Operation.CreateAccount, Operation.ChangeTrust, Operation.Payment, Operation.SetOptions]
    expect([opens.destination, opens.startingBalance, opens.source]).toEqual([link.publicKey(), '3.5000000', undefined])
    expect([trusts.type, trusts.source]).toEqual(['changeTrust', link.publicKey()])
    expect([pays.destination, pays.amount, pays.source]).toEqual([link.publicKey(), '5.0000000', undefined])
    expect(options.signer).toMatchObject({ ed25519PublicKey: spending.publicKey(), weight: 1 })
    expect(options.homeDomain).toBe(markOf(NUMBER))
    expect(signedBy(tx, spending) && signedBy(tx, link)).toBe(true)
  })

  it('puts 1.5 XLM beside the amount for a link of XLM', () => {
    const { tx } = make(Asset.native(), '5')
    expect(tx.operations.map((op) => op.type)).toEqual(['createAccount', 'setOptions'])
    expect((tx.operations[0] as Operation.CreateAccount).startingBalance).toBe('6.5000000')
  })
})

describe('a link for somebody who has a wallet', () => {
  it('has 0.6 XLM beside the money, and the sender keeps the reserve of its account', () => {
    const { tx } = makeTx({ account: { account_id: spending.publicKey(), sequence: '1' }, spending, network: 'testnet', passphrase: PASS, asset: USDC, amount: 1n, forNew: false, fee: '100', until: UNTIL })
    expect(tx.operations.map((op) => op.type)).toEqual(['beginSponsoringFutureReserves', 'createAccount', 'changeTrust', 'payment', 'setOptions', 'endSponsoringFutureReserves'])
    expect((tx.operations[1] as Operation.CreateAccount).startingBalance).toBe('0.6000000')
    expect(START_FOR_WALLET).toBe(6_000_000n)
  })

  it('is taken by an account, and is too little for somebody who has none', () => {
    // Four reserves are kept by the sender: two for the account, one for the coin, one for the signature.
    const kept = account(link.publicKey(), [usdc('5.0000000'), xlm('0.6000000')], {
      subentry_count: 2, num_sponsored: 4, signers: [{ key: spending.publicKey(), weight: 1, sponsor: spending.publicKey() }, { key: link.publicKey(), weight: 1 }],
    })
    expect(said(take({ link: kept, taker: account(person.publicKey(), [xlm('1.0000000')]) }))).toEqual([
      'signer 0', 'pays person 0.5000000 XLM', 'person turns the coin on', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person',
    ])
    expect(() => take({ link: kept })).toThrow(expect.objectContaining({ code: 'too-little' }))
  })
})

describe('taking a link', () => {
  // Breaks: a new person gets nothing, because the sender's signature keeps 0.5 XLM of the link locked.
  it('opens an account for somebody who has none, and everything goes to them', () => {
    const tx = take()
    expect(said(tx)).toEqual(['signer 0', 'opens person with 1.5000000', 'person turns the coin on', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person'])
    // The link pays, so nobody needs XLM of their own and the second of two pays nothing.
    expect([tx.source, tx.sequence, tx.fee]).toEqual([link.publicKey(), '101', '600000'])
    expect(tx.timeBounds).toEqual({ minTime: '0', maxTime: String(UNTIL) })
  })

  it('opens an account for a link of XLM', () => {
    expect(said(take({ link: linkAccount([xlm('6.5000000')]) }))).toEqual(['signer 0', 'opens person with 1.0000000', 'closes into person'])
  })

  it('turns the coin on for an account that has XLM to spare', () => {
    expect(said(take({ taker: account(person.publicKey(), [xlm('5.0000000')]) }))).toEqual(['signer 0', 'person turns the coin on', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person'])
  })

  it('gives an account the reserve that it is short of', () => {
    expect(said(take({ taker: account(person.publicKey(), [xlm('1.2000000')]) }))[1]).toBe('pays person 0.3000000 XLM')
    // What its open offers would sell is not free either.
    expect(said(take({ taker: account(person.publicKey(), [xlm('2.0000000', { selling_liabilities: '1.0000000' })]) }))[1]).toBe('pays person 0.5000000 XLM')
  })

  it('needs nothing of an account that holds the coin', () => {
    const tx = take({ taker: account(person.publicKey(), [usdc('1.0000000'), xlm('5.0000000')]) })
    expect(said(tx)).toEqual(['signer 0', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person'])
  })

  it('raises a limit that is too low, counting what is on its way in', () => {
    const full = (more: Partial<Line>) => said(take({ taker: account(person.publicKey(), [usdc('1.0000000', more), xlm('5.0000000')]) }))
    expect(full({ limit: '5.9999999' })).toContain('person turns the coin on')
    expect(full({ limit: '6.0000000' })).not.toContain('person turns the coin on')
    expect(full({ limit: '6.0000000', buying_liabilities: '0.0000001' })).toContain('person turns the coin on')
  })

  // Breaks: somebody is asked for their passkey for something that Stellar refuses.
  it('says before anything is signed that the XLM does not reach', () => {
    const short = (start: string, feeEach = '100000') => {
      try { take({ link: usdcLink(start), feeEach }); return null } catch (error) { return error as { code: string; short: bigint } }
    }
    expect(short('3.0000000')).toMatchObject({ code: 'too-little', short: 600_000n })
    expect(short('3.0600000')).toBeNull()
    // The highest bid that 3.5 XLM bears.
    expect(short('3.5000000', '833333')).toBeNull()
    expect(short('3.5000000', '833334')).toMatchObject({ code: 'too-little' })
  })

  it('takes off every kind of signer that an account can have', () => {
    const keys = [spending.publicKey(), StrKey.encodeSha256Hash(Buffer.alloc(32, 1)), StrKey.encodePreAuthTx(Buffer.alloc(32, 2))]
    const from = linkAccount([usdc('5.0000000'), xlm('4.5000000')], keys.map((key) => ({ key, weight: 1 })))
    const tx = take({ link: from })
    const off = tx.operations.slice(0, 3).map((one) => (one as unknown as { signer: Record<string, unknown> }).signer)
    expect(off).toEqual([
      expect.objectContaining({ ed25519PublicKey: spending.publicKey(), weight: 0 }),
      expect.objectContaining({ sha256Hash: Buffer.alloc(32, 1), weight: 0 }),
      expect.objectContaining({ preAuthTx: Buffer.alloc(32, 2), weight: 0 }),
    ])
  })

  it('says when the issuer has closed the coin to the account', () => {
    expect(() => take({ taker: account(person.publicKey(), [usdc('0.0000000', { is_authorized: false }), xlm('5.0000000')]) })).toThrow(expect.objectContaining({ code: 'closed-to-you' }))
  })

  it('takes a link of the older kind with the balance claimed inside', () => {
    const old = { id: `${'0'.repeat(8)}${'ab'.repeat(32)}`, asset: USDC, amount: amountUnits('5') }
    const bare = account(link.publicKey(), [xlm('3.5000000')])
    expect(said(take({ link: bare, old }))).toEqual(['turns the coin on', 'claims', 'opens person with 1.5000000', 'person turns the coin on', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person'])
    // 2.2 XLM do for somebody who has an account.
    expect(said(take({ link: account(link.publicKey(), [xlm('2.2000000')]), old, taker: account(person.publicKey(), [xlm('3.0000000')]) }))).toEqual(['turns the coin on', 'claims', 'person turns the coin on', 'pays person 5.0000000 USDC', 'turns the coin off', 'closes into person'])
  })
})

describe('signing it', () => {
  // Breaks: Stellar refuses a signature that is not needed, tx_bad_auth_extra.
  it('has the person’s signature only when an operation is theirs', () => {
    const opens = signLink(take(), link, person)
    expect([signedBy(opens, link), signedBy(opens, person), opens.signatures.length]).toEqual([true, true, 2])
    const holds = signLink(take({ taker: account(person.publicKey(), [usdc('1.0000000'), xlm('5.0000000')]) }), link, person)
    expect([signedBy(holds, link), holds.signatures.length]).toEqual([true, 1])
  })

  it('needs the spending key alone to take it back', () => {
    const back = signLink(take({ to: spending.publicKey(), taker: account(spending.publicKey(), [usdc('1.0000000'), xlm('5.0000000')]) }), null, spending)
    expect([signedBy(back, spending), back.signatures.length]).toEqual([true, 1])
  })
})

describe('what is on it', () => {
  it('is its XLM and its coin', () => {
    expect(contentOf(usdcLink())).toEqual({ xlm: 35_000_000n, coin: { asset: USDC, amount: 50_000_000n }, coins: 1 })
    expect(contentOf(linkAccount([xlm('6.5000000')]))).toEqual({ xlm: 65_000_000n, coin: null, coins: 0 })
  })

  it('counts what is no coin at all, such as a share of a pool', () => {
    expect(contentOf(linkAccount([{ asset_type: 'liquidity_pool_shares', balance: '1.0000000' }, xlm('6.5000000')]))).toMatchObject({ coin: null, coins: 1 })
  })
})

// Breaks: a server reads the key or the note of a link, or the link leads to another account than the one with the money.
it('writes the code and the note behind the #, and the code leads to the link’s account', () => {
  const { link: made, code } = makeTx({ account: { account_id: spending.publicKey(), sequence: (BigInt(NUMBER) - 1n).toString() }, spending, network: 'mainnet', passphrase: Networks.PUBLIC, asset: USDC, amount: 1n, fee: '100', until: UNTIL })
  expect(code).toBe('5v9cmkFT11VW1CFFTQmSmBDoR')
  const url = new URL(linkUrl(code, 'mainnet', 'For the taxi & tea'))
  expect(url.origin + url.pathname + url.search).toBe('https://app.useveilapp.xyz/m')
  expect(url.hash).toBe(`#${code}.For_the_taxi_%26_tea`)
  const back = readClaimLink(url.href)
  expect(back).toMatchObject({ ok: true, network: 'mainnet', account: made.publicKey(), note: 'For the taxi & tea' })
})
