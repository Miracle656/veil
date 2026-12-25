import { jest, describe, it, expect, beforeEach } from '@jest/globals'

// ── Shared mock state ─────────────────────────────────────────────────────────
// Declared before unstable_mockModule so the factory closure captures them.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockToXDR: any = jest.fn().mockReturnValue('mock-xdr-string')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockBuild: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockSetTimeout: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockAddMemo: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockAddOperation: any = jest.fn()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockTxInstance: any = {
  addOperation: mockAddOperation,
  addMemo: mockAddMemo,
  setTimeout: mockSetTimeout,
  build: mockBuild,
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockLoadAccount: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockOperationPayment: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockOperationPathPayment: any = jest.fn()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockOperationChangeTrust: any = jest.fn()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mockStrictSendPaths: any = jest.fn().mockReturnValue({
  call: (jest.fn() as any).mockResolvedValue({
    records: [{ path: [], destination_amount: '100' }],
  }),
})

// ── ESM mock (must precede dynamic import of txBuilder) ───────────────────────

jest.unstable_mockModule('@stellar/stellar-sdk', () => {
  const nativeAsset = {
    isNative: () => true,
    getCode: () => 'XLM',
    getIssuer: () => '',
  }

  function AssetConstructor(code: string, issuer: string) {
    return { isNative: () => false, getCode: () => code, getIssuer: () => issuer }
  }
  (AssetConstructor as any).native = () => nativeAsset

  return {
    Horizon: {
      Server: jest.fn().mockImplementation(() => ({
        loadAccount: mockLoadAccount,
        strictSendPaths: mockStrictSendPaths,
      })),
    },
    TransactionBuilder: jest.fn().mockImplementation(() => mockTxInstance),
    Networks: {
      TESTNET: 'Test SDF Network ; September 2015',
      PUBLIC: 'Public Global Stellar Network ; September 2015',
    },
    Operation: {
      payment: mockOperationPayment,
      pathPaymentStrictSend: mockOperationPathPayment,
      changeTrust: mockOperationChangeTrust,
    },
    Asset: AssetConstructor,
    BASE_FEE: '100',
    rpc: { Server: jest.fn() },
    Contract: jest.fn(),
    Account: jest.fn(),
    Keypair: { random: jest.fn().mockReturnValue({ publicKey: () => 'GRANDOM' }) },
    // `assets.ts` imports StrKey, and txBuilder now reaches it through
    // `isRegisteredIssuer`, so the mock has to provide it or the whole module
    // graph fails to link. A shape check, NOT real validation — it accepts
    // 56 characters with the right alphabet and does not verify the checksum.
    // Nothing in this file tests address validation; if something here ever
    // does, use the real StrKey rather than widening this.
    StrKey: {
      isValidEd25519PublicKey: (value: unknown) =>
        typeof value === 'string' && /^G[A-Z2-7]{55}$/.test(value),
      isValidContract: (value: unknown) =>
        typeof value === 'string' && /^C[A-Z2-7]{55}$/.test(value),
    },
    nativeToScVal: jest.fn(),
    scValToNative: jest.fn(),
  }
})

// Dynamic import AFTER mock registration so txBuilder receives the mock
const { buildPayment, buildSwap, getBalances } = await import('../txBuilder.js')
import type { PaymentInput, SwapInput } from '../txBuilder.js'
import { registeredAsset, USDC_TESTNET_ISSUER } from '../assets.js'

// ── Helpers ───────────────────────────────────────────────────────────────────

function resetChain() {
  mockAddOperation.mockReturnValue(mockTxInstance)
  mockAddMemo.mockReturnValue(mockTxInstance)
  mockSetTimeout.mockReturnValue(mockTxInstance)
  mockBuild.mockReturnValue({ toXDR: mockToXDR })
  mockToXDR.mockReturnValue('mock-xdr-string')
}

function makeAccount(balances: object[] = [{ asset_type: 'native', balance: '100.0000000' }]) {
  return { id: 'GTEST', balances }
}

// A recipient with the shape of a real account address (56 characters).
const DEST = 'G' + 'A'.repeat(55)

// ── buildPayment ──────────────────────────────────────────────────────────────

