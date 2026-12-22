/**
 * @jest-environment node
 */

import { readFileSync } from 'fs'
import { join } from 'path'

import { p256 } from '@noble/curves/nist'
import { keccak_256 } from '@noble/hashes/sha3'
import { Address, Asset, Keypair, Networks, StrKey, hash, xdr } from '@stellar/stellar-sdk'

import { USDC_MAINNET_ISSUER } from '../assets'
import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  MAINNET_MAX_DEPOSIT,
  MAINNET_MIN_DEPOSIT,
  MAINNET_SOURCE_CHAINS,
  MAINNET_WALLET_FACTORY,
  SOURCE_CHAINS,
  CCTP_STELLAR,
  CCTP_STELLAR_MAINNET,
  CCTP_STELLAR_TESTNET,
  IRIS,
  SELECTORS,
  STELLAR_DOMAIN,
  V1_WALLET_WASM_HASH,
  VEIL_ANDROID_ORIGIN,
  VEIL_RP_ID,
  VEIL_WEB_ORIGIN,
  amountRefusal,
  bringsToMainnet,
  burnRefusal,
  bytesToHex,
  checkDeposit,
  checkRecipient,
  contractBytes32,
  decodeDepositForBurnWithHook,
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
  mainnetWalletOf,
  parseCctpMessage,
  parseForwardRecipient,
  parseUsdc,
  sourceChains,
  walletSetupCall,
  type BurnParams,
} from '../cctp'
import { NETWORKS } from '../network'
import fixture from './fixtures/cctp-base-sepolia-to-stellar.json'
import mainnetFixture from './fixtures/cctp-base-to-stellar-mainnet.json'

const real = () => parseCctpMessage(hexToBytes(fixture.message))
const realMainnet = () => parseCctpMessage(hexToBytes(mainnetFixture.message))
const SENDER = 'GCMEXYK6J6PKCMTOPZ4E3T3W45CRVMZ3BTZXIJYH5D4HM5ADIONBPQNB'
/** Who the real mainnet transfer was for. */
const MAINNET_RECIPIENT = 'GAMNA2Q6NTZSUBLMEXLTIXYORE7OXJJBMEGIX7T2OXDAKIA7CCKN4RJV'
const WALLET = 'CDS2E2O33WQ7I4OYOHEF3ZQQHQOW4YORDKPSY6JXVG3F75XMZ6QRQ4I5'
const FORWARDER = contractBytes32(CCTP_STELLAR_TESTNET.forwarder)
const MAINNET_FORWARDER = contractBytes32(CCTP_STELLAR_MAINNET.forwarder)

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
      recipient: contractBytes32(CCTP_STELLAR_TESTNET.minter),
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
    await expect(fastFeeBps(6, 'testnet', fetchImpl)).resolves.toBe(1.3)
    expect(fetchImpl).toHaveBeenCalledWith('https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/6/27', expect.anything())
  })

  it("asks Circle's mainnet service for a transfer to Stellar mainnet", async () => {
    const quote = [{ finalityThreshold: 1000, minimumFee: 1.3 }]
    const fetchImpl = jest.fn(async () => new Response(JSON.stringify(quote)))
    await expect(fastFeeBps(6, 'mainnet', fetchImpl)).resolves.toBe(1.3)
    expect(fetchImpl).toHaveBeenCalledWith('https://iris-api.circle.com/v2/burn/USDC/fees/6/27', expect.anything())
  })

  it('is unknown when Circle does not answer, or answers nonsense', async () => {
    await expect(fastFeeBps(6, 'testnet', jest.fn(async () => new Response('', { status: 500 })))).resolves.toBeNull()
    await expect(
      fastFeeBps(6, 'testnet', jest.fn(async () => new Response('[{"finalityThreshold":1000,"minimumFee":-1}]'))),
    ).resolves.toBeNull()
  })
})

describe.each([
  ['testnet', SOURCE_CHAINS],
  ['mainnet', MAINNET_SOURCE_CHAINS],
])('the source chains of %s', (_network, chains) => {
  // Breaks: a copied entry that kept another chain's number would burn on the wrong chain, or never be delivered.
  it('are told apart by name, domain, chain id, USDC, RPC and explorer', () => {
    for (const key of ['name', 'domain', 'chainId', 'usdc', 'rpcUrl', 'explorer'] as const) {
      expect(new Set(chains.map((c) => String(c[key]).toLowerCase())).size).toBe(chains.length)
    }
    expect(chains.map((c) => c.domain)).not.toContain(27)
  })

  it('each burn their own USDC, aimed at Stellar', () => {
    for (const chain of chains) {
      const words = encodeDepositForBurnWithHook(depositBurn(chain, WALLET, 1_000_000n, null)).slice(10).match(/.{64}/g) ?? []
      expect(BigInt('0x' + words[1])).toBe(27n)
      expect('0x' + words[3].slice(24)).toBe(chain.usdc.toLowerCase())
      expect(chain.tokenMessenger).toMatch(/^0x[0-9a-fA-F]{40}$/)
    }
  })
})

