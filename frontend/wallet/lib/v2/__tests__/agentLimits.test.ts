/**
 * @jest-environment node
 */

import { Keypair, SorobanDataBuilder, StrKey, xdr } from '@stellar/stellar-sdk'
import { MAX_ALLOWANCE_RECIPIENTS } from '@veil/v2'

import { HEADER_PAYMENT_REQUIRED, HEADER_PAYMENT_SIGNATURE, decodeX402Header, encodeX402Header } from '../../x402'
import { readPaymentRequest } from '../../x402Facilitator'
import { shopPaymentRequired, shopRequirement } from '../../x402Shop'
import { MAX_QUESTION_CHARS, type BuyOutcome } from '../../agentAssistant'
import {
  ASSISTANT_PATH,
  ASSISTANT_QUESTION_CHARS,
  MAX_LIMIT_XLM,
  SHOP_NAMES,
  agentBuys,
  askAssistant,
  buyOutcome,
  checkNewRecipient,
  parseLimit,
  refusingContract,
  shopApiUrl,
  whyRefused,
  type AssistantStep,
} from '../agentLimits'
import { V2_TESTNET } from '../config'
import { xlmContract, type Session } from '../test'

/**
 * What prepareCall throws when the wallet's signature check fails inside a
 * policy: the network's reason, then the contract errors from its events.
 */
const refusedWith = (code: number) =>
  `The wallet's signatures were refused: HostError: Error(Auth, InvalidAction) (Error(Contract, #${code}))`

describe('whyRefused', () => {
  it('names the refusal behind each contract error the agent can meet', () => {
    expect(whyRefused(refusedWith(4203))).toEqual({ refusal: 'not-listed', code: 4203 })
    expect(whyRefused(refusedWith(3221))).toEqual({ refusal: 'over-limit', code: 3221 })
    expect(whyRefused(refusedWith(3002))).toEqual({ refusal: 'wrong-key', code: 3002 })
    expect(whyRefused(refusedWith(3000))).toEqual({ refusal: 'no-key', code: 3000 })
  })

  it('finds the error among others, and when it is the whole reason', () => {
    expect(whyRefused('The wallet\'s signatures were refused: HostError: Error(Auth, InvalidAction) (Error(Contract, #9), Error(Contract, #4203))')?.code).toBe(4203)
    expect(whyRefused('The network refused this call: HostError: Error(Contract, #3221)')?.code).toBe(3221)
  })

  // Breaks: a network that cannot be reached would be shown as the wallet saying no.
  it('is null for anything that is not the wallet refusing', () => {
    expect(whyRefused('The network could not be reached. Try again.')).toBeNull()
    expect(whyRefused("Veil's fee payer did not submit this call (HTTP 502).")).toBeNull()
    expect(whyRefused(refusedWith(1))).toBeNull()
    expect(whyRefused('Error(Contract, #42030)')).toBeNull()
  })
})

// Breaks: the screen's proof of a refusal links a contract that did not refuse it.
it('names the contract behind each refusal', () => {
  const visit = { deployment: V2_TESTNET, main: { address: StrKey.encodeContract(Buffer.alloc(32, 3)) } } as unknown as Session
  expect(refusingContract(visit, 'not-listed')).toEqual({ part: 'list', address: V2_TESTNET.recipientAllowlistPolicy })
  expect(refusingContract(visit, 'over-limit')).toEqual({ part: 'daily limit', address: V2_TESTNET.spendingLimitPolicy })
  expect(refusingContract(visit, 'wrong-key')).toEqual({ part: 'wallet', address: visit.main!.address })
  expect(refusingContract(visit, 'no-key')).toEqual({ part: 'wallet', address: visit.main!.address })
})

