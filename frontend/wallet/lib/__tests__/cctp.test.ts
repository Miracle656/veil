/**
 * @jest-environment node
 */

import { keccak_256 } from '@noble/hashes/sha3'

import {
  BASE_SEPOLIA,
  SOURCE_CHAINS,
  CCTP_STELLAR_TESTNET,
  SELECTORS,
  STELLAR_DOMAIN,
  bytesToHex,
  checkDeposit,
  contractBytes32,
  depositBurn,
  encodeAllowance,
  encodeApprove,
  encodeBalanceOf,
  encodeDepositForBurnWithHook,
  fastFeeBps,
  fastMaxFee,
  formatStellarUsdc,
  forwarderHookData,
  hexToBytes,
  parseCctpMessage,
  parseForwardRecipient,
  parseUsdc,
} from '../cctp'
import fixture from './fixtures/cctp-base-sepolia-to-stellar.json'

const real = () => parseCctpMessage(hexToBytes(fixture.message))
const SENDER = 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB'
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const FORWARDER = contractBytes32(CCTP_STELLAR_TESTNET.forwarder)

/** The real message, with one field rewritten. */
function edited(offset: number, bytes: Uint8Array): Uint8Array {
  const message = hexToBytes(fixture.message)
  message.set(bytes, offset)
  return message
}

describe('reading a CCTP V2 message', () => {
  // The fixture is a real transfer from Base Sepolia that Circle's forwarder delivered on testnet.
  it('reads the real Base Sepolia to Stellar transfer', () => {
    const m = real()
    expect(m).toMatchObject({
      version: 1,
      sourceDomain: BASE_SEPOLIA.domain,
      destinationDomain: STELLAR_DOMAIN,
      nonce: '0xede11298b12929fda07f9ccd85fb4dd05368a21e49f890f9d98ac74ff00cede8',
      sender: '0x' + BASE_SEPOLIA.tokenMessenger.slice(2).toLowerCase().padStart(64, '0'),
      recipient: contractBytes32(CCTP_STELLAR_TESTNET.tokenMessengerMinter),
      destinationCaller: FORWARDER,
      minFinalityThreshold: 1000,
      finalityThresholdExecuted: 1000,
    })
    expect(m.burn).toMatchObject({
      version: 1,
      burnToken: '0x' + BASE_SEPOLIA.usdc.slice(2).toLowerCase().padStart(64, '0'),
      mintRecipient: FORWARDER,
      amount: 25_003_251n,
      maxFee: 3251n,
      feeExecuted: 3250n,
      expirationBlock: 6_188_984n,
    })
    expect(parseForwardRecipient(m.burn.hookData)).toBe(SENDER)
  })

  it('refuses bytes too short to be a burn message', () => {
    expect(() => parseCctpMessage(new Uint8Array(200))).toThrow(/not a CCTP V2 burn message/)
  })
})