describe('buildPayment', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetChain()
    mockLoadAccount.mockResolvedValue(makeAccount())
  })

  it('bare registered code resolves to registered issuer', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'USDC', amount: 10, wallet_address: 'GSOURCE' }
    const result = await buildPayment(input)
    expect(result).toBe('mock-xdr-string')
    expect(mockOperationPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: DEST,
        amount: '10.0000000',
        asset: expect.objectContaining({
          getCode: expect.any(Function),
          getIssuer: expect.any(Function),
        }),
      }),
    )
    const callArg = mockOperationPayment.mock.calls[0][0]
    expect(callArg.asset.getCode()).toBe('USDC')
    const expectedIssuer = registeredAsset('USDC')!.issuer
    expect(callArg.asset.getIssuer()).toBe(expectedIssuer)
  })

  it('registered code with wrong issuer is refused', async () => {
    const wrongIssuer = 'G' + 'B'.repeat(55)
    const input: PaymentInput = {
      to_address: DEST,
      asset: `USDC:${wrongIssuer}`,
      amount: 10,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('does not match')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('unregistered CODE:ISSUER is accepted', async () => {
    const customIssuer = 'G' + 'C'.repeat(55)
    const input: PaymentInput = {
      to_address: DEST,
      asset: `CUSTOM:${customIssuer}`,
      amount: 10,
      wallet_address: 'GSOURCE',
    }
    const result = await buildPayment(input)
    expect(result).toBe('mock-xdr-string')
    expect(mockOperationPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        asset: expect.objectContaining({
          getCode: expect.any(Function),
          getIssuer: expect.any(Function),
        }),
      }),
    )
    const callArg = mockOperationPayment.mock.calls[0][0]
    expect(callArg.asset.getCode()).toBe('CUSTOM')
    expect(callArg.asset.getIssuer()).toBe(customIssuer)
  })

  it('C address recipient returns plain message', async () => {
    const cAddress = 'C' + 'A'.repeat(55)
    const input: PaymentInput = {
      to_address: cAddress,
      asset: 'XLM',
      amount: 10,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('Send screen')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('zero amount is refused', async () => {
    const input: PaymentInput = {
      to_address: DEST,
      asset: 'XLM',
      amount: 0,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('greater than zero')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('negative amount is refused', async () => {
    const input: PaymentInput = {
      to_address: DEST,
      asset: 'XLM',
      amount: -5,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('greater than zero')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('string amount is refused', async () => {
    const input = {
      to_address: DEST,
      asset: 'XLM',
      amount: 'five' as unknown as number,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('must be a number')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('amount with more than seven decimals is refused', async () => {
    const input: PaymentInput = {
      to_address: DEST,
      asset: 'XLM',
      amount: 1.00000001,
      wallet_address: 'GSOURCE',
    }
    await expect(buildPayment(input)).rejects.toThrow('seven decimal places')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('memo over 28 bytes is refused', async () => {
    const longMemo = 'a'.repeat(29)
    const input: PaymentInput = {
      to_address: DEST,
      asset: 'XLM',
      amount: 1,
      wallet_address: 'GSOURCE',
      memo: longMemo,
    }
    await expect(buildPayment(input)).rejects.toThrow('28 bytes')
    expect(mockOperationPayment).not.toHaveBeenCalled()
  })

  it('valid payment builds without error', async () => {
    const input: PaymentInput = {
      to_address: DEST,
      asset: 'XLM',
      amount: 1.0,
      wallet_address: 'GSOURCE',
    }
    const result = await buildPayment(input)
    expect(result).toBe('mock-xdr-string')
    expect(mockOperationPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        destination: DEST,
        amount: '1.0000000',
      }),
    )
  })

  it('returns an XDR string', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 10, wallet_address: 'GSOURCE' }
    expect(await buildPayment(input)).toBe('mock-xdr-string')
  })

  it('passes the correct destination to Operation.payment', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 5, wallet_address: 'GSOURCE' }
    await buildPayment(input)
    expect(mockOperationPayment).toHaveBeenCalledWith(
      expect.objectContaining({ destination: DEST }),
    )
  })

  it('formats amount to 7 decimal places', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1.5, wallet_address: 'GSOURCE' }
    await buildPayment(input)
    expect(mockOperationPayment).toHaveBeenCalledWith(
      expect.objectContaining({ amount: '1.5000000' }),
    )
  })

  it('adds text memo when memo is provided', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1, wallet_address: 'GSOURCE', memo: 'hello' }
    await buildPayment(input)
    expect(mockAddMemo).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'text', value: 'hello' }),
    )
  })

  it('does not add memo when memo is absent', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1, wallet_address: 'GSOURCE' }
    await buildPayment(input)
    expect(mockAddMemo).not.toHaveBeenCalled()
  })

  it('sets a 180-second timeout', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1, wallet_address: 'GSOURCE' }
    await buildPayment(input)
    expect(mockSetTimeout).toHaveBeenCalledWith(180)
  })

  it('loads the source account via wallet_address', async () => {
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1, wallet_address: 'GMYWALLET' }
    await buildPayment(input)
    expect(mockLoadAccount).toHaveBeenCalledWith('GMYWALLET')
  })

  it('throws when Horizon rejects (invalid wallet_address)', async () => {
    mockLoadAccount.mockRejectedValueOnce(new Error('Account not found'))
    const input: PaymentInput = { to_address: DEST, asset: 'XLM', amount: 1, wallet_address: 'GINVALID' }
    await expect(buildPayment(input)).rejects.toThrow('Account not found')
  })
})

// ── buildSwap ─────────────────────────────────────────────────────────────────

