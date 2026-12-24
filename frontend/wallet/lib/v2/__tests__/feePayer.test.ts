/**
 * @jest-environment node
 */

/** What Veil's fee payer pays for once a call is simulated, and what it counts when sending goes wrong. */
import { Account, Address, Keypair, SorobanDataBuilder, StrKey, xdr, type Transaction, type rpc } from '@stellar/stellar-sdk'

import { V2_TESTNET } from '../config'
import { prepareAsFeePayer, scope, sendAsFeePayer, testnetServer } from '../feePayer'

const XLM = 10_000_000
const key = Keypair.random()
const contract = (seed: number) => StrKey.encodeContract(Buffer.alloc(32, seed))
const wallet = contract(2)
const stranger = contract(4)

const instanceOf = (address: string) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(address).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  )

const call = (address: string, fn: string, signer?: string) => {
  const invoke = new xdr.InvokeContractArgs({ contractAddress: new Address(address).toScAddress(), functionName: fn, args: [] })
  return {
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(invoke),
    auth: signer
      ? [
          new xdr.SorobanAuthorizationEntry({
            credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
              new xdr.SorobanAddressCredentials({
                address: new Address(signer).toScAddress(),
                nonce: xdr.Int64.fromString('7'),
                signatureExpirationLedger: 1000,
                signature: xdr.ScVal.scvVoid(),
              }),
            ),
            rootInvocation: new xdr.SorobanAuthorizedInvocation({
              function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invoke),
              subInvocations: [],
            }),
          }),
        ]
      : [],
  }
}

/** The fee payer's own account as the network reads it: the last number it used, and the ledger that was read. */
const accountAt = (used: string, latestLedger: number) => ({
  entries: [{ val: { account: () => ({ seqNum: () => ({ toString: () => used }) }) } }],
  latestLedger,
})

function network(opts: { reads?: string[]; writes?: string[]; retval?: xdr.ScVal; resourceFee?: number } = {}) {
  const transactionData = new SorobanDataBuilder()
    .setFootprint((opts.reads ?? []).map(instanceOf), (opts.writes ?? []).map(instanceOf))
    .setResourceFee(opts.resourceFee ?? 180_000)
  return {
    getAccount: jest.fn(async (id: string) => new Account(id, '100')),
    getAccountEntry: jest.fn(async () => ({ balance: () => 100_000_000_000n })),
    simulateTransaction: jest.fn(async () => ({
      _parsed: true, id: '1', latestLedger: 1, events: [], transactionData,
      minResourceFee: String(opts.resourceFee ?? 180_000),
      result: { auth: [], retval: opts.retval ?? xdr.ScVal.scvVoid() },
    })),
    sendTransaction: jest.fn(async (): Promise<unknown> => ({ status: 'PENDING', hash: 'ab'.repeat(32) })),
    pollTransaction: jest.fn(async (): Promise<unknown> => ({ status: 'SUCCESS', resultXdr: { feeCharged: () => 1 } })),
    getLedgerEntries: jest.fn(async () => accountAt('100', 5)),
  }
}
const as = (fake: unknown) => fake as rpc.Server

describe('prepareAsFeePayer', () => {
  it("prepares calls that stay within Veil's contracts and the wallets that sign", async () => {
    const pays = network({ reads: [scope.tokens[0], V2_TESTNET.webauthnVerifier, V2_TESTNET.mldsaVerifier, V2_TESTNET.spendingLimitPolicy], writes: [wallet, scope.tokens[0], V2_TESTNET.recipientAllowlistPolicy] })
    expect(await prepareAsFeePayer(as(pays), key, call(scope.tokens[0], 'transfer', wallet))).toMatchObject({ ok: true })
    const creates = network({ reads: [scope.factory, V2_TESTNET.ed25519Verifier], writes: [wallet], retval: new Address(wallet).toScVal() })
    expect(await prepareAsFeePayer(as(creates), key, call(scope.factory, 'deploy'))).toMatchObject({ ok: true })
  })

  // Breaks: a wallet with a policy or a verifier of somebody's own has Veil pay for whatever that contract does.
  it.each([
    ['reads', { reads: [scope.tokens[0], stranger], writes: [wallet] }],
    ['writes', { reads: [scope.tokens[0]], writes: [wallet, stranger] }],
  ])('prepares none that %s somebody else’s contract', async (_what, footprint) => {
    expect(await prepareAsFeePayer(as(network(footprint)), key, call(scope.tokens[0], 'transfer', wallet))).toEqual({ ok: false, outside: stranger })
  })

  it('takes a returned address for a new wallet only from the factory', async () => {
    const lies = network({ writes: [wallet, stranger], retval: new Address(stranger).toScVal() })
    expect(await prepareAsFeePayer(as(lies), key, call(wallet, 'add_policy', wallet))).toEqual({ ok: false, outside: stranger })
  })
})