describe('checkDeposit', () => {
  it('delivers the amount less Circle’s fee, in Stellar’s 7 decimals, to the address in the hook', () => {
    expect(checkDeposit(real())).toEqual({
      ok: true,
      recipient: SENDER,
      units: (25_003_251n - 3250n) * 10n,
      nonce: '0xede11298b12929fda07f9ccd85fb4dd05368a21e49f890f9d98ac74ff00cede8',
      expirationLedger: 6_188_984,
    })
  })

  it('refuses a transfer to another chain', () => {
    const message = edited(8, new Uint8Array([0, 0, 0, 6]))
    expect(checkDeposit(parseCctpMessage(message))).toEqual({ ok: false, reason: 'This transfer is not going to Stellar.' })
  })

  // Breaks: Veil would hand the forwarder a message whose USDC is minted somewhere it cannot pass on.
  it.each([
    ['the mint recipient', 148 + 36],
    ['the destination caller', 108],
  ])('refuses a transfer when %s is not the forwarder', (_field, offset) => {
    const plan = checkDeposit(parseCctpMessage(edited(offset, new Uint8Array(32).fill(7))))
    expect(plan).toEqual({ ok: false, reason: expect.stringMatching(/does not go through Circle's forwarder/) })
  })

  it('refuses a transfer whose hook names no Stellar address', () => {
    const message = hexToBytes(fixture.message)
    message.set(new TextEncoder().encode('X'.repeat(8)), 148 + 228 + 32)
    expect(checkDeposit(parseCctpMessage(message))).toEqual({ ok: false, reason: expect.stringMatching(/does not name a Stellar address/) })
  })
})

describe('the forwarder hook', () => {
  it('is what the real transfer carried', () => {
    expect(bytesToHex(forwarderHookData(SENDER))).toBe(bytesToHex(real().burn.hookData))
  })

  it('carries a wallet contract address too, and reads back', () => {
    expect(parseForwardRecipient(forwarderHookData(WALLET))).toBe(WALLET)
  })

  it('refuses text that is not a Stellar address', () => {
    expect(() => forwarderHookData('0x2fD58815305AAe7A561bcf01f9262972531f7B13')).toThrow(/not a Stellar address/)
    expect(parseForwardRecipient(new Uint8Array(40))).toBeNull()
  })
})

describe('encoding the burn', () => {
  const selector = (signature: string) => bytesToHex(keccak_256(new TextEncoder().encode(signature)).slice(0, 4))

  it('uses the right function selectors', () => {
    expect(SELECTORS).toEqual({
      approve: selector('approve(address,uint256)'),
      balanceOf: selector('balanceOf(address)'),
      allowance: selector('allowance(address,address)'),
      depositForBurnWithHook: selector('depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes)'),
    })
  })

  it('lays out depositForBurnWithHook: eight head words, then the hook bytes', () => {
    const data = encodeDepositForBurnWithHook(depositBurn(BASE_SEPOLIA, WALLET, 2_000_000n, { maxFee: 261n }))
    const words = data.slice(10).match(/.{64}/g) ?? []
    expect(data.slice(0, 10)).toBe(SELECTORS.depositForBurnWithHook)
    expect(BigInt('0x' + words[0])).toBe(2_000_000n)
    expect(BigInt('0x' + words[1])).toBe(27n)
    expect('0x' + words[2]).toBe(FORWARDER)
    expect('0x' + words[3].slice(24)).toBe(BASE_SEPOLIA.usdc.toLowerCase())
    expect('0x' + words[4]).toBe(FORWARDER)
    expect(BigInt('0x' + words[5])).toBe(261n)
    expect(BigInt('0x' + words[6])).toBe(1000n)
    expect(BigInt('0x' + words[7])).toBe(256n)
    expect(BigInt('0x' + words[8])).toBe(88n)
    expect(words).toHaveLength(9 + 3)
    expect(parseForwardRecipient(hexToBytes(words.slice(9).join('').slice(0, 176)))).toBe(WALLET)
  })

  it('makes a Standard transfer free and slow', () => {
    expect(depositBurn(BASE_SEPOLIA, WALLET, 1n, null)).toMatchObject({ maxFee: 0n, minFinalityThreshold: 2000 })
  })

  it('encodes the token calls', () => {
    const owner = '0x2fD58815305AAe7A561bcf01f9262972531f7B13'
    expect(encodeBalanceOf(owner)).toBe('0x70a08231' + owner.slice(2).toLowerCase().padStart(64, '0'))
    expect(encodeAllowance(owner, BASE_SEPOLIA.tokenMessenger)).toHaveLength(2 + 8 + 128)
    expect(encodeApprove(BASE_SEPOLIA.tokenMessenger, 5n)).toMatch(/^0x095ea7b3[0-9a-f]{64}0{63}5$/)
    expect(() => encodeBalanceOf('0x1234')).toThrow(/Not an EVM address/)
  })
})

describe('amounts', () => {
  it('allows Circle its quoted Fast fee, rounded up, plus a unit', () => {
    expect(fastMaxFee(25_000_000n, 1.3)).toBe(3251n)
    expect(fastMaxFee(1n, 1.3)).toBe(2n)
    expect(fastMaxFee(1_000_000n, 0)).toBe(1n)
  })

  it('reads USDC typed by a person, and refuses what is not an amount', () => {
    expect(parseUsdc('2.5')).toBe(2_500_000n)
    expect(parseUsdc(' 0.000001 ')).toBe(1n)
    for (const bad of ['', '0', '1.2345678', '-1', 'abc', '1e3']) expect(parseUsdc(bad)).toBeNull()
  })

  it('shows Stellar USDC units without trailing zeros', () => {
    expect(formatStellarUsdc(250_000_010n)).toBe('25.000001')
    expect(formatStellarUsdc(20_000_000n)).toBe('2')
  })
})

describe("Circle's Fast fee", () => {
  it('reads the Fast row of the quote', async () => {
    const quote = [{ finalityThreshold: 1000, minimumFee: 1.3 }, { finalityThreshold: 2000, minimumFee: 0 }]
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify(quote)))
    await expect(fastFeeBps(6, fetchImpl)).resolves.toBe(1.3)
    expect(fetchImpl).toHaveBeenCalledWith('https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/6/27', expect.anything())
  })

  it('is unknown when Circle does not answer, or answers nonsense', async () => {
    await expect(fastFeeBps(6, jest.fn(async () => new Response('', { status: 500 })))).resolves.toBeNull()
    await expect(fastFeeBps(6, jest.fn(async () => new Response('[{"finalityThreshold":1000,"minimumFee":-1}]')))).resolves.toBeNull()
  })
})

describe('the source chains', () => {
  // Breaks: a copied entry that kept another chain's number would burn on the wrong chain, or never be delivered.
  it('are told apart by name, domain, chain id and USDC', () => {
    for (const key of ['name', 'domain', 'chainId', 'usdc'] as const) {
      expect(new Set(SOURCE_CHAINS.map((c) => String(c[key]).toLowerCase())).size).toBe(SOURCE_CHAINS.length)
    }
    expect(SOURCE_CHAINS.map((c) => c.domain)).not.toContain(27)
  })

  it('each burn their own USDC, aimed at Stellar', () => {
    for (const chain of SOURCE_CHAINS) {
      const words = encodeDepositForBurnWithHook(depositBurn(chain, WALLET, 1_000_000n, null)).slice(10).match(/.{64}/g) ?? []
      expect(BigInt('0x' + words[1])).toBe(27n)
      expect('0x' + words[3].slice(24)).toBe(chain.usdc.toLowerCase())
      expect(chain.tokenMessenger).toMatch(/^0x[0-9a-fA-F]{40}$/)
    }
  })
})
