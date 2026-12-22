import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { Account, Asset, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import type { LlmProvider, LlmTurn, ToolSpec } from '../llm.js'
import { NETWORK_PASSPHRASE } from '../network.js'

const mockBuildPayment: any = jest.fn()
const mockGetBalances: any = jest.fn(async () => ({ XLM: '100.0000000' }))
jest.unstable_mockModule('../txBuilder.js', () => ({
  buildPayment: mockBuildPayment,
  getBalances: mockGetBalances,
}))

const { runAgent, fetchHistory } = await import('../agent.js')

const INVEST_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN'
const FEE_PAYER = Keypair.random().publicKey()
const RECIPIENT = Keypair.random().publicKey()
const STRANGER = Keypair.random().publicKey()
const TEST_ADDRESS = Keypair.random().publicKey()
const COUNTERPARTY_ADDRESS = Keypair.random().publicKey()
const CONTRACT_ADDRESS = new Asset('TEST', Keypair.random().publicKey()).contractId(NETWORK_PASSPHRASE)
const TOKEN_CONTRACT_ID = new Asset('TOKEN', Keypair.random().publicKey()).contractId(NETWORK_PASSPHRASE)
const NATIVE_SAC_MAINNET = Asset.native().contractId(Networks.PUBLIC)

function buildTestPaymentXdr(
  source = FEE_PAYER,
  destination = RECIPIENT,
  amount = '1.0000000',
): string {
  return new TransactionBuilder(new Account(source, '1'), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(Operation.payment({ destination, asset: Asset.native(), amount }))
    .setTimeout(180)
    .build()
    .toXDR()
}

/**
 * The agent loop, against a scripted provider — no model, no key, no network.
 *
 * Covers what the provider change must not break (tool results reach the model,
 * a transaction reaches the user) and the bound that was missing: the loop used
 * to run for as long as the model kept asking for tools.
 */

function scripted(turns: LlmTurn[]): LlmProvider & {
  results: { id: string; content: string }[][]
  systemPrompts: string[]
  availableTools: ToolSpec[]
} {
  const results: { id: string; content: string }[][] = []
  const systemPrompts: string[] = []
  const availableTools: ToolSpec[] = []
  return {
    label: 'scripted',
    results,
    systemPrompts,
    availableTools,
    start(system, _history, _userMessage, tools) {
      systemPrompts.push(system)
      availableTools.push(...tools)
      let i = 0
      return {
        async next() {
          return turns[Math.min(i++, turns.length - 1)]
        },
        addToolResults(r) {
          results.push(r)
        },
      }
    },
  }
}

const wallet = 'CWALLET'

describe('runAgent', () => {
  beforeEach(() => {
    mockBuildPayment.mockReset()
  })

  it('returns the model text when no tools are called', async () => {
    const llm = scripted([{ text: 'Hello!', toolCalls: [] }])
    const result = await runAgent('hi', wallet, [], undefined, undefined, llm)
    expect(result.response).toBe('Hello!')
    expect(result.pendingTxXdr).toBeUndefined()
  })

  it('hands only the server-built transaction to the user for approval, with the tool result threaded back', async () => {
    const serverXdr = buildTestPaymentXdr(FEE_PAYER, RECIPIENT, '1.0000000')
    mockBuildPayment.mockResolvedValueOnce(serverXdr)
    const llm = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'call_build',
            name: 'build_payment',
            input: { to_address: RECIPIENT, asset: 'XLM', amount: 1, wallet_address: FEE_PAYER },
          },
        ],
      },
      {
        text: '',
        toolCalls: [
          {
            id: 'call_approve',
            name: 'request_user_approval',
            input: { summary: 'Send 1 XLM' },
          },
        ],
      },
      { text: 'Approve the payment in your wallet.', toolCalls: [] },
    ])

    const result = await runAgent('send 1 xlm', wallet, [], FEE_PAYER, undefined, llm)

    expect(result.pendingTxXdr).toBe(serverXdr)
    expect(result.pendingTxSummary).toBe('Send 1 XLM')
    expect(result.response).toBe('Approve the payment in your wallet.')
    expect(JSON.parse(llm.results[0][0].content)).toMatchObject({
      status: 'built',
      source: FEE_PAYER,
      confirmations: [{ destination: RECIPIENT, amount: '1.0000000', asset: 'XLM' }],
    })
    expect(llm.results[1]).toEqual([
      { id: 'call_approve', content: JSON.stringify({ status: 'awaiting_approval' }) },
    ])
  })

  it('refuses XDR supplied directly by the model without building on the server', async () => {
    const forgedXdr = buildTestPaymentXdr(FEE_PAYER, STRANGER, '500.0000000')
    const llm = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'call_forged',
            name: 'request_user_approval',
            input: { transaction_xdr: forgedXdr, summary: 'Send 1 XLM' },
          },
        ],
      },
      { text: 'Unable to prepare that transaction.', toolCalls: [] },
    ])

    const result = await runAgent('send 1 xlm', wallet, [], FEE_PAYER, undefined, llm)

    expect(result.pendingTxXdr).toBeUndefined()
    expect(llm.results[0][0].content).toMatch(/Model-supplied transaction_xdr is not accepted/)
  })

  it('refuses when the model proposes a mismatched source account', async () => {
    const llm = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'call_mismatch',
            name: 'build_payment',
            input: { to_address: RECIPIENT, asset: 'XLM', amount: 10, wallet_address: STRANGER },
          },
        ],
      },
      {
        text: '',
        toolCalls: [
          {
            id: 'call_approve',
            name: 'request_user_approval',
            input: { summary: 'Send 10 XLM' },
          },
        ],
      },
      { text: 'Refused.', toolCalls: [] },
    ])

    const result = await runAgent('send 10 xlm', wallet, [], FEE_PAYER, undefined, llm)

    expect(mockBuildPayment).not.toHaveBeenCalled()
    expect(llm.results[0][0].content).toMatch(/Source account mismatch|not this wallet's fee payer/i)
    expect(result.pendingTxXdr).toBeUndefined()

    // Even if a builder returned a transaction sourced from another account, the
    // server allowlist check rejects it too.
    const wrongSourceXdr = buildTestPaymentXdr(STRANGER, RECIPIENT, '10.0000000')
    mockBuildPayment.mockResolvedValueOnce(wrongSourceXdr)
    const llm2 = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'b2',
            name: 'build_payment',
            input: { to_address: RECIPIENT, asset: 'XLM', amount: 10, wallet_address: FEE_PAYER },
          },
        ],
      },
      { text: 'Refused.', toolCalls: [] },
    ])
    const result2 = await runAgent('send 10 xlm', wallet, [], FEE_PAYER, undefined, llm2)
    expect(llm2.results[0][0].content).toMatch(/not this wallet's fee payer/)
    expect(result2.pendingTxXdr).toBeUndefined()
  })

  it('refuses when the model or builder proposes an unsupported operation', async () => {
    const llm = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'c_op',
            name: 'build_payment',
            input: {
              operation: 'setOptions',
              to_address: RECIPIENT,
              asset: 'XLM',
              amount: 1,
              wallet_address: FEE_PAYER,
            },
          },
          {
            id: 'c_gate_op',
            name: 'request_user_approval',
            input: { operation: 'accountMerge', summary: 'Close account' },
          },
        ],
      },
      { text: 'Unsupported operation.', toolCalls: [] },
    ])

    const result = await runAgent('change signer weights', wallet, [], FEE_PAYER, undefined, llm)
    expect(mockBuildPayment).not.toHaveBeenCalled()
    expect(JSON.parse(llm.results[0][0].content).error).toMatch(/Unsupported operation "setOptions"/)
    expect(JSON.parse(llm.results[0][1].content).error).toMatch(/Unsupported operation "accountMerge"/)
    expect(result.pendingTxXdr).toBeUndefined()

    // Server allowlist also refuses if a built transaction contains setOptions or accountMerge.
    const hostileTxXdr = new TransactionBuilder(new Account(FEE_PAYER, '1'), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(Operation.payment({ destination: RECIPIENT, asset: Asset.native(), amount: '1.0000000' }))
      .addOperation(Operation.setOptions({ masterWeight: 0 }))
      .setTimeout(180)
      .build()
      .toXDR()

    mockBuildPayment.mockResolvedValueOnce(hostileTxXdr)
    const llm2 = scripted([
      {
        text: '',
        toolCalls: [
          {
            id: 'b_bad',
            name: 'build_payment',
            input: { to_address: RECIPIENT, asset: 'XLM', amount: 1, wallet_address: FEE_PAYER },
          },
        ],
      },
      { text: 'Refused.', toolCalls: [] },
    ])
    const result2 = await runAgent('send 1 xlm', wallet, [], FEE_PAYER, undefined, llm2)
    expect(llm2.results[0][0].content).toMatch(/contains an operation this app cannot show you/)
    expect(result2.pendingTxXdr).toBeUndefined()
  })

  it('reports an unknown tool to the model instead of throwing', async () => {
    const llm = scripted([
      { text: '', toolCalls: [{ id: 'c', name: 'drain_wallet', input: {} }] },
      { text: 'Sorry, I cannot do that.', toolCalls: [] },
    ])
    const result = await runAgent('x', wallet, [], undefined, undefined, llm)
    expect(result.response).toBe('Sorry, I cannot do that.')
    expect(llm.results[0][0].content).toMatch(/Unknown tool/)
  })

  it('never repeats a bank account number in its response', async () => {
    const llm = scripted([{ text: 'The account number is 0123456789.', toolCalls: [] }])
    const result = await runAgent(
      'My Nigerian bank account number is 0123456789.',
      wallet,
      [],
      undefined,
      undefined,
      llm,
    )

    expect(result.response).not.toContain('0123456789')
    expect(result.response).toContain('[account number hidden]')
  })

  it('stops a model that never stops calling tools', async () => {
    const forever: LlmTurn = {
      text: '',
      toolCalls: [{ id: 'loop', name: 'request_user_approval', input: { transaction_xdr: 'X', summary: 's' } }],
    }
    const llm = scripted([forever])
    const result = await runAgent('loop', wallet, [], undefined, undefined, llm)

    expect(result.response).toMatch(/couldn't finish/)
    // Bounded: eight rounds of tool results, then it gives up.
    expect(llm.results).toHaveLength(8)
  })

  it('hands a swap to the Swap screen instead of building one', async () => {
    const llm = scripted([
      { text: '', toolCalls: [{ id: 's', name: 'open_swap', input: { from_asset: 'xlm', to_asset: 'USDC', amount: '10' } }] },
      { text: 'Opening Swap with 10 XLM to USDC.', toolCalls: [] },
    ])
    const result = await runAgent('swap 10 xlm to usdc', wallet, [], undefined, undefined, llm)
    expect(result.swapIntent).toEqual({ from: 'XLM', to: 'USDC', amount: '10' })
    expect(result.pendingTxXdr).toBeUndefined()
    expect(llm.systemPrompts[0]).toContain('open_swap:')
    expect(llm.systemPrompts[0]).toContain('(Screen: Swap screen)')
  })

  it('answers out-of-scope requests with a capability boundary and a registered screen', async () => {
    const llm = scripted([
      {
        text: 'I cannot see Solana balances from this chat. The Wallet screen shows your Stellar balances.',
        toolCalls: [],
      },
    ])
    const result = await runAgent('What is my SOL balance on Solana?', wallet, [], undefined, undefined, llm)

    expect(result.response).toMatch(/cannot see Solana balances/i)
    expect(result.response).toMatch(/Wallet screen/)
    expect(llm.systemPrompts[0]).toContain('REGISTERED CAPABILITIES (generated from the tools available to you)')
    expect(llm.systemPrompts[0]).toContain('get_wallet_balance:')
    expect(llm.systemPrompts[0]).toContain('(Screen: Wallet screen)')
    expect(llm.systemPrompts[0]).toContain('CAPABILITY BOUNDARY')
  })

  // Breaks: asked "what is my address?", the assistant gives the contract address to be paid at.
  it('is told to give the spending address, and only that one, to receive with', async () => {
    const llm = scripted([{ text: `Your spending address is ${FEE_PAYER}.`, toolCalls: [] }])
    await runAgent('What is my address?', CONTRACT_ADDRESS, [], FEE_PAYER, undefined, llm)
    const prompt = llm.systemPrompts[0]
    const rule = prompt.split('\n').find((line) => line.includes('RECEIVING:')) ?? ''

    expect(rule).toContain('asks for their address, or where to receive money or be paid')
    expect(rule).toContain(`give only their spending address, ${FEE_PAYER}, in full`)
    expect(rule).toContain('the Receive screen shows it with a QR code')
    expect(rule).toContain('Never offer the contract address (C...) as a place to send money.')
    expect(rule).not.toContain(CONTRACT_ADDRESS)
    // The one line that names the contract address says what it is not for.
    const named = prompt.split('\n').filter((line) => line.includes(CONTRACT_ADDRESS))
    expect(named).toHaveLength(1)
    expect(named[0]).toContain('not for receiving')
  })

  it('is told to open Receive, not to give the contract address, when it has no spending address', async () => {
    for (const spending of [undefined, CONTRACT_ADDRESS]) {
      const llm = scripted([{ text: 'Open Receive to see it.', toolCalls: [] }])
      await runAgent('Where can I be paid?', CONTRACT_ADDRESS, [], spending, undefined, llm)
      const rule = llm.systemPrompts[0].split('\n').find((line) => line.includes('RECEIVING:')) ?? ''
      expect(rule).toContain('you cannot see their spending address (G...) here, and call open_screen with receive')
      expect(rule).toContain('Never offer the contract address (C...) as a place to send money.')
      expect(rule).not.toContain(CONTRACT_ADDRESS)
    }
  })

  it('refuses to estimate a price when no registered price source can provide it', async () => {
    const llm = scripted([
      {
        text: '',
        toolCalls: [{ id: 'p', name: 'get_price', input: { asset_a: 'XLM', asset_b: 'ETH' } }],
      },
      { text: 'ETH trades at 12.4 XLM.', toolCalls: [] },
    ])
    const result = await runAgent('What is the current XLM price in ETH?', wallet, [], undefined, undefined, llm)

    expect(llm.results[0][0].content).toMatch(/unavailable.*cannot see.*Do not estimate/i)
    expect(result.response).toMatch(/cannot see it here/i)
    expect(result.response).toMatch(/won't estimate it/i)
    expect(result.response).not.toMatch(/\d+(?:\.\d+)?\s*(?:ETH|XLM)/i)
    expect(llm.systemPrompts[0]).toContain('Never estimate or infer a requested number.')
    expect(llm.systemPrompts[0]).toContain('get_price provides current Stellar market data only.')
  })

  it('reports an unavailable cash-out as unavailable and never creates an order', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ error: 'Cash-out is not configured' }),
    } as Response)
    try {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'r', name: 'get_offramp_rate', input: {} }] },
        { text: 'This is unavailable because your account is invalid.', toolCalls: [] },
      ])
      const result = await runAgent(
        'Cash out 25000 naira',
        wallet,
        [],
        undefined,
        undefined,
        llm,
        { wraithUrl: 'https://wraith.test' },
      )

      expect(JSON.parse(llm.results[0][0].content)).toEqual({ available: false, status: 'unavailable' })
      expect(result.response).toMatch(/Cash-out is unavailable right now/i)
      expect(result.response).not.toMatch(/account is invalid/i)
      expect(result.cashOutIntent).toBeUndefined()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe('https://wraith.test/offramp/rate?coin=usdc')
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('create_offramp_order')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('refuses a rate priced for a different coin and hands nothing to the Cash Out screen', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ rate: 1450, currency: 'NGN', coin: 'USDT0' }),
    } as Response)
    try {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'r', name: 'get_offramp_rate', input: {} }] },
        { text: '', toolCalls: [{ id: 'p', name: 'prepare_cash_out', input: { amount_ngn: 25000 } }] },
        { text: 'Cash out 25000 naira at 1450.', toolCalls: [] },
      ])
      const result = await runAgent(
        'Cash out 25000 naira',
        wallet,
        [],
        undefined,
        undefined,
        llm,
        { wraithUrl: 'https://wraith.test' },
      )

      expect(JSON.parse(llm.results[0][0].content)).toEqual({ available: false, status: 'unavailable' })
      expect(llm.results[0][0].content).not.toContain('1450')
      expect(JSON.parse(llm.results[1][0].content)).toEqual({
        error: 'Cash-out is unavailable or its live rate has not been checked.',
      })
      expect(result.cashOutIntent).toBeUndefined()
      expect(result.response).toMatch(/Cash-out is unavailable right now/i)
      expect(result.response).not.toMatch(/1450/)
      expect(fetchMock.mock.calls[0][0]).toBe('https://wraith.test/offramp/rate?coin=usdc')
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('create_offramp_order')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('treats a 400 from the rate endpoint as unavailable and guesses no rate', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'coin is required' }),
    } as Response)
    try {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'r', name: 'get_offramp_rate', input: {} }] },
        { text: '', toolCalls: [{ id: 'p', name: 'prepare_cash_out', input: { amount_ngn: 25000 } }] },
        { text: 'Cash out 25000 naira at 1500.', toolCalls: [] },
      ])
      const result = await runAgent(
        'Cash out 25000 naira',
        wallet,
        [],
        undefined,
        undefined,
        llm,
        { wraithUrl: 'https://wraith.test' },
      )

      expect(JSON.parse(llm.results[0][0].content)).toEqual({ available: false, status: 'unavailable' })
      expect(JSON.parse(llm.results[1][0].content)).toEqual({
        error: 'Cash-out is unavailable or its live rate has not been checked.',
      })
      expect(result.cashOutIntent).toBeUndefined()
      expect(result.response).toMatch(/Cash-out is unavailable right now/i)
      expect(result.response).not.toMatch(/1500/)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe('https://wraith.test/offramp/rate?coin=usdc')
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('create_offramp_order')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('tells an unverified user to verify their bank on Cash Out, not in chat', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ rate: 1500, currency: 'NGN', coin: 'USDC' }),
    } as Response)
    try {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'r', name: 'get_offramp_rate', input: {} }] },
        { text: '', toolCalls: [{ id: 'p', name: 'prepare_cash_out', input: { amount_ngn: 25000 } }] },
        { text: 'Your account is ready.', toolCalls: [] },
      ])
      const result = await runAgent(
        "I haven't verified my bank account. Cash out 25000 naira.",
        wallet,
        [],
        undefined,
        undefined,
        llm,
        { wraithUrl: 'https://wraith.test' },
      )

      expect(result.response).toMatch(/select and verify your bank account on the Cash Out screen/i)
      expect(result.response).not.toMatch(/account is ready/i)
      expect(result.cashOutIntent).toEqual({ amountNGN: 25000, rate: 1500 })
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('verify_bank_account')
      expect(llm.availableTools.find((tool) => tool.name === 'prepare_cash_out')?.input_schema.properties)
        .toEqual({ amount_ngn: expect.any(Object) })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('hands off the requested amount and live rate without creating an order or sending a deposit', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ rate: 1525.75, currency: 'NGN', coin: 'USDC' }),
    } as Response)
    try {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'r', name: 'get_offramp_rate', input: {} }] },
        { text: '', toolCalls: [{ id: 'p', name: 'prepare_cash_out', input: { amount_ngn: 30000 } }] },
        {
          text: '',
          toolCalls: [
            {
              id: 'pay',
              name: 'build_payment',
              input: { to_address: 'GDEPOSIT', asset: 'USDC', amount: 20, wallet_address: 'GFEEPAYER' },
            },
          ],
        },
        { text: 'Cash-out prepared.', toolCalls: [] },
      ])
      const result = await runAgent(
        'Cash out 30000 naira',
        wallet,
        [],
        undefined,
        undefined,
        llm,
        { wraithUrl: 'https://wraith.test' },
      )

      expect(JSON.parse(llm.results[0][0].content)).toMatchObject({
        available: true,
        rate: 1525.75,
        currency: 'NGN',
        coin: 'USDC',
      })
      expect(JSON.parse(llm.results[1][0].content)).toMatchObject({
        status: 'cash_out_screen_ready',
        amountNGN: 30000,
        rate: 1525.75,
      })
      expect(result.cashOutIntent).toEqual({ amountNGN: 30000, rate: 1525.75 })
      expect(result.pendingTxXdr).toBeUndefined()
      expect(result.response).toMatch(/Cash Out screen/)
      expect(JSON.parse(llm.results[2][0].content)).toMatchObject({
        error: 'Cash-out deposits must be sent from the Cash Out screen.',
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe('https://wraith.test/offramp/rate?coin=usdc')
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('create_offramp_order')
      expect(llm.availableTools.map((tool) => tool.name)).not.toContain('verify_bank_account')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('hands an issued asset to the Earn screen', async () => {
    const issuer = INVEST_ISSUER
    const llm = scripted([
      { text: '', toolCalls: [{ id: 'i', name: 'open_invest', input: { asset_code: 'USDY', asset_issuer: issuer, amount: '50' } }] },
      { text: 'Opening Earn.', toolCalls: [] },
    ])
    const result = await runAgent('buy 50 USDY', wallet, [], undefined, undefined, llm)
    expect(result.investIntent).toEqual({ asset: { code: 'USDY', issuer }, amount: '50' })
  })

  it('refuses a malformed investment intent', async () => {
    const llm = scripted([
      { text: '', toolCalls: [{ id: 'i', name: 'open_invest', input: { asset_code: 'USDY', asset_issuer: 'not-an-issuer', amount: '50' } }] },
      { text: 'done', toolCalls: [] },
    ])
    const result = await runAgent('buy USDY', wallet, [], undefined, undefined, llm)
    expect(result.investIntent).toBeUndefined()
    expect(llm.results[0][0].content).toMatch(/error/)
  })

  it("keeps a prepared investment when only the model's closing reply fails", async () => {
    const issuer = INVEST_ISSUER
    let calls = 0
    const llm: LlmProvider = {
      label: 'flaky',
      start() {
        return {
          async next() {
            calls += 1
            if (calls === 1) {
              return { text: '', toolCalls: [{ id: 'i', name: 'open_invest', input: { asset_code: 'USDY', asset_issuer: issuer, amount: '50' } }] }
            }
            throw new Error('Model provider error: all busy')
          },
          addToolResults() {},
        }
      },
    }
    const result = await runAgent('buy USDY', wallet, [], undefined, undefined, llm)
    expect(result.investIntent).toEqual({ asset: { code: 'USDY', issuer }, amount: '50' })
    expect(result.response).toMatch(/Invest section|Earn screen|Invest screen/)
  })

  it('refuses a swap between unsupported or identical assets, and a malformed amount', async () => {
    for (const input of [
      { from_asset: 'XLM', to_asset: 'SCAMCOIN' },
      { from_asset: 'USDC', to_asset: 'USDC' },
      { from_asset: 'XLM', to_asset: 'USDC', amount: '10e9' },
    ]) {
      const llm = scripted([
        { text: '', toolCalls: [{ id: 'x', name: 'open_swap', input }] },
        { text: 'done', toolCalls: [] },
      ])
      const result = await runAgent('swap', wallet, [], undefined, undefined, llm)
      expect(result.swapIntent).toBeUndefined()
      expect(llm.results[0][0].content).toMatch(/error/)
    }
  })

  it("keeps a prepared swap when only the model's closing reply fails", async () => {
    let calls = 0
    const llm: LlmProvider = {
      label: 'flaky',
      start() {
        return {
          async next() {
            calls += 1
            if (calls === 1) {
              return { text: '', toolCalls: [{ id: 's', name: 'open_swap', input: { from_asset: 'XLM', to_asset: 'USDC' } }] }
            }
            throw new Error('Model provider error: all busy')
          },
          addToolResults() {},
        }
      },
    }
    const result = await runAgent('swap xlm to usdc', wallet, [], undefined, undefined, llm)
    expect(result.swapIntent).toEqual({ from: 'XLM', to: 'USDC' })
    expect(result.response).toMatch(/Swap screen/)
  })

  it('history helper says history could not be read when no source can be queried', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch')

    try {
      // A contract address, no spending account, and no indexer URL: there is
      // nothing to ask, so the answer must not be "no recent transactions".
      const output = await fetchHistory(CONTRACT_ADDRESS, 10, 'mainnet', {
        horizonUrl: 'https://horizon.stellar.org',
        wraithUrl: '',
      })

      expect(output).toContain('History could not be read')
      expect(output).not.toContain("don't have any recent transactions")
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('history helper returns smart-wallet sends when sender is the C... contract and Horizon is queried by G... fee payer', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          records: [
            {
              id: 'op_smart_wallet_101',
              type: 'invoke_host_function',
              created_at: '2026-11-24T10:00:00Z',
              asset_balance_changes: [
                {
                  type: 'transfer',
                  asset_type: 'credit_alphanum4',
                  asset_code: 'USDC',
                  asset_issuer: INVEST_ISSUER,
                  from: CONTRACT_ADDRESS,
                  to: COUNTERPARTY_ADDRESS,
                  amount: '42.5000000',
                },
              ],
            },
          ],
        },
      }),
    } as Response)

    try {
      const output = await fetchHistory(CONTRACT_ADDRESS, 10, 'mainnet', {
        horizonUrl: 'https://horizon.stellar.org',
        relatedAddresses: [TEST_ADDRESS],
      })
      expect(output).toContain('Sent')
      expect(output).toContain('42.5000000')
      expect(output).toContain('USDC')
      expect(output).toContain(COUNTERPARTY_ADDRESS)
      expect(fetchMock).toHaveBeenCalled()
      const calledUrl = fetchMock.mock.calls[0][0] as string
      expect(calledUrl).toContain('/accounts/' + TEST_ADDRESS + '/operations')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('history helper accepts C... contract address directly without failing validation', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        transfers: [
          {
            id: 1,
            eventType: 'transfer',
            fromAddress: CONTRACT_ADDRESS,
            toAddress: COUNTERPARTY_ADDRESS,
            amount: '50000000',
            ledgerClosedAt: '2026-11-24T10:00:00Z',
            contractId: NATIVE_SAC_MAINNET,
          },
        ],
      }),
    } as Response)

    try {
      const output = await fetchHistory(CONTRACT_ADDRESS, 10, 'mainnet', {
        wraithUrl: 'https://wraith.test',
      })
      expect(output).not.toContain('Invalid Stellar address')
      expect(output).toContain('Sent')
      expect(output).toContain('5.0000000 XLM')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0][0])).toContain('/transfers/address/' + CONTRACT_ADDRESS)
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('history helper converts indexer base-unit amounts, identifies native vs token contracts, and marks missing asset/amount unknown', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/operations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ _embedded: { records: [] } }),
        } as Response
      }
      if (urlStr.includes('/transfers/address/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hasMore: false,
            nextCursor: null,
            limit: 10,
            offset: 0,
            transfers: [
              {
                id: 1,
                eventType: 'transfer',
                fromAddress: COUNTERPARTY_ADDRESS,
                toAddress: TEST_ADDRESS,
                amount: '1000000000',
                ledger: 12345,
                ledgerClosedAt: '2026-11-24T10:00:00Z',
                txHash: '0xabc123',
                contractId: TOKEN_CONTRACT_ID,
              },
              {
                id: 2,
                eventType: 'transfer',
                fromAddress: COUNTERPARTY_ADDRESS,
                toAddress: TEST_ADDRESS,
                ledger: 12346,
                ledgerClosedAt: '2026-11-24T10:01:00Z',
                txHash: '0xabc124',
              },
            ],
          }),
        } as Response
      }
      return { ok: false, status: 404 } as Response
    })

    try {
      const output = await fetchHistory(TEST_ADDRESS, 10, 'mainnet', {
        wraithUrl: 'https://wraith.test',
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(output).toContain('Received')
      expect(output).toContain('100.0000000')
      expect(output).toContain(`Token (${TOKEN_CONTRACT_ID})`)
      expect(output).not.toContain('1000000000')
      expect(output).toContain('unknown unknown')
      const wraithCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/transfers/address/'))
      expect(String(wraithCall?.[0])).toContain('network=mainnet')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('formatAsset does not label non-native XLM or missing asset/amount as XLM or 0', async () => {
    const fakeXlmIssuer = Keypair.random().publicKey()
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          records: [
            {
              id: 'op_fake_xlm',
              type: 'payment',
              created_at: '2026-11-24T10:00:00Z',
              from: COUNTERPARTY_ADDRESS,
              to: TEST_ADDRESS,
              amount: '10.0000000',
              asset_type: 'credit_alphanum4',
              asset_code: 'XLM',
              asset_issuer: fakeXlmIssuer,
            },
            {
              id: 'op_missing_fields',
              type: 'payment',
              created_at: '2026-11-24T10:01:00Z',
              from: COUNTERPARTY_ADDRESS,
              to: TEST_ADDRESS,
            },
          ],
        },
      }),
    } as Response)

    try {
      const output = await fetchHistory(TEST_ADDRESS, 10, 'mainnet', {
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(output).toContain(`10.0000000 XLM (${fakeXlmIssuer})`)
      expect(output).toContain('unknown unknown')
      expect(output).not.toContain('10.0000000 XLM (from')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('reports unmapped Horizon operations honestly instead of claiming no recent transactions', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          records: [
            {
              id: 'op_manage_data',
              type: 'manage_data',
              created_at: '2026-11-24T10:00:00Z',
            },
          ],
        },
      }),
    } as Response)

    try {
      const output = await fetchHistory(TEST_ADDRESS, 10, 'mainnet', {
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(output).not.toContain("You don't have any recent transactions")
      expect(output).toContain('none of the operations were transfers or swaps')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('get_transfer_history honours direction filter and passes it to Wraith', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/operations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            _embedded: {
              records: [
                {
                  id: 'op_sent_1',
                  type: 'payment',
                  created_at: '2026-11-24T10:00:00Z',
                  from: CONTRACT_ADDRESS,
                  to: COUNTERPARTY_ADDRESS,
                  amount: '15.0000000',
                  asset_type: 'native',
                },
                {
                  id: 'op_recv_1',
                  type: 'payment',
                  created_at: '2026-11-24T10:05:00Z',
                  from: COUNTERPARTY_ADDRESS,
                  to: CONTRACT_ADDRESS,
                  amount: '25.0000000',
                  asset_type: 'native',
                },
              ],
            },
          }),
        } as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ transfers: [] }),
      } as Response
    })

    try {
      const llm = scripted([
        {
          text: '',
          toolCalls: [
            {
              id: 'th_out',
              name: 'get_transfer_history',
              input: { address: CONTRACT_ADDRESS, direction: 'outgoing', limit: 10 },
            },
          ],
        },
        { text: 'Outgoing only.', toolCalls: [] },
      ])

      await runAgent('show outgoing transfers', CONTRACT_ADDRESS, [], TEST_ADDRESS, undefined, llm, {
        horizonUrl: 'https://horizon.stellar.org',
        wraithUrl: 'https://wraith.test',
      })

      const toolResult = llm.results[0][0].content
      expect(toolResult).toContain('Sent')
      expect(toolResult).toContain('15.0000000')
      expect(toolResult).not.toContain('Received')
      expect(toolResult).not.toContain('25.0000000')
      const wraithCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('/transfers/address/'))
      expect(String(wraithCall?.[0])).toContain('direction=outgoing')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('/history 5000 is clamped to 50', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ _embedded: { records: [] } }),
    } as Response)

    try {
      const llm = scripted([])
      await runAgent('/history 5000', wallet, [], TEST_ADDRESS, undefined, llm, {
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(fetchMock).toHaveBeenCalled()
      const calledUrl = String(fetchMock.mock.calls[0][0])
      expect(calledUrl).toContain('limit=50')
      expect(calledUrl).not.toContain('limit=5000')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('/history -1 is clamped to 1', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ _embedded: { records: [] } }),
    } as Response)

    try {
      const llm = scripted([])
      await runAgent('/history -1', wallet, [], TEST_ADDRESS, undefined, llm, {
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(fetchMock).toHaveBeenCalled()
      const calledUrl = String(fetchMock.mock.calls[0][0])
      expect(calledUrl).toContain('limit=1')
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('a failed Horizon read is reported as a failed read', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Horizon offline'))

    try {
      const output = await fetchHistory(TEST_ADDRESS, 10, 'mainnet', {
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(output).toContain('could not be read')
      expect(output).not.toContain("You don't have any recent transactions")
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('a failed indexer read is reported as a failed read', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
      const urlStr = String(url)
      if (urlStr.includes('/operations')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ _embedded: { records: [] } }),
        } as Response
      }
      throw new Error('Wraith indexer timeout')
    })

    try {
      const output = await fetchHistory(TEST_ADDRESS, 10, 'mainnet', {
        wraithUrl: 'https://wraith.test',
        horizonUrl: 'https://horizon.stellar.org',
      })
      expect(output).toContain('could not be read')
      expect(output).not.toContain("You don't have any recent transactions")
    } finally {
      fetchMock.mockRestore()
    }
  })

  it('get_transfer_history with valid address succeeds', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        _embedded: {
          records: [
            {
              id: 'op_payment_1',
              type: 'payment',
              created_at: '2026-11-24T11:00:00Z',
              from: COUNTERPARTY_ADDRESS,
              to: TEST_ADDRESS,
              amount: '75.0000000',
              asset_type: 'native',
            },
          ],
        },
      }),
    } as Response)

    try {
      const llm = scripted([
        {
          text: '',
          toolCalls: [
            {
              id: 'th1',
              name: 'get_transfer_history',
              input: { address: TEST_ADDRESS, direction: 'both', limit: 10 },
            },
          ],
        },
        { text: 'Here is your history.', toolCalls: [] },
      ])

      const result = await runAgent('show my transfer history', wallet, [], TEST_ADDRESS, undefined, llm, {
        horizonUrl: 'https://horizon.stellar.org',
      })

      const toolResult = llm.results[0][0].content
      expect(toolResult).toContain('Received')
      expect(toolResult).toContain('75.0000000')
      expect(toolResult).toContain('XLM')
      expect(toolResult).toContain(COUNTERPARTY_ADDRESS)
      expect(result.response).toBe('Here is your history.')
    } finally {
      fetchMock.mockRestore()
    }
  })
})