describe('mainnet', () => {
  // Circle's published ids (developers.circle.com/cctp/references/stellar-contracts).
  const CIRCLE_ON_MAINNET = {
    forwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
    transmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
    minter: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
  }

  it("names Circle's mainnet contracts, none of them testnet's, and Circle's USDC", () => {
    expect(CCTP_STELLAR_MAINNET).toEqual({
      forwarder: CIRCLE_ON_MAINNET.forwarder,
      messageTransmitter: CIRCLE_ON_MAINNET.transmitter,
      minter: CIRCLE_ON_MAINNET.minter,
      usdc: new Asset('USDC', USDC_MAINNET_ISSUER).contractId(Networks.PUBLIC),
    })
    expect(CCTP_STELLAR).toEqual({ testnet: CCTP_STELLAR_TESTNET, mainnet: CCTP_STELLAR_MAINNET })
    for (const id of Object.values(CCTP_STELLAR_MAINNET)) {
      expect(StrKey.isValidContract(id)).toBe(true)
      expect(Object.values(CCTP_STELLAR_TESTNET)).not.toContain(id)
    }
  })

  it("asks Circle's mainnet attestation service, and testnet keeps the sandbox", () => {
    expect(IRIS).toEqual({ testnet: 'https://iris-api-sandbox.circle.com', mainnet: 'https://iris-api.circle.com' })
  })

  it('takes deposits from the same nine chains as testnet, each by its mainnet', () => {
    expect(sourceChains()).toBe(SOURCE_CHAINS)
    expect(sourceChains('testnet')).toBe(SOURCE_CHAINS)
    expect(sourceChains('mainnet')).toBe(MAINNET_SOURCE_CHAINS)
    expect(MAINNET_SOURCE_CHAINS[0]).toBe(BASE_MAINNET)
    // CCTP numbers a chain the same on both networks.
    expect(MAINNET_SOURCE_CHAINS.map((c) => c.domain)).toEqual(SOURCE_CHAINS.map((c) => c.domain))
    for (const [i, chain] of MAINNET_SOURCE_CHAINS.entries()) {
      const { chainId, usdc, tokenMessenger, gas, fast } = SOURCE_CHAINS[i]
      expect(chain).toMatchObject({ gas, fast })
      expect(chain.chainId).not.toBe(chainId)
      expect(chain.usdc).not.toBe(usdc)
      expect(chain.tokenMessenger).not.toBe(tokenMessenger)
    }
  })

  // Circle's published USDC addresses and domains, with each chain's own id
  // (developers.circle.com/stablecoins/usdc-contract-addresses, /cctp/references/contract-addresses).
  // Breaks: a burn of a token that is not Circle's USDC, or on another chain.
  it.each([
    ['Base', 6, 8453, '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', true, 'About 20 minutes'],
    ['Ethereum', 0, 1, '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', true, 'About 20 minutes'],
    ['Arbitrum', 3, 42161, '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', true, 'About 20 minutes'],
    ['OP Mainnet', 2, 10, '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', true, 'About 20 minutes'],
    ['Polygon', 7, 137, '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', false, 'Usually under a minute'],
    ['Avalanche', 1, 43114, '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E', false, 'Usually under a minute'],
    ['Unichain', 10, 130, '0x078D782b760474a361dDA0AF3839290b0EF57AD6', true, 'About 20 minutes'],
    ['Linea', 11, 59144, '0x176211869cA2b568f2A7D4EE941E073a821EE1ff', true, '6 to 32 hours'],
    ['World Chain', 14, 480, '0x79A02482A880bCE3F13e09Da970dC34db4CD24d1', true, 'About 20 minutes'],
  ])('knows %s as Circle does', (name, domain, chainId, usdc, fast, standard) => {
    const chain = MAINNET_SOURCE_CHAINS.find((c) => c.name === name)!
    expect(chain).toMatchObject({ domain, chainId, usdc, fast, standard, tokenMessenger: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d' })
    // An address typed wrong fails its own checksum (EIP-55).
    const plain = usdc.slice(2).toLowerCase()
    const digest = bytesToHex(keccak_256(new TextEncoder().encode(plain))).slice(2)
    expect('0x' + [...plain].map((c, i) => (parseInt(digest[i], 16) >= 8 ? c.toUpperCase() : c)).join('')).toBe(usdc)
    // Only Base has delivered a real transfer, and only the slow one asks the person to come back.
    expect(chain.tried).toBe(name === 'Base' ? true : undefined)
    expect(chain.comeBack).toBe(name === 'Linea' ? true : undefined)
  })

  // The fixture is a real transfer from Base that Circle's forwarder delivered on Stellar mainnet.
  it('reads a real Base to Stellar mainnet transfer, made through the chain and contracts Veil names', () => {
    const m = realMainnet()
    expect(m).toMatchObject({
      version: 1,
      sourceDomain: BASE_MAINNET.domain,
      destinationDomain: STELLAR_DOMAIN,
      sender: '0x' + BASE_MAINNET.tokenMessenger.slice(2).toLowerCase().padStart(64, '0'),
      recipient: contractBytes32(CCTP_STELLAR_MAINNET.minter),
      destinationCaller: MAINNET_FORWARDER,
    })
    expect(m.burn).toMatchObject({
      burnToken: '0x' + BASE_MAINNET.usdc.slice(2).toLowerCase().padStart(64, '0'),
      mintRecipient: MAINNET_FORWARDER,
      amount: 54_932_918n,
      feeExecuted: 7141n,
    })
    expect(parseForwardRecipient(m.burn.hookData)).toBe(MAINNET_RECIPIENT)
  })

  it("delivers a mainnet transfer through mainnet's contracts, and neither network delivers the other's", () => {
    expect(checkDeposit(realMainnet(), 'mainnet')).toEqual({
      ok: true,
      recipient: MAINNET_RECIPIENT,
      units: (54_932_918n - 7141n) * 10n,
      nonce: '0x4abedeb4f7febd71c0a4bf853eb32ff3775c0cf81c545a0070bcca5b88e2796d',
      expirationLedger: 66_095_328,
    })
    expect(checkDeposit(realMainnet())).toEqual({ ok: false, reason: 'This message is not a USDC transfer.' })
    expect(checkDeposit(real(), 'mainnet')).toEqual({ ok: false, reason: 'This message is not a USDC transfer.' })
  })

  // Breaks: Veil's XLM would pay to deliver dust.
  it('delivers nothing below 1 USDC on mainnet, and testnet has no minimum', () => {
    const withAmount = (message: string, amount: bigint) => {
      const bytes = hexToBytes(message)
      bytes.set(hexToBytes('0x' + amount.toString(16).padStart(64, '0')), 148 + 68)
      return parseCctpMessage(bytes)
    }
    expect(MAINNET_MIN_DEPOSIT).toBe(1_000_000n)
    expect(checkDeposit(withAmount(mainnetFixture.message, 999_999n), 'mainnet')).toEqual({
      ok: false,
      reason: 'On mainnet Veil delivers transfers of 1 USDC or more.',
      code: 'below-minimum',
    })
    expect(checkDeposit(withAmount(mainnetFixture.message, 1_000_000n), 'mainnet')).toMatchObject({ ok: true })
    expect(checkDeposit(withAmount(fixture.message, 500_000n))).toMatchObject({ ok: true })
  })

  it('burns for the mainnet forwarder, and testnet burns stay as they were', () => {
    expect(depositBurn(BASE_MAINNET, WALLET, 2_000_000n, null, 'mainnet')).toMatchObject({
      destinationDomain: STELLAR_DOMAIN,
      mintRecipient: MAINNET_FORWARDER,
      destinationCaller: MAINNET_FORWARDER,
      burnToken: BASE_MAINNET.usdc,
    })
    expect(depositBurn(BASE_SEPOLIA, WALLET, 2_000_000n, null)).toMatchObject({ mintRecipient: FORWARDER, destinationCaller: FORWARDER })
  })

  it('allows 1 to 100 USDC a transfer on mainnet, and any amount on testnet', () => {
    expect(MAINNET_MAX_DEPOSIT).toBe(100_000_000n)
    expect(amountRefusal(999_999n, 'mainnet')).toBe('Send at least 1 USDC.')
    expect(amountRefusal(1_000_000n, 'mainnet')).toBeNull()
    expect(amountRefusal(100_000_000n, 'mainnet')).toBeNull()
    expect(amountRefusal(100_000_001n, 'mainnet')).toBe('Send at most 100 USDC at a time.')
    expect(amountRefusal(1n)).toBeNull()
    expect(amountRefusal(10n ** 15n, 'testnet')).toBeNull()
  })
})

describe('reading a burn back', () => {
  const burn = () => depositBurn(BASE_SEPOLIA, WALLET, 2_000_000n, { maxFee: 261n })
  const data = () => encodeDepositForBurnWithHook(burn())
  /** `calldata` with `hex` in place of head word `i`. */
  const withWord = (calldata: string, i: number, hex: string) => calldata.slice(0, 10 + i * 64) + hex + calldata.slice(10 + (i + 1) * 64)
  const u256 = (n: bigint) => n.toString(16).padStart(64, '0')

  it('reads back what was encoded', () => {
    expect(decodeDepositForBurnWithHook(data())).toEqual({ ...burn(), burnToken: BASE_SEPOLIA.usdc.toLowerCase() })
  })

  it.each([
    ['another call', () => SELECTORS.approve + data().slice(10)],
    ['nothing after the selector', () => SELECTORS.depositForBurnWithHook],
    ['bytes that are not whole words', () => data() + 'ab'],
    ['text that is not hex', () => data().slice(0, -2) + 'zz'],
    ['the hook bytes somewhere else', () => withWord(data(), 7, u256(288n))],
    ['a hook longer than the call', () => withWord(data(), 8, u256(1000n))],
    ['a hook shorter than its words', () => withWord(data(), 8, u256(24n))],
    ['dirt after the hook', () => data().slice(0, -1) + '1'],
    ['an address word with its top bytes set', () => withWord(data(), 3, 'ff'.repeat(12) + BASE_SEPOLIA.usdc.slice(2))],
    ['a domain too big for a uint32', () => withWord(data(), 1, u256(1n << 32n))],
  ])('refuses %s', (_case, calldata) => {
    expect(() => decodeDepositForBurnWithHook(calldata())).toThrow('This is not a depositForBurnWithHook call.')
  })
})

describe('the check before a burn', () => {
  const OTHER_EVM = '0x' + '11'.repeat(20)
  const testnetBurn = () => depositBurn(BASE_SEPOLIA, WALLET, 2_000_000n, { maxFee: 261n })
  const onTestnet = (burn: BurnParams) =>
    burnRefusal(encodeDepositForBurnWithHook(burn), { chain: BASE_SEPOLIA, recipient: WALLET, amount: 2_000_000n })
  const mainnetBurn = (amount = 5_000_000n) => depositBurn(BASE_MAINNET, WALLET, amount, { maxFee: 651n }, 'mainnet')
  const onMainnet = (burn: BurnParams) =>
    burnRefusal(encodeDepositForBurnWithHook(burn), { chain: BASE_MAINNET, recipient: WALLET, amount: burn.amount, network: 'mainnet' })

  it('lets through the burn Veil builds, on each network', () => {
    expect(onTestnet(testnetBurn())).toBeNull()
    expect(onMainnet(mainnetBurn())).toBeNull()
  })

  const notForwarder = "This transfer does not go through Circle's forwarder on Stellar testnet, so nothing was sent."
  const notFor = 'This transfer does not name the Stellar address it is for, so nothing was sent.'
  // Breaks: USDC burned for anything but this network's forwarder and this recipient is not the deposit asked for, and may be lost.
  const tampered: [string, (burn: BurnParams) => BurnParams, string][] = [
    ["names mainnet's forwarder", (b) => ({ ...b, mintRecipient: MAINNET_FORWARDER, destinationCaller: MAINNET_FORWARDER }), notForwarder],
    ['mints to someone other than the forwarder', (b) => ({ ...b, mintRecipient: '0x' + '07'.repeat(32) }), notForwarder],
    ['lets someone other than the forwarder deliver it', (b) => ({ ...b, destinationCaller: '0x' + '07'.repeat(32) }), notForwarder],
    ['goes to another chain', (b) => ({ ...b, destinationDomain: 5 }), 'This transfer is not going to Stellar, so nothing was sent.'],
    ['burns another token', (b) => ({ ...b, burnToken: OTHER_EVM }), 'This transfer is not of USDC on Base Sepolia, so nothing was sent.'],
    ['names someone else on Stellar', (b) => ({ ...b, hookData: forwarderHookData(SENDER) }), notFor],
    ['names nobody on Stellar', (b) => ({ ...b, hookData: new Uint8Array(40) }), notFor],
    ['is for another amount', (b) => ({ ...b, amount: b.amount + 1n }), 'This transfer is not for the amount chosen, so nothing was sent.'],
  ]
  it.each(tampered)('refuses a burn that %s', (_case, tamper, reason) => {
    expect(onTestnet(tamper(testnetBurn()))).toBe(reason)
  })

  it("refuses, on mainnet, a burn that names testnet's forwarder", () => {
    expect(onMainnet({ ...mainnetBurn(), mintRecipient: FORWARDER, destinationCaller: FORWARDER })).toBe(
      "This transfer does not go through Circle's forwarder on Stellar mainnet, so nothing was sent.",
    )
  })

  it('refuses a source chain that is not one of the network’s, or not as Veil knows it', () => {
    const fromSepolia = encodeDepositForBurnWithHook(depositBurn(BASE_SEPOLIA, WALLET, 5_000_000n, null, 'mainnet'))
    expect(burnRefusal(fromSepolia, { chain: BASE_SEPOLIA, recipient: WALLET, amount: 5_000_000n, network: 'mainnet' })).toBe(
      'Veil does not take deposits to Stellar mainnet from Base Sepolia, so nothing was sent.',
    )
    for (const lookalike of [
      { ...BASE_SEPOLIA, usdc: OTHER_EVM },
      { ...BASE_SEPOLIA, tokenMessenger: OTHER_EVM },
      { ...BASE_SEPOLIA, chainId: BASE_MAINNET.chainId },
    ]) {
      const data = encodeDepositForBurnWithHook(depositBurn(lookalike, WALLET, 2_000_000n, null))
      expect(burnRefusal(data, { chain: lookalike, recipient: WALLET, amount: 2_000_000n })).toBe(
        'Veil does not take deposits to Stellar testnet from Base Sepolia, so nothing was sent.',
      )
    }
  })

  it('holds a mainnet burn to 1 to 100 USDC, and a testnet one to nothing', () => {
    expect(onMainnet(mainnetBurn(999_999n))).toBe('Send at least 1 USDC.')
    expect(onMainnet(mainnetBurn(1_000_000n))).toBeNull()
    expect(onMainnet(mainnetBurn(100_000_000n))).toBeNull()
    expect(onMainnet(mainnetBurn(100_000_001n))).toBe('Send at most 100 USDC at a time.')
    const tiny = encodeDepositForBurnWithHook(depositBurn(BASE_SEPOLIA, WALLET, 1n, null))
    expect(burnRefusal(tiny, { chain: BASE_SEPOLIA, recipient: WALLET, amount: 1n })).toBeNull()
  })

  it('refuses calldata it cannot read back', () => {
    expect(burnRefusal('0x1234', { chain: BASE_SEPOLIA, recipient: WALLET, amount: 2_000_000n })).toBe(
      'Veil could not read back the transfer it built, so nothing was sent.',
    )
  })
})

describe('where a mainnet deposit can be made', () => {
  const nodeEnv = process.env.NODE_ENV
  const inEnv = (name: string | undefined) => void Object.assign(process.env, { NODE_ENV: name })
  afterEach(() => inEnv(nodeEnv))

  // Breaks: a deposit is made from a page whose passkeys belong to another site than the wallet Veil sets up.
  it("is the web wallet's own address, exactly", () => {
    for (const env of ['production', 'development']) {
      inEnv(env)
      expect(bringsToMainnet('https://app.useveilapp.xyz')).toBe(true)
      for (const other of [
        null,
        '',
        'null',
        'http://app.useveilapp.xyz',
        'https://useveilapp.xyz',
        'https://app.useveilapp.xyz/',
        'https://app.useveilapp.xyz:8443',
        'https://app.useveilapp.xyz.elsewhere.example',
        'https://veil.elsewhere.example',
        'http://localhost.elsewhere.example',
      ]) {
        expect([other, bringsToMainnet(other)]).toEqual([other, false])
      }
    }
  })

  it('is a localhost page too, outside production only', () => {
    for (const [env, allowed] of [['development', true], ['production', false]] as const) {
      inEnv(env)
      expect(bringsToMainnet('http://localhost:3000')).toBe(allowed)
      expect(bringsToMainnet('http://localhost')).toBe(allowed)
    }
  })
})

describe('who Veil delivers to on mainnet', () => {
  /** The mainnet factory's wallet wasm, as contracts/deployments.json records it. */
  const V1_ON_RECORD = 'b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5'
  const VEIL_WALLET = StrKey.encodeContract(Buffer.alloc(32, 1))
  const PERSON = Keypair.random().publicKey()

  /** A new passkey: the 65-byte P-256 public key a v1 wallet is made from, as the wallet keeps it (hex, no 0x). */
  const newPasskey = () => bytesToHex(p256.getPublicKey(p256.utils.randomSecretKey(), false)).slice(2)
  /**
   * The address `factory` deploys the wallet of `passkey` at, worked out here
   * from Stellar's rule for contract ids: the salt is the SHA-256 of the key.
   */
  const walletOf = (passkey: string, factory = NETWORKS.mainnet.factoryContractId, passphrase = Networks.PUBLIC) =>
    StrKey.encodeContract(
      hash(
        xdr.HashIdPreimage.envelopeTypeContractId(
          new xdr.HashIdPreimageContractId({
            networkId: hash(Buffer.from(passphrase)),
            contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
              new xdr.ContractIdPreimageFromAddress({
                address: new Address(factory).toScAddress(),
                salt: hash(Buffer.from(passkey.replace(/^0x/, ''), 'hex')),
              }),
            ),
          }),
        ).toXDR(),
      ),
    )

  const instanceKey = (contract: string) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contract).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
      }),
    )
  /** What a v1 wallet keeps, as its contract writes it: a name in a vector, and the value under it. */
  const under = (name: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]), val })
  const text = (value: string) => xdr.ScVal.scvBytes(Buffer.from(value))
  const signersOf = (...passkeys: string[]) =>
    xdr.ScVal.scvMap(
      passkeys.map((passkey, i) => new xdr.ScMapEntry({ key: xdr.ScVal.scvU32(i), val: xdr.ScVal.scvBytes(Buffer.from(passkey, 'hex')) })),
    )
  type Kept = Record<string, xdr.ScVal>
  /** The storage of a wallet Veil's web app made for a passkey of its own. */
  const veilStorage = (...passkeys: string[]): Kept => ({
    Nonce: xdr.ScVal.scvU64(new xdr.Uint64(4n)),
    Origin: text('https://app.useveilapp.xyz'),
    RpId: text('app.useveilapp.xyz'),
    Signers: signersOf(...(passkeys.length > 0 ? passkeys : [newPasskey()])),
  })
  const instance = (contract: string, wasmHex: string, storage: Kept | null = veilStorage()) =>
    xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: new Address(contract).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(wasmHex, 'hex')),
            storage: storage && Object.entries(storage).map(([name, val]) => under(name, val)),
          }),
        ),
      }),
    )
  /** Mainnet with a v1 wallet at VEIL_WALLET that keeps `storage`. */
  const walletWith = (storage: Kept | null) => ledger([instanceKey(VEIL_WALLET), instance(VEIL_WALLET, V1_ON_RECORD, storage)])
  /** Mainnet holding `held`, answering only for the keys asked for, as Stellar RPC does. */
  function ledger(...held: [xdr.LedgerKey, xdr.LedgerEntryData][]) {
    const kept = new Map(held.map(([key, val]): [string, xdr.LedgerEntryData] => [key.toXDR('base64'), val]))
    return {
      getLedgerEntries: jest.fn(async (...keys: xdr.LedgerKey[]) => ({
        latestLedger: 1,
        entries: keys.flatMap((key) => {
          const val = kept.get(key.toXDR('base64'))
          return val ? [{ key, val }] : []
        }),
      })),
    }
  }

  const notAWallet = 'This address is not a Veil wallet, so on mainnet Veil does not deliver to it.'
  const noWalletYet = 'There is no Veil wallet at this address on Stellar mainnet yet.'
  const notItsPasskey = 'This address is not the Veil wallet of the passkey sent with it.'
  const unreadable = "Veil could not read this wallet's passkey, so it cannot tell this is a Veil wallet's address."
  const wrongSettings = 'This wallet has settings Veil cannot sign for, so money sent to it could not be moved.'
  const wrongPasskey = 'This wallet does not answer to the passkey sent with it, so money sent to it could not be moved from here.'
  const toSetUp = { ok: false, reason: 'This wallet is not set up on Stellar mainnet yet.', setup: true }

  it('knows the v1 wallet by the wasm the mainnet factory deploys', () => {
    expect(V1_WALLET_WASM_HASH).toBe(V1_ON_RECORD)
  })

  // Breaks: Veil would accept the passkeys of wallets some other factory makes, and refuse its own.
  it('works out wallet addresses from the mainnet factory lib/network.ts names', () => {
    expect(MAINNET_WALLET_FACTORY).toBe(NETWORKS.mainnet.factoryContractId)
    expect(MAINNET_WALLET_FACTORY).not.toBe(NETWORKS.testnet.factoryContractId)
  })

  // These are what the wallets on mainnet hold: all twenty were read on 22 December 2026.
  const madeInTheApp = 'This wallet was set up by the Veil app on Android, so its USDC is spent from the app, not from this website.'
  // Breaks: the web page sends USDC to a wallet it cannot move it from, or a transfer already on its way is not delivered.
  it.each([
    ['the web wallet', VEIL_WEB_ORIGIN, 'https://app.useveilapp.xyz', { ok: true }, { ok: true }],
    [
      'the Android app',
      VEIL_ANDROID_ORIGIN,
      'android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q',
      { ok: false, reason: madeInTheApp, code: 'android-wallet' },
      { ok: true, android: true },
    ],
  ])('answers for a wallet made in %s, with its passkey, before the burn and after', async (_case, origin, onRecord, before, after) => {
    expect(origin).toBe(onRecord)
    expect(VEIL_RP_ID).toBe('app.useveilapp.xyz')
    const mine = newPasskey()
    const reader = walletWith({ ...veilStorage(newPasskey(), mine), Origin: text(onRecord) })
    for (const sent of [mine, `0x${mine}`, mine.toUpperCase()]) {
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', reader, sent)).resolves.toEqual(before)
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', reader, sent, true)).resolves.toEqual(after)
    }
    expect(reader.getLedgerEntries).toHaveBeenCalledTimes(6)
  })

  // Breaks: a browser that has lost the wallet's passkey could send USDC to a wallet it cannot move it from.
  it('asks for the passkey before the burn, and not once the USDC is on its way', async () => {
    const noPasskey = 'This browser has no passkey for this wallet. Recover the wallet here first, then try again.'
    for (const missing of [undefined, null, '']) {
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', walletWith(veilStorage()), missing)).resolves.toEqual({
        ok: false,
        reason: noPasskey,
        code: 'no-passkey',
      })
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', walletWith(veilStorage()), missing, true)).resolves.toEqual({ ok: true })
      const android = walletWith({ ...veilStorage(), Origin: text(VEIL_ANDROID_ORIGIN) })
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', android, missing)).resolves.toEqual({ ok: false, reason: noPasskey, code: 'no-passkey' })
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', android, missing, true)).resolves.toEqual({ ok: true, android: true })
    }
  })

  // The Android app's origin names the certificate its builds are signed with, which the site vouches for.
  it("knows the Android app by the certificate in the site's asset links", () => {
    const links = JSON.parse(readFileSync(join(__dirname, '../../public/.well-known/assetlinks.json'), 'utf8')) as {
      target: { sha256_cert_fingerprints?: string[] }
    }[]
    const prints = links.flatMap((link) => link.target.sha256_cert_fingerprints ?? [])
    const origins = prints.map((print) => `android:apk-key-hash:${Buffer.from(print.replace(/:/g, ''), 'hex').toString('base64url')}`)
    expect(origins).toContain(VEIL_ANDROID_ORIGIN)
  })

  // Breaks: USDC is sent or delivered to a wallet with settings other than Veil's.
  const without = (name: string): Kept => {
    const kept = veilStorage()
    delete kept[name]
    return kept
  }
  const badSettings: [string, () => Kept | null][] = [
    ["another site's passkeys", () => ({ ...veilStorage(), RpId: text('elsewhere.example') })],
    ['an address where the site should be', () => ({ ...veilStorage(), RpId: text('https://app.useveilapp.xyz') })],
    ['another origin', () => ({ ...veilStorage(), Origin: text('https://elsewhere.example') })],
    ['an origin that only starts as Veil’s does', () => ({ ...veilStorage(), Origin: text('https://app.useveilapp.xyz.elsewhere.example') })],
    ['an origin that ends in a slash', () => ({ ...veilStorage(), Origin: text('https://app.useveilapp.xyz/') })],
    ["another site's passkeys, used in the Android app", () => ({ ...veilStorage(), RpId: text('elsewhere.example'), Origin: text(VEIL_ANDROID_ORIGIN) })],
    ['no site', () => without('RpId')],
    ['no origin', () => without('Origin')],
    ['no signers', () => without('Signers')],
    ['an empty list of signers', () => ({ ...veilStorage(), Signers: signersOf() })],
    ['a site that is not bytes', () => ({ ...veilStorage(), RpId: xdr.ScVal.scvString('app.useveilapp.xyz') })],
    ['signers that are not a map', () => ({ ...veilStorage(), Signers: xdr.ScVal.scvVoid() })],
    ['nothing at all', () => null],
  ]
  it.each(badSettings)('refuses a wallet whose settings name %s', async (_case, storage) => {
    for (const burned of [false, true]) {
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', walletWith(storage()), null, burned)).resolves.toEqual({ ok: false, reason: wrongSettings })
    }
  })

  it('refuses a wallet that does not answer to the passkey sent with it', async () => {
    const reader = walletWith(veilStorage())
    for (const sent of [newPasskey(), 'not a passkey']) {
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', reader, sent)).resolves.toEqual({ ok: false, reason: wrongPasskey })
    }
  })

  // Breaks: the page could ask whether they can open a wallet in the app that is not theirs.
  it('refuses a wallet made in the Android app that does not answer to the passkey sent, without the code that lets it go on', async () => {
    const android = walletWith({ ...veilStorage(), Origin: text(VEIL_ANDROID_ORIGIN) })
    for (const sent of [newPasskey(), 'not a passkey']) {
      await expect(checkRecipient(VEIL_WALLET, 'mainnet', android, sent)).resolves.toEqual({ ok: false, reason: wrongPasskey })
    }
  })

  // Breaks: an answer about another contract is taken for an answer about this one.
  it('fails, rather than answers, when the network answers about something else', async () => {
    const other = StrKey.encodeContract(Buffer.alloc(32, 2))
    const answers = (key: xdr.LedgerKey, val: xdr.LedgerEntryData) => ({ getLedgerEntries: async () => ({ latestLedger: 1, entries: [{ key, val }] }) })
    const wrong = 'The network answered about something other than the wallet asked for.'
    const theirs = instance(other, V1_ON_RECORD)
    await expect(checkRecipient(VEIL_WALLET, 'mainnet', answers(instanceKey(other), theirs))).rejects.toThrow(wrong)
    await expect(checkRecipient(VEIL_WALLET, 'mainnet', answers(instanceKey(VEIL_WALLET), theirs))).rejects.toThrow(wrong)
    const nothing = { getLedgerEntries: async () => ({ latestLedger: 1 }) } as unknown as Parameters<typeof checkRecipient>[2]
    await expect(checkRecipient(VEIL_WALLET, 'mainnet', nothing)).rejects.toThrow()
  })

  // Breaks: Veil's XLM would pay to deliver USDC into any contract at all.
  it('refuses a contract running other code, even with the passkey that makes its address', async () => {
    const passkey = newPasskey()
    const address = walletOf(passkey)
    const other = ledger([instanceKey(address), instance(address, '11'.repeat(32))])
    await expect(checkRecipient(address, 'mainnet', other)).resolves.toEqual({ ok: false, reason: notAWallet })
    await expect(checkRecipient(address, 'mainnet', other, passkey)).resolves.toEqual({ ok: false, reason: notAWallet })
  })

  // Breaks: money goes to an address before Veil knows what will be there.
  it('refuses a wallet that is not there yet, and says it can be set up given the passkey that makes its address', async () => {
    const passkey = newPasskey()
    const reader = ledger()
    for (const sent of [passkey, `0x${passkey}`, passkey.toUpperCase()]) {
      await expect(checkRecipient(walletOf(passkey), 'mainnet', reader, sent)).resolves.toEqual(toSetUp)
      expect(mainnetWalletOf(sent)).toBe(walletOf(passkey))
    }
    expect(reader.getLedgerEntries).toHaveBeenCalledTimes(3)
  })

  // Breaks: Veil would offer to set up a wallet that is not the caller's own.
  it.each([
    ['no passkey', () => undefined, noWalletYet],
    ['an empty passkey', () => '', noWalletYet],
    ["another wallet's passkey", () => newPasskey(), notItsPasskey],
  ])('does not offer to set up an address with nothing there, with %s', async (_case, sent, reason) => {
    const address = walletOf(newPasskey())
    await expect(checkRecipient(address, 'mainnet', ledger(), sent())).resolves.toEqual({ ok: false, reason })
  })

  it("refuses an address a passkey makes on testnet's factory or passphrase, not mainnet's", async () => {
    const passkey = newPasskey()
    const onTestnetFactory = walletOf(passkey, NETWORKS.testnet.factoryContractId)
    const onTestnetPassphrase = walletOf(passkey, NETWORKS.mainnet.factoryContractId, Networks.TESTNET)
    for (const address of [onTestnetFactory, onTestnetPassphrase]) {
      await expect(checkRecipient(address, 'mainnet', ledger(), passkey)).resolves.toEqual({ ok: false, reason: notItsPasskey })
    }
  })

  /** A real passkey with its last bit changed: the same length, but no longer a point on P-256. */
  const offCurve = (passkey: string) => passkey.slice(0, -2) + (parseInt(passkey.slice(-2), 16) ^ 1).toString(16).padStart(2, '0')
  // Breaks: Veil would offer to set up a wallet the factory refuses to make.
  it.each([
    ['is not hex', () => 'zz'.repeat(65)],
    ['is the 33-byte compressed form', () => bytesToHex(p256.getPublicKey(p256.utils.randomSecretKey(), true)).slice(2)],
    ['does not start with 04', () => '05' + newPasskey().slice(2)],
    ['is not a point on P-256', () => offCurve(newPasskey())],
    ['has a byte too many', () => newPasskey() + '00'],
  ])('refuses a passkey that %s', async (_case, passkey) => {
    const sent = passkey()
    // The address those bytes would make, where they are bytes: only the passkey's form is wrong.
    const address = /^[0-9a-f]+$/i.test(sent) ? walletOf(sent) : walletOf(newPasskey())
    await expect(checkRecipient(address, 'mainnet', ledger(), sent)).resolves.toEqual({ ok: false, reason: unreadable })
    expect(mainnetWalletOf(sent)).toBeNull()
    expect(() => walletSetupCall(sent)).toThrow('That is not a passkey.')
  })

  // Breaks: a wallet would be set up with settings other than Veil's.
  it("sets a wallet up through the mainnet factory, with Veil's own site and origin", () => {
    const passkey = newPasskey()
    const call = walletSetupCall(passkey).body().invokeHostFunctionOp().hostFunction().invokeContract()
    expect(Address.fromScAddress(call.contractAddress()).toString()).toBe(NETWORKS.mainnet.factoryContractId)
    expect(call.functionName().toString()).toBe('deploy')
    const [key, ...settings] = call.args().map((arg) => arg.bytes())
    expect(key.toString('hex')).toBe(passkey)
    expect(settings.map((value) => value.toString())).toEqual(['app.useveilapp.xyz', 'https://app.useveilapp.xyz'])
  })

  it('refuses a muxed address, M, without reading, whatever is sent with it', async () => {
    const reader = ledger()
    const muxed = StrKey.encodeMed25519PublicKey(Buffer.alloc(40, 3))
    const reason = 'On mainnet Veil delivers to Veil wallets (C…) and their spending accounts (G…), not to an M… address.'
    await expect(checkRecipient(muxed, 'mainnet', reader)).resolves.toEqual({ ok: false, reason })
    await expect(checkRecipient(muxed, 'mainnet', reader, newPasskey(), true, { wallet: VEIL_WALLET })).resolves.toEqual({ ok: false, reason })
    expect(reader.getLedgerEntries).not.toHaveBeenCalled()
  })

  describe('a spending account', () => {
    const MINE = newPasskey()
    const accountKey = (account: string) =>
      xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(account).xdrAccountId() }))
    const lineKey = (account: string, issuer = USDC_MAINNET_ISSUER) =>
      xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: Keypair.fromPublicKey(account).xdrAccountId(),
          asset: new Asset('USDC', issuer).toTrustLineXDRObject(),
        }),
      )
    const accountEntry = (account: string) =>
      xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId: Keypair.fromPublicKey(account).xdrAccountId(), balance: new xdr.Int64(50_000_000n), seqNum: new xdr.Int64(1),
          numSubEntries: 1, inflationDest: null, flags: 0, homeDomain: '', thresholds: Buffer.from([1, 0, 0, 0]), signers: [],
          ext: new xdr.AccountEntryExt(0),
        }),
      )
    /** Whole USDC, in Stellar's units. */
    const whole = (usdc: number) => BigInt(usdc) * 10_000_000n
    type Line = { balance?: bigint; limit?: bigint; flags?: number; promised?: bigint; issuer?: string }
    const line = (account: string, { balance = 0n, limit = 9223372036854775807n, flags = 1, promised, issuer }: Line = {}) =>
      xdr.LedgerEntryData.trustline(
        new xdr.TrustLineEntry({
          accountId: Keypair.fromPublicKey(account).xdrAccountId(),
          asset: new Asset('USDC', issuer ?? USDC_MAINNET_ISSUER).toTrustLineXDRObject(),
          balance: new xdr.Int64(balance),
          limit: new xdr.Int64(limit),
          flags,
          ext:
            promised === undefined
              ? new xdr.TrustLineEntryExt(0)
              : new xdr.TrustLineEntryExt(
                  1,
                  new xdr.TrustLineEntryV1({
                    liabilities: new xdr.Liabilities({ buying: new xdr.Int64(promised), selling: new xdr.Int64(0) }),
                    ext: new xdr.TrustLineEntryV1Ext(0),
                  }),
                ),
        }),
      )
    type Held = [xdr.LedgerKey, xdr.LedgerEntryData][]
    /** Mainnet with the wallet of MINE, and `account` as `held` has it. */
    const mainnetWith = (held: Held, storage: Kept = veilStorage(MINE)) => ledger([instanceKey(VEIL_WALLET), instance(VEIL_WALLET, V1_ON_RECORD, storage)], ...held)
    const taking = (more?: Line): Held => [[accountKey(PERSON), accountEntry(PERSON)], [lineKey(PERSON, more?.issuer), line(PERSON, more)]]
    const ask = (reader: ReturnType<typeof ledger>, burned = false, units?: bigint) =>
      checkRecipient(PERSON, 'mainnet', reader, MINE, burned, { wallet: VEIL_WALLET, units })

    it("is asked about Circle's own mainnet USDC", () => {
      expect(new Asset('USDC', USDC_MAINNET_ISSUER).contractId(Networks.PUBLIC)).toBe(CCTP_STELLAR_MAINNET.usdc)
    })

    // Breaks: the money waits in the wallet contract, where a wallet the Android app set up cannot use it on this website.
    it("is paid when it takes Circle's USDC and the request names its Veil wallet with the passkey, before the burn and after", async () => {
      await expect(ask(mainnetWith(taking()))).resolves.toEqual({ ok: true })
      await expect(ask(mainnetWith(taking()), true, whole(3))).resolves.toEqual({ ok: true })
      const app = { ...veilStorage(MINE), Origin: text(VEIL_ANDROID_ORIGIN) }
      await expect(ask(mainnetWith(taking(), app))).resolves.toEqual({ ok: true, android: true })
    })

    // Breaks: Circle's forwarder cannot pay an account like this, and the transfer waits undelivered.
    const cannot: [string, Held, string, RegExp][] = [
      ['is not on Stellar, or no longer is', [], 'no-account', /is not on Stellar\. Send it about 2 XLM, then turn USDC on in Assets\./],
      ['has not turned USDC on', [[accountKey(PERSON), accountEntry(PERSON)]], 'usdc-off', /does not take USDC\. Turn USDC on in Assets: 0\.5 XLM is set aside for it\./],
      ["takes another issuer's USDC only", taking({ issuer: Keypair.random().publicKey() }), 'usdc-off', /does not take USDC/],
      ['is not authorised by the issuer', taking({ flags: 0 }), 'usdc-blocked', /may not receive USDC now/],
      ['may only keep what it has', taking({ flags: 2 }), 'usdc-blocked', /may not receive USDC now/],
      ['has a limit under 100 USDC', taking({ limit: whole(100) - 1n }), 'usdc-full', /no room for 100 more USDC/],
      ['is nearly full', taking({ balance: whole(901), limit: whole(1000) }), 'usdc-full', /no room for 100 more USDC/],
      ['has promised its room to offers', taking({ balance: whole(400), limit: whole(1000), promised: whole(501) }), 'usdc-full', /no room for 100 more USDC/],
    ]
    it.each(cannot)('is refused, with a code and what to do, when it %s', async (_case, held, code, words) => {
      const verdict = await ask(mainnetWith(held))
      expect(verdict).toMatchObject({ ok: false, code })
      expect(verdict.ok ? '' : verdict.reason).toMatch(words)
      if (code !== 'usdc-full') await expect(ask(mainnetWith(held), true, whole(3))).resolves.toMatchObject({ ok: false, code })
    })

    it('needs room for 100 USDC before the burn, and for the transfer itself after it', async () => {
      await expect(ask(mainnetWith(taking({ limit: whole(100) })))).resolves.toEqual({ ok: true })
      const nearlyFull = mainnetWith(taking({ balance: whole(95), limit: whole(100) }))
      await expect(ask(nearlyFull)).resolves.toMatchObject({ code: 'usdc-full' })
      await expect(ask(nearlyFull, true, whole(5))).resolves.toEqual({ ok: true })
      await expect(ask(nearlyFull, true, whole(5) + 1n)).resolves.toMatchObject({ code: 'usdc-full', reason: expect.stringContaining('no room for 5.0000001 more USDC') })
    })

    // Breaks: Veil's XLM pays to deliver to any account at all, for anyone.
    it('is refused without a Veil wallet to go with it, before the burn and after', async () => {
      const reason = 'On mainnet Veil delivers to a spending account (G…) only when the Veil wallet it goes with asks for it.'
      for (const burned of [false, true]) {
        const nobody = mainnetWith(taking())
        for (const wallet of [undefined, null, '', PERSON, 'nonsense']) {
          await expect(checkRecipient(PERSON, 'mainnet', nobody, MINE, burned, { wallet })).resolves.toEqual({ ok: false, reason })
        }
        expect(nobody.getLedgerEntries).not.toHaveBeenCalled()
        const answers = async (reader: ReturnType<typeof ledger>, key?: string, wallet = VEIL_WALLET) =>
          checkRecipient(PERSON, 'mainnet', reader, key, burned, { wallet })
        await expect(answers(mainnetWith(taking()), newPasskey())).resolves.toEqual({ ok: false, reason: wrongPasskey })
        await expect(answers(mainnetWith(taking()))).resolves.toMatchObject({ ok: false, code: 'no-passkey' })
        await expect(answers(mainnetWith(taking(), { ...veilStorage(MINE), RpId: text('elsewhere.example') }), MINE)).resolves.toEqual({ ok: false, reason: wrongSettings })
        await expect(answers(ledger([instanceKey(VEIL_WALLET), instance(VEIL_WALLET, '11'.repeat(32))], ...taking()), MINE)).resolves.toEqual({ ok: false, reason: notAWallet })
        await expect(answers(ledger(...taking()), MINE, walletOf(MINE))).resolves.toEqual(toSetUp)
      }
    })

    it('fails, rather than answers, when the network answers about another account, or not at all', async () => {
      const other = Keypair.random().publicKey()
      const reader = {
        getLedgerEntries: async (...keys: xdr.LedgerKey[]) => {
          const [key] = keys
          if (key.switch().name === 'contractData') return { latestLedger: 1, entries: [{ key, val: instance(VEIL_WALLET, V1_ON_RECORD, veilStorage(MINE)) }] }
          return { latestLedger: 1, entries: [{ key: accountKey(other), val: accountEntry(other) }, { key: lineKey(other), val: line(other) }] }
        },
      }
      await expect(checkRecipient(PERSON, 'mainnet', reader, MINE, false, { wallet: VEIL_WALLET })).rejects.toThrow(
        'The network answered about something other than the account asked for.',
      )
      const offline = { getLedgerEntries: async () => { throw new Error('offline') } }
      await expect(checkRecipient(PERSON, 'mainnet', offline, MINE, false, { wallet: VEIL_WALLET })).rejects.toThrow('offline')
    })
  })

  it('delivers anywhere on testnet, without reading the ledger', async () => {
    const reader = ledger()
    await expect(checkRecipient(PERSON, 'testnet', reader)).resolves.toEqual({ ok: true })
    expect(reader.getLedgerEntries).not.toHaveBeenCalled()
  })

  it('fails, rather than answers, when mainnet cannot be read', async () => {
    const reader = {
      getLedgerEntries: jest.fn(async () => {
        throw new Error('offline')
      }),
    }
    await expect(checkRecipient(VEIL_WALLET, 'mainnet', reader)).rejects.toThrow('offline')
  })
})