describe('buildSwap', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    resetChain()
    mockLoadAccount.mockResolvedValue(makeAccount())
  })

  it('returns an XDR string', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 10, wallet_address: 'GSOURCE' }
    expect(await buildSwap(input)).toBe('mock-xdr-string')
  })

  it('adds a pathPaymentStrictSend operation', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 5, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationPathPayment).toHaveBeenCalled()
  })

  it('formats sendAmount to 7 decimal places', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 3.14, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationPathPayment).toHaveBeenCalledWith(
      expect.objectContaining({ sendAmount: '3.1400000' }),
    )
  })

  it('defaults destMin to amount * 0.995 when min_received is absent', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 100, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationPathPayment).toHaveBeenCalledWith(
      expect.objectContaining({ destMin: (100 * 0.995).toFixed(7) }),
    )
  })

  it('uses explicit min_received as destMin', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 100, min_received: 95, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationPathPayment).toHaveBeenCalledWith(
      expect.objectContaining({ destMin: '95.0000000' }),
    )
  })

  it('prepends changeTrust when destination asset trustline is missing', async () => {
    mockLoadAccount.mockResolvedValueOnce(makeAccount([]))
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'USDC:GUSDC_ISSUER', amount: 10, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationChangeTrust).toHaveBeenCalled()
  })

  it('does not prepend changeTrust when account already holds the destination asset', async () => {
    mockLoadAccount.mockResolvedValueOnce(makeAccount([
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: 'GUSDC_ISSUER', balance: '0.0000000' },
    ]))
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'USDC:GUSDC_ISSUER', amount: 10, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationChangeTrust).not.toHaveBeenCalled()
  })

  it('does not prepend changeTrust for native XLM destination', async () => {
    mockLoadAccount.mockResolvedValueOnce(makeAccount([]))
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 10, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockOperationChangeTrust).not.toHaveBeenCalled()
  })

  it('sets a 180-second timeout', async () => {
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 1, wallet_address: 'GSOURCE' }
    await buildSwap(input)
    expect(mockSetTimeout).toHaveBeenCalledWith(180)
  })

  it('throws for malformed asset string (missing issuer)', async () => {
    const input: SwapInput = { from_asset: 'BADTOKEN', to_asset: 'XLM', amount: 1, wallet_address: 'GSOURCE' }
    await expect(buildSwap(input)).rejects.toThrow(/"BADTOKEN" must be "CODE:ISSUER"/)
  })

  it('throws when Horizon rejects (invalid wallet_address)', async () => {
    mockLoadAccount.mockRejectedValueOnce(new Error('Account not found'))
    const input: SwapInput = { from_asset: 'XLM', to_asset: 'XLM', amount: 1, wallet_address: 'GINVALID' }
    await expect(buildSwap(input)).rejects.toThrow('Account not found')
  })
})

describe('getBalances', () => {
  // Breaks: somebody who added money to a liquidity pool cannot ask the assistant for a balance any more.
  it('reads the rest of an account that also holds shares of a liquidity pool, and says that there are some', async () => {
    mockLoadAccount.mockResolvedValueOnce(makeAccount([
      { asset_type: 'liquidity_pool_shares', liquidity_pool_id: 'a'.repeat(64), balance: '12.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: USDC_TESTNET_ISSUER, balance: '5.0000000' },
      { asset_type: 'native', balance: '40.0000000' },
    ]))
    expect(await getBalances('GSOURCE')).toEqual({
      [`USDC:${USDC_TESTNET_ISSUER}`]: '5.0000000',
      USDC: '5.0000000',
      XLM_feepayer: '40.0000000',
      XLM: '40.0000000',
      LIQUIDITY_POOLS: 'Some money is in liquidity pools and is not in these figures. Pools in the web wallet shows it.',
    })
  })
})

describe('buildPayment refusals', () => {
  const base = { asset: 'XLM', wallet_address: 'GSOURCE' }

  it('throws PaymentInputError, so a refusal can never be mistaken for a transaction', async () => {
    await expect(buildPayment({ ...base, to_address: DEST, amount: 0 } as PaymentInput)).rejects.toMatchObject({
      name: 'PaymentInputError',
    })
  })

  it('refuses a recipient that is not an account address', async () => {
    for (const to_address of ['', 'not-an-address', 'XDEST']) {
      await expect(buildPayment({ ...base, to_address, amount: 1 } as PaymentInput)).rejects.toThrow('not a valid Stellar address')
    }
  })

  it('refuses an amount smaller than the smallest unit instead of rounding it up', async () => {
    // 1.5e-7 used to pass (no digits after a dot to count) and become 0.0000002.
    await expect(buildPayment({ ...base, to_address: DEST, amount: 1.5e-7 } as PaymentInput)).rejects.toThrow('seven decimal places')
    await expect(buildPayment({ ...base, to_address: DEST, amount: 1e-8 } as PaymentInput)).rejects.toThrow('seven decimal places')
  })

  it('accepts amounts that are exact to seven places', async () => {
    for (const amount of [1e-7, 0.1, 0.1234567, 25, 1e3]) {
      await expect(buildPayment({ ...base, to_address: DEST, amount } as PaymentInput)).resolves.toBe('mock-xdr-string')
    }
  })
})