describe('parseLimit', () => {
  it('takes an amount of XLM above zero, up to the most the test wallet allows', () => {
    expect(parseLimit(' 5 ')).toEqual({ ok: true, value: 5 })
    expect(parseLimit('0.5')).toEqual({ ok: true, value: 0.5 })
    expect(parseLimit(String(MAX_LIMIT_XLM))).toEqual({ ok: true, value: MAX_LIMIT_XLM })
  })

  it('refuses nothing, zero, too much, too many decimals and words', () => {
    for (const text of ['', '0', '0.0', String(MAX_LIMIT_XLM + 1), '1.12345678', 'five', '-1', '1e3']) {
      expect(parseLimit(text).ok).toBe(false)
    }
  })
})

describe('checkNewRecipient', () => {
  const g = Keypair.random().publicKey()
  const c = StrKey.encodeContract(Buffer.alloc(32, 9))

  it('takes an account or a contract address, trimmed', () => {
    expect(checkNewRecipient(` ${g} `, [])).toEqual({ ok: true, value: g })
    expect(checkNewRecipient(c, [g])).toEqual({ ok: true, value: c })
  })

  // Breaks: the policy compares base addresses, so a muxed one would never match a payment.
  it('refuses a muxed address and says to use its base', () => {
    const muxed = StrKey.encodeMed25519PublicKey(Buffer.concat([StrKey.decodeEd25519PublicKey(g), Buffer.alloc(8, 1)]))
    const checked = checkNewRecipient(muxed, [])
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.reason).toMatch(/base address/)
  })

  it('refuses what is not an address, one already listed, and a full list', () => {
    expect(checkNewRecipient('', []).ok).toBe(false)
    expect(checkNewRecipient('GABC', []).ok).toBe(false)
    expect(checkNewRecipient(g, [g])).toEqual({ ok: false, reason: 'That address is already on the list.' })
    const full = Array.from({ length: MAX_ALLOWANCE_RECIPIENTS }, () => Keypair.random().publicKey())
    expect(checkNewRecipient(g, full).ok).toBe(false)
  })
})

it('makes a few shops with names of their own', () => {
  expect(new Set(SHOP_NAMES).size).toBe(SHOP_NAMES.length)
  expect(SHOP_NAMES.length).toBeGreaterThanOrEqual(2)
})