describe('sendAsFeePayer', () => {
  beforeEach(() => jest.spyOn(console, 'error').mockImplementation(() => undefined))
  afterEach(() => jest.restoreAllMocks())

  /** Sends a call offered at 1,902 XLM, thirteen of which make one caller's share of a day. */
  async function send(fake: ReturnType<typeof network>, caller: string) {
    const ready = await prepareAsFeePayer(as(fake), key, call(scope.tokens[0], 'transfer', wallet))
    if (!ready.ok) throw new Error('not prepared')
    return sendAsFeePayer(as(fake), key, ready.prepared, ready.fee, caller)
  }

  // Breaks: a caller whose calls fail for next to nothing uses up the day's budget, and everybody is refused.
  it('counts what a failed transaction was charged, not what was offered', async () => {
    const fake = network({ resourceFee: 1_720 * XLM })
    fake.pollTransaction.mockResolvedValue({ status: 'FAILED', resultXdr: { feeCharged: () => 60_000 } })
    for (let i = 0; i < 14; i++) expect(await send(fake, 'fails')).toMatchObject({ ok: false, status: 502, error: 'The transaction did not succeed (FAILED).' })
  })

  // Breaks: a payment that went through is called "Nothing was charged", and is paid again.
  it.each([
    ['the send is not answered', 'sendTransaction', () => Promise.reject(new Error('timeout'))],
    ['the wait loses the network', 'pollTransaction', () => Promise.reject(new Error('timeout'))],
    ['it is not seen in time', 'pollTransaction', () => Promise.resolve({ status: 'NOT_FOUND' })],
  ] as const)('says it may still go through, with its hash, when %s', async (_when, method, answer) => {
    const fake = network()
    fake[method].mockImplementation(answer)
    const sent = await send(fake, 'lost')
    expect(sent).toMatchObject({ ok: false, status: 502, hash: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect((sent as { error: string }).error).toMatch(/still may/)
  })

  it('keeps counting what may have been spent', async () => {
    const fake = network({ resourceFee: 1_720 * XLM })
    fake.sendTransaction.mockRejectedValue(new Error('timeout'))
    for (let i = 0; i < 13; i++) expect(await send(fake, 'unlucky')).toMatchObject({ status: 502 })
    expect(await send(fake, 'unlucky')).toMatchObject({ ok: false, status: 429 })
  })

  // Veil's other servers pay from the same account, and the network keeps one transaction of an account waiting at a time.
  describe('when another server is sending from the same account', () => {
    beforeEach(() => jest.useFakeTimers())
    afterEach(() => jest.useRealTimers())

    const badSequence = { status: 'ERROR', errorResult: { result: () => ({ switch: () => ({ name: 'txBadSeq' }) }) } }
    const numbers = (fake: ReturnType<typeof network>) =>
      (fake.sendTransaction.mock.calls as unknown as [Transaction][]).map(([tx]) => tx.sequence)
    async function settled(fake: ReturnType<typeof network>, caller: string) {
      const sent = send(fake, caller)
      await jest.advanceTimersByTimeAsync(60_000)
      return sent
    }

    // Breaks: two people try Agent limits in the same five seconds, and one is told "TRY_AGAIN_LATER".
    it.each([
      ['has one waiting', { status: 'TRY_AGAIN_LATER' }],
      ['took the number first', badSequence],
    ])('waits its turn and sends with the next number, when the other %s', async (_when, refusal) => {
      const fake = network()
      fake.sendTransaction.mockResolvedValueOnce(refusal)
      fake.getAccount.mockResolvedValueOnce(new Account(key.publicKey(), '100')).mockResolvedValue(new Account(key.publicKey(), '101'))
      expect(await settled(fake, `turn ${_when}`)).toMatchObject({ ok: true })
      expect(numbers(fake)).toEqual(['101', '102'])
      const [, [last]] = fake.sendTransaction.mock.calls as unknown as [Transaction][]
      expect(last.signatures).toHaveLength(1)
      expect(key.verify(last.hash(), last.signatures[0].signature())).toBe(true)
    })

    // Breaks: each of two nodes takes one of the two, only one can go through, and the other person waits 30 seconds to be told that nobody knows.
    it('sends again when the network took it, and another used its number', async () => {
      const fake = network()
      fake.pollTransaction
        .mockResolvedValueOnce({ status: 'NOT_FOUND', latestLedger: 6 })
        .mockResolvedValueOnce({ status: 'NOT_FOUND', latestLedger: 7 })
      fake.getLedgerEntries.mockResolvedValue(accountAt('101', 7))
      fake.getAccount.mockResolvedValueOnce(new Account(key.publicKey(), '100')).mockResolvedValue(new Account(key.publicKey(), '101'))
      expect(await settled(fake, 'two nodes')).toMatchObject({ ok: true })
      expect(numbers(fake)).toEqual(['101', '102'])
    })

    // Breaks: a node that is behind has not seen it yet, and it is called lost although it went through.
    it('does not send again on the word of a node that is behind', async () => {
      const fake = network()
      fake.pollTransaction
        .mockResolvedValueOnce({ status: 'NOT_FOUND', latestLedger: 6 })
        .mockResolvedValueOnce({ status: 'NOT_FOUND', latestLedger: 6 })
      fake.getLedgerEntries.mockResolvedValue(accountAt('101', 7))
      expect(await settled(fake, 'behind')).toMatchObject({ ok: true })
      expect(fake.sendTransaction).toHaveBeenCalledTimes(1)
    })

    it('says in plain words that it did not go through when its turn does not come, and counts nothing', async () => {
      const fake = network({ resourceFee: 1_720 * XLM })
      fake.sendTransaction.mockResolvedValue({ status: 'TRY_AGAIN_LATER' })
      for (let i = 0; i < 14; i++) {
        expect(await settled(fake, 'crowd')).toEqual({ ok: false, status: 503, error: 'Many people are trying this just now, and this did not go through. Try again in a few seconds.' })
      }
    })

    it('does not send again what the network refused for another reason', async () => {
      const fake = network()
      fake.sendTransaction.mockResolvedValue({ status: 'ERROR', errorResult: { result: () => ({ switch: () => ({ name: 'txMalformed' }) }) } })
      expect(await settled(fake, 'refused')).toMatchObject({ ok: false, status: 502 })
      expect(fake.sendTransaction).toHaveBeenCalledTimes(1)
    })
  })

  it('takes as much from many callers at once as from one after another', async () => {
    const fake = network({ resourceFee: 1_720 * XLM })
    fake.pollTransaction.mockResolvedValue({ status: 'SUCCESS', resultXdr: { feeCharged: () => 1_902 * XLM } })
    const all = await Promise.all(Array.from({ length: 30 }, () => send(fake, 'at once')))
    expect(all.filter((sent) => sent.ok)).toHaveLength(13)
    expect(fake.sendTransaction).toHaveBeenCalledTimes(13)
  })
})

// Breaks: an RPC that never answers one call holds up every other, which wait their turn behind it.
it('waits for an RPC only so long', () => {
  const { httpClient } = testnetServer() as unknown as { httpClient: { defaults: { timeout?: number } } }
  expect(httpClient.defaults.timeout).toBe(15_000)
})