describe('agentBuys: the agent buys from a shop over x402', () => {
  const LATEST = 5_000_000
  const ORIGIN = 'http://localhost:3100'
  const wallet = StrKey.encodeContract(Buffer.alloc(32, 3))
  const shop = { name: 'Cafe', address: Keypair.random().publicKey() }

  const session = (simulation: unknown) =>
    ({
      deployment: V2_TESTNET,
      server: {
        getLatestLedger: async () => ({ id: 'latest', sequence: LATEST, protocolVersion: 23 }),
        simulateTransaction: jest.fn(async () => simulation),
      },
      main: { address: wallet, quantumPublicKey: new Uint8Array(0) },
      allowance: { helper: Keypair.random(), ruleId: 2 },
    }) as unknown as Session

  const passes = {
    _parsed: true,
    id: '1',
    latestLedger: LATEST,
    events: [],
    transactionData: new SorobanDataBuilder(),
    minResourceFee: '100',
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
    cost: { cpuInsns: '0', memBytes: '0' },
  }
  const refuses = (code: number) => ({
    _parsed: true,
    id: '1',
    latestLedger: LATEST,
    error: 'HostError: Error(Auth, InvalidAction)',
    events: [
      new xdr.DiagnosticEvent({
        inSuccessfulContractCall: false,
        event: new xdr.ContractEvent({
          ext: new xdr.ExtensionPoint(0),
          contractId: null,
          type: xdr.ContractEventType.diagnostic(),
          body: new xdr.ContractEventBody(
            0,
            new xdr.ContractEventV0({
              topics: [xdr.ScVal.scvSymbol('error'), xdr.ScVal.scvError(xdr.ScError.sceContract(code))],
              data: xdr.ScVal.scvVoid(),
            }),
          ),
        }),
      }),
    ],
  })

  const asksThePrice = () =>
    new Response(JSON.stringify({ error: 'Payment required' }), {
      status: 402,
      headers: { [HEADER_PAYMENT_REQUIRED]: encodeX402Header(shopPaymentRequired(shopApiUrl(ORIGIN, shop), shop.name, shopRequirement(shop.address))) },
    })
  const shopAnswers = (...replies: Response[]) => {
    const fetchImpl = jest.fn()
    for (const reply of [asksThePrice(), ...replies]) fetchImpl.mockResolvedValueOnce(reply)
    return fetchImpl
  }

  it("signs the wallet's payment of exactly the price with the agent's key, and returns what it bought", async () => {
    const paid = { amountXlm: 1, transaction: 'ab'.repeat(32), feeXlm: 0.0185, feePaidBy: 'Veil' }
    const fetchImpl = shopAnswers(Response.json({ shop: 'Cafe', item: 'Soup.', paid }))
    expect(await agentBuys(session(passes), shop, ORIGIN, fetchImpl as unknown as typeof fetch)).toEqual({
      done: true,
      item: 'Soup.',
      hash: 'ab'.repeat(32),
      feeXlm: 0.0185,
    })
    const [url, init] = fetchImpl.mock.calls[1] as [string, RequestInit]
    expect(url).toBe(`${ORIGIN}/api/x402/shop?to=${shop.address}&name=Cafe`)
    // What reaches the shop is a payment Veil's facilitator accepts, from the wallet.
    const payload = decodeX402Header(new Headers(init.headers).get(HEADER_PAYMENT_SIGNATURE), 'payment')
    const read = readPaymentRequest(
      { x402Version: 2, paymentPayload: payload, paymentRequirements: shopRequirement(shop.address) },
      { latestLedger: LATEST, facilitator: Keypair.random().publicKey(), tokens: [xlmContract()] },
    )
    expect(read.ok && read.payment.payer).toBe(wallet)
  })

  // Breaks: a payment the wallet refuses would still be sent to the shop.
  it('sends nothing when the wallet would refuse, and says why', async () => {
    const fetchImpl = shopAnswers()
    expect(await agentBuys(session(refuses(4203)), shop, ORIGIN, fetchImpl as unknown as typeof fetch)).toEqual({
      done: false,
      refusal: 'not-listed',
      code: 4203,
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("takes the wallet's refusal from the shop too, when it comes at settlement", async () => {
    const fetchImpl = shopAnswers(
      Response.json(
        {
          error: 'The wallet or the network refused the payment: HostError: Error(Auth, InvalidAction) (Error(Contract, #3221))',
          code: 'invalid_exact_stellar_payload_simulation_failed',
        },
        { status: 402 },
      ),
    )
    expect(await agentBuys(session(passes), shop, ORIGIN, fetchImpl as unknown as typeof fetch)).toEqual({
      done: false,
      refusal: 'over-limit',
      code: 3221,
    })
  })

  it('throws anything that is not the wallet saying no', async () => {
    const fetchImpl = shopAnswers(Response.json({ error: 'The network could not be reached. Nothing was charged.' }, { status: 502 }))
    await expect(agentBuys(session(passes), shop, ORIGIN, fetchImpl as unknown as typeof fetch)).rejects.toThrow(/could not be reached/)
  })

  it('pays no more than it may: a shop that asks more is refused before anything is signed', async () => {
    const dear = { ...shopRequirement(shop.address), amount: '10000001' }
    const fetchImpl = jest.fn().mockResolvedValueOnce(
      new Response(null, { status: 402, headers: { [HEADER_PAYMENT_REQUIRED]: encodeX402Header(shopPaymentRequired(ORIGIN, 'Cafe', dear)) } }),
    )
    const s = session(passes)
    await expect(agentBuys(s, shop, ORIGIN, fetchImpl as unknown as typeof fetch)).rejects.toThrow(/more than your limit/)
    expect(s.server.simulateTransaction).not.toHaveBeenCalled()
  })
})

describe('askAssistant: the assistant decides, the page pays', () => {
  const answers = (...bodies: [unknown, number?][]) => {
    const posted: { url: string; body: unknown }[] = []
    const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
      posted.push({ url, body: JSON.parse(String(init.body)) })
      const next = bodies.shift()
      if (!next) throw new Error('No more answers.')
      return Response.json(next[0], { status: next[1] ?? 200 })
    })
    return { fetchImpl: fetchImpl as unknown as typeof fetch, posted }
  }
  const soup: BuyOutcome = { outcome: 'bought', item: 'Lentil soup', transaction: 'f'.repeat(64), feeXlm: 0.2 }

  it('makes each purchase asked for, one at a time and in order, then returns the answer', async () => {
    const server = answers(
      [{ token: 't1', calls: [{ id: 'a', shop: 'Cafe' }, { id: 'b', shop: 'Market' }], note: 'Buying lunch and fruit.' }],
      [{ reply: 'I bought lentil soup. The Market was refused: it is not on your list.' }],
    )
    const bought: string[] = []
    const steps: AssistantStep[] = []
    const reply = await askAssistant(
      'Lunch and some fruit',
      async (shop) => {
        bought.push(shop)
        return shop === 'Cafe' ? soup : { outcome: 'refused', refusal: 'not-listed' }
      },
      { fetchImpl: server.fetchImpl, onStep: (step) => steps.push(step) },
    )

    expect(reply).toBe('I bought lentil soup. The Market was refused: it is not on your list.')
    expect(bought).toEqual(['Cafe', 'Market'])
    expect(server.posted).toEqual([
      { url: ASSISTANT_PATH, body: { question: 'Lunch and some fruit' } },
      {
        url: ASSISTANT_PATH,
        body: { token: 't1', results: [{ id: 'a', ...soup }, { id: 'b', outcome: 'refused', refusal: 'not-listed' }] },
      },
    ])
    expect(steps).toEqual([
      { kind: 'thinking' },
      { kind: 'buying', shop: 'Cafe', note: 'Buying lunch and fruit.' },
      { kind: 'buying', shop: 'Market', note: 'Buying lunch and fruit.' },
      { kind: 'thinking' },
    ])
  })

  it('reports a purchase that threw as failed, and goes on', async () => {
    const server = answers([{ token: 't1', calls: [{ id: 'a', shop: 'Cafe' }], note: '' }], [{ reply: 'It did not go through.' }])
    const reply = await askAssistant(
      'Lunch',
      async () => {
        throw new Error('The network could not be reached.')
      },
      { fetchImpl: server.fetchImpl },
    )
    expect(reply).toBe('It did not go through.')
    expect(server.posted[1].body).toEqual({
      token: 't1',
      results: [{ id: 'a', outcome: 'failed', error: 'The network could not be reached.' }],
    })
  })

  it("shows the server's own words when it says no", async () => {
    const server = answers([{ error: 'Too many questions from here. Try again within the hour.' }, 429])
    await expect(askAssistant('Lunch', async () => soup, { fetchImpl: server.fetchImpl })).rejects.toThrow(
      'Too many questions from here. Try again within the hour.',
    )
  })

  it('gives up when the answers never end', async () => {
    const endless = Array.from({ length: 10 }, (_, i): [unknown] => [{ token: `t${i}`, calls: [{ id: `c${i}`, shop: 'Cafe' }], note: '' }])
    const server = answers(...endless)
    const buy = jest.fn(async () => soup)
    await expect(askAssistant('Lunch', buy, { fetchImpl: server.fetchImpl })).rejects.toThrow(/too many steps/)
    expect(buy).toHaveBeenCalledTimes(7)
  })

  it('reports a purchase and a refusal in the shape the server reads', () => {
    expect(buyOutcome({ done: true, item: 'Soup', hash: 'a'.repeat(64), feeXlm: 0.1 })).toEqual({
      outcome: 'bought',
      item: 'Soup',
      transaction: 'a'.repeat(64),
      feeXlm: 0.1,
    })
    expect(buyOutcome({ done: false, refusal: 'over-limit', code: 3221 })).toEqual({ outcome: 'refused', refusal: 'over-limit' })
  })

  it("takes questions as long as the server's limit", () => {
    expect(ASSISTANT_QUESTION_CHARS).toBe(MAX_QUESTION_CHARS)
  })
})
