// Copied from frontend/wallet/lib/cctp.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { fetch } from './onPhone'
/**
 * USDC from another chain into a Veil wallet, through Circle's CCTP V2, on
 * testnet and mainnet (docs/CCTP_DEPOSIT.md).
 *
 * A deposit is a burn of USDC on the source chain, such as Base Sepolia, aimed
 * at Stellar (CCTP domain 27). Circle attests the burn, and on Stellar the
 * attested message is handed to Circle's CctpForwarder, which mints the USDC
 * and passes it on to the address named in the burn's hook data.
 *
 * Anyone may make that last call, and whoever makes it pays its fee. Veil
 * makes it (app/api/cctp/deliver), so the person sending signs only on the
 * source chain and needs no XLM.
 *
 * Both sides are here: what the browser encodes for the burn, and what the
 * server checks in a message before it delivers it.
 */

import { p256 } from '@noble/curves/nist'
import { Address, Asset, Contract, Keypair, Networks, StrKey, xdr, type rpc } from '@stellar/stellar-sdk'
import { computeWalletAddress } from '@veil/utils'

import { USDC_MAINNET_ISSUER } from './assets'
import { sourceChains, type CctpNetwork, type SourceChain } from './cctpChains'

/** CCTP's number for Stellar, on testnet and mainnet. */
export const STELLAR_DOMAIN = 27

type CctpContracts = {
  readonly forwarder: string
  readonly messageTransmitter: string
  readonly minter: string
  readonly usdc: string
}

/** Circle's CCTP contracts on Stellar testnet. */
export const CCTP_STELLAR_TESTNET = {
  forwarder: 'CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ',
  messageTransmitter: 'CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY',
  minter: 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP',
  /** The classic USDC of GBBD47IF…LFLA5, which CCTP mints on testnet. */
  usdc: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
} as const

/** Circle's CCTP contracts on Stellar mainnet (developers.circle.com/cctp/references/stellar-contracts). */
export const CCTP_STELLAR_MAINNET = {
  forwarder: 'CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T',
  messageTransmitter: 'CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV',
  minter: 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL',
  /** Circle's USDC (GA5ZSEJY…KZVN), which CCTP mints on mainnet. */
  usdc: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
} as const

export const CCTP_STELLAR: Readonly<Record<CctpNetwork, CctpContracts>> = {
  testnet: CCTP_STELLAR_TESTNET,
  mainnet: CCTP_STELLAR_MAINNET,
}

/** Circle's attestation service for testnets. */
export const IRIS_SANDBOX = 'https://iris-api-sandbox.circle.com'
/** And for mainnets. */
export const IRIS_MAINNET = 'https://iris-api.circle.com'

export const IRIS: Readonly<Record<CctpNetwork, string>> = { testnet: IRIS_SANDBOX, mainnet: IRIS_MAINNET }

export {
  BASE_MAINNET,
  BASE_SEPOLIA,
  MAINNET_SOURCE_CHAINS,
  SOURCE_CHAINS,
  sourceChains,
  type CctpNetwork,
  type SourceChain,
} from './cctpChains'

/** Circle attests a Fast transfer within seconds, for a fee; a Standard one after finality, free. */
export const FAST_FINALITY = 1000
export const STANDARD_FINALITY = 2000

/** USDC has 6 decimals in CCTP messages and 7 on Stellar. */
export const STELLAR_UNITS_PER_CCTP_UNIT = 10n

/**
 * Mainnet's launch limits, in CCTP's 6-decimal units. The page burns nothing
 * outside them, and the route delivers nothing below the minimum. Testnet has
 * none.
 */
export const MAINNET_MIN_DEPOSIT = 1_000_000n // 1 USDC
export const MAINNET_MAX_DEPOSIT = 100_000_000n // 100 USDC

/**
 * The room a spending account needs before a burn for it, in Stellar's
 * 7-decimal units: the most one transfer may bring.
 */
export const MOST_ONE_BRINGS = MAINNET_MAX_DEPOSIT * STELLAR_UNITS_PER_CCTP_UNIT

/** CCTP's 6-decimal USDC units as text. */
const usdcText = (units: bigint) => formatStellarUsdc(units * STELLAR_UNITS_PER_CCTP_UNIT)

/** Why `amount` (6-decimal units) may not be sent to `network`, or null when it may. */
export function amountRefusal(amount: bigint, network: CctpNetwork = 'testnet'): string | null {
  if (network !== 'mainnet') return null
  if (amount < MAINNET_MIN_DEPOSIT) return `Send at least ${usdcText(MAINNET_MIN_DEPOSIT)} USDC.`
  if (amount > MAINNET_MAX_DEPOSIT) return `Send at most ${usdcText(MAINNET_MAX_DEPOSIT)} USDC at a time.`
  return null
}

const HEX = /^(0x)?[0-9a-fA-F]*$/

export function hexToBytes(hex: string): Uint8Array {
  if (!HEX.test(hex) || hex.replace(/^0x/, '').length % 2 !== 0) throw new Error('Not hex.')
  const clean = hex.replace(/^0x/, '')
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  return out
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '0x'
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** A Stellar contract's raw 32 bytes: how CCTP names it, without the C prefix. */
export function contractBytes32(contractId: string): string {
  return bytesToHex(StrKey.decodeContract(contractId))
}

/** A G, M or C address: what the forwarder's hook may name. */
export const isStellarAddress = (address: string) =>
  StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address) || StrKey.isValidMed25519PublicKey(address)

/**
 * The forwarder's hook data: 24 zero bytes, a 4-byte version (0), a 4-byte
 * length, then the recipient's address as text (G, M or C).
 */
export function forwarderHookData(recipient: string): Uint8Array {
  if (!isStellarAddress(recipient)) throw new Error('That is not a Stellar address.')
  const text = new TextEncoder().encode(recipient)
  const out = new Uint8Array(32 + text.length)
  const view = new DataView(out.buffer)
  view.setUint32(24, 0)
  view.setUint32(28, text.length)
  out.set(text, 32)
  return out
}

/** The recipient a forwarder hook names, or null if it is not one. */
export function parseForwardRecipient(hook: Uint8Array): string | null {
  if (hook.length < 32 || hook.subarray(0, 24).some((b) => b !== 0)) return null
  const view = new DataView(hook.buffer, hook.byteOffset, hook.byteLength)
  if (view.getUint32(24) !== 0) return null
  const length = view.getUint32(28)
  if (length === 0 || 32 + length > hook.length) return null
  const recipient = new TextDecoder().decode(hook.subarray(32, 32 + length))
  return isStellarAddress(recipient) ? recipient : null
}

export type BurnMessage = {
  version: number
  burnToken: string
  mintRecipient: string
  /** In CCTP's 6-decimal units. */
  amount: bigint
  messageSender: string
  maxFee: bigint
  feeExecuted: bigint
  /** The destination ledger after which the message must be attested again; 0 for none. */
  expirationBlock: bigint
  hookData: Uint8Array
}

export type CctpMessage = {
  version: number
  sourceDomain: number
  destinationDomain: number
  nonce: string
  sender: string
  recipient: string
  destinationCaller: string
  minFinalityThreshold: number
  finalityThresholdExecuted: number
  burn: BurnMessage
}

const HEADER_BYTES = 148
const BURN_BYTES = 228

/** Read a CCTP V2 message carrying a USDC burn. Throws if it is too short to be one. */
export function parseCctpMessage(message: Uint8Array): CctpMessage {
  if (message.length < HEADER_BYTES + BURN_BYTES) throw new Error('This is not a CCTP V2 burn message.')
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength)
  const word = (offset: number) => bytesToHex(message.subarray(offset, offset + 32))
  const uint = (offset: number) => BigInt(word(offset))
  const body = HEADER_BYTES
  return {
    version: view.getUint32(0),
    sourceDomain: view.getUint32(4),
    destinationDomain: view.getUint32(8),
    nonce: word(12),
    sender: word(44),
    recipient: word(76),
    destinationCaller: word(108),
    minFinalityThreshold: view.getUint32(140),
    finalityThresholdExecuted: view.getUint32(144),
    burn: {
      version: view.getUint32(body),
      burnToken: word(body + 4),
      mintRecipient: word(body + 36),
      amount: uint(body + 68),
      messageSender: word(body + 100),
      maxFee: uint(body + 132),
      feeExecuted: uint(body + 164),
      expirationBlock: uint(body + 196),
      hookData: message.slice(body + BURN_BYTES),
    },
  }
}

export type DepositCheck =
  | { ok: true; recipient: string; units: bigint; nonce: string; expirationLedger: number | null }
  | { ok: false; reason: string; code?: 'below-minimum' }

/**
 * Whether this is a deposit Circle's forwarder on `network` delivers to a
 * Stellar address, and how much arrives. Circle's Stellar guide names the
 * forwarder as both the mint recipient and the destination caller; Veil
 * delivers nothing else, and on mainnet nothing below the minimum.
 */
export function checkDeposit(m: CctpMessage, network: CctpNetwork = 'testnet'): DepositCheck {
  const circle = CCTP_STELLAR[network]
  const forwarder = contractBytes32(circle.forwarder)
  if (m.destinationDomain !== STELLAR_DOMAIN) return { ok: false, reason: 'This transfer is not going to Stellar.' }
  if (m.recipient !== contractBytes32(circle.minter)) {
    return { ok: false, reason: 'This message is not a USDC transfer.' }
  }
  if (m.burn.mintRecipient !== forwarder || m.destinationCaller !== forwarder) {
    return { ok: false, reason: "This transfer does not go through Circle's forwarder, so Veil cannot deliver it." }
  }
  const recipient = parseForwardRecipient(m.burn.hookData)
  if (!recipient) return { ok: false, reason: 'This transfer does not name a Stellar address to deliver to.' }
  if (network === 'mainnet' && m.burn.amount < MAINNET_MIN_DEPOSIT) {
    return {
      ok: false,
      reason: `On mainnet Veil delivers transfers of ${usdcText(MAINNET_MIN_DEPOSIT)} USDC or more.`,
      code: 'below-minimum',
    }
  }
  const units = (m.burn.amount - m.burn.feeExecuted) * STELLAR_UNITS_PER_CCTP_UNIT
  const expirationLedger = m.burn.expirationBlock > 0n ? Number(m.burn.expirationBlock) : null
  return { ok: true, recipient, units, nonce: m.nonce, expirationLedger }
}

// ---- Who Veil delivers to ----

/** The v1 Veil wallet's wasm, which the mainnet factory deploys (lib/network.ts, contracts/deployments.json). */
export const V1_WALLET_WASM_HASH = 'b485f817469402ba4ccc24ea30077308f69589cbe0897db49087b15f58659ea5'

/**
 * The factory that makes v1 Veil wallets on mainnet, read as lib/network.ts
 * reads it. Not imported from there: lib/network.ts loads a React hook, which
 * a route may not import (lib/federationServer.ts).
 */
export const MAINNET_WALLET_FACTORY =
  process.env.NEXT_PUBLIC_FACTORY_CONTRACT_ID_MAINNET?.trim() || 'CCZ3JLRESNLDADGXWNEH4YQ4NXUUAHRJNCWZHYG6QB4KTDYHOH6OQ7BK'

/**
 * The settings a Veil wallet keeps for its passkey, and signs with: the site
 * the passkey belongs to, and where it is used, the web wallet or the Android
 * app (frontend/mobile/lib/relyingParty.ts).
 */
export const VEIL_RP_ID = 'app.useveilapp.xyz'
export const VEIL_WEB_ORIGIN = 'https://app.useveilapp.xyz'
export const VEIL_ANDROID_ORIGIN = 'android:apk-key-hash:D9qli1VVzfL7b5X0pddQcUG1tB6298g7VBbxvJkJV0Q'

/**
 * Whether the page at `origin` may bring USDC into a mainnet wallet: only the
 * web wallet's own address, which is what a wallet set up from the web signs
 * for. Outside production a localhost page may too, to look at it.
 */
export function bringsToMainnet(origin: string | null): boolean {
  if (origin === VEIL_WEB_ORIGIN) return true
  return process.env.NODE_ENV !== 'production' && /^https?:\/\/localhost(:\d+)?$/.test(origin ?? '')
}

/** Reads the ledger of the network asked about: an rpc.Server will do. */
export type LedgerReader = Pick<rpc.Server, 'getLedgerEntries'>

/**
 * Why Circle's USDC cannot be paid to an account on mainnet now, each of which
 * can change.
 *   `no-account`    it is not on Stellar: never funded, or merged into another
 *   `usdc-off`      it has no trustline for Circle's USDC, whoever else's it takes
 *   `usdc-blocked`  its trustline is not fully authorised
 *   `usdc-full`     its limit leaves too little room, counting what is promised to it
 */
export const ACCOUNT_NEEDS = ['no-account', 'usdc-off', 'usdc-blocked', 'usdc-full'] as const
export type AccountNeed = (typeof ACCOUNT_NEEDS)[number]
export const isAccountNeed = (code?: string): code is AccountNeed => ACCOUNT_NEEDS.some((need) => need === code)

/**
 * Whether Veil delivers to an address.
 *   `android`  it does, and the wallet was made in the Android app: money in the
 *              wallet itself is moved from there, and money in its spending
 *              account by whoever has that account's key
 *   `setup`    nothing is there yet, and the passkey sent makes this address, so
 *              Veil can set the wallet up
 *   `code`     a refusal that says nothing against the address: the wallet was
 *              made in the Android app and answers to the passkey sent, this
 *              browser sent no passkey, the chain is not open now, or the
 *              spending account cannot take USDC as it is (AccountNeed)
 */
export type RecipientCheck =
  | { ok: true; android?: true }
  | { ok: false; reason: string; setup?: true; code?: 'android-wallet' | 'no-passkey' | 'chain-closed' | AccountNeed }

/** Said of a wallet made in the Android app, wherever this website will not go on with it. */
export const MADE_IN_ANDROID_APP =
  'This wallet was set up by the Veil app on Android, so its USDC is spent from the app, not from this website.'

const refused = (reason: string): RecipientCheck => ({ ok: false, reason })

/** The wasm a contract runs, or null when it runs none or cannot be read. */
function wasmHashOf(instance: xdr.ScContractInstance): string | null {
  try {
    const executable = instance.executable()
    if (executable.switch().value !== xdr.ContractExecutableType.contractExecutableWasm().value) return null
    return executable.wasmHash().toString('hex')
  } catch {
    return null
  }
}

/**
 * What a v1 wallet keeps in its instance (contracts/invisible_wallet/src/storage.rs):
 * the site and origin it signs for, and its passkeys as hex. Null when any of
 * it is missing or is not what a wallet keeps.
 */
function walletSettings(instance: xdr.ScContractInstance): { rpId: string; origin: string; signers: string[] } | null {
  try {
    const kept = new Map<string, xdr.ScVal>()
    for (const entry of instance.storage() ?? []) {
      const name = entry.key().switch().name === 'scvVec' ? entry.key().vec() : null
      if (name?.length === 1) kept.set(name[0].sym().toString(), entry.val())
    }
    const text = (name: string) => Buffer.from(kept.get(name)!.bytes()).toString('utf8')
    const signers = (kept.get('Signers')!.map() ?? []).map((signer) => Buffer.from(signer.val().bytes()).toString('hex'))
    return signers.length > 0 ? { rpId: text('RpId'), origin: text('Origin'), signers } : null
  } catch {
    return null
  }
}

/**
 * A wallet's passkey from hex: 65 bytes, 0x04 then x then y, a point on
 * P-256, as the factory requires. Null when it is not one.
 */
function walletPasskey(hex: string): Uint8Array | null {
  if (!/^(0x)?[0-9a-fA-F]{130}$/.test(hex)) return null
  const bytes = hexToBytes(hex)
  return p256.utils.isValidPublicKey(bytes, false) ? bytes : null
}

/** The address the mainnet factory gives the wallet of the passkey `walletKey` (hex), or null when it is not a passkey. */
export function mainnetWalletOf(walletKey: string): string | null {
  const passkey = walletPasskey(walletKey)
  return passkey ? computeWalletAddress(MAINNET_WALLET_FACTORY, passkey, Networks.PUBLIC) : null
}

/**
 * The call that sets up the wallet of `walletKey` on mainnet, always with
 * Veil's own settings for the web wallet. Throws when it is not a passkey.
 */
export function walletSetupCall(walletKey: string): xdr.Operation {
  const passkey = walletPasskey(walletKey)
  if (!passkey) throw new Error('That is not a passkey.')
  const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(value))
  const text = (value: string) => bytes(new TextEncoder().encode(value))
  return new Contract(MAINNET_WALLET_FACTORY).call('deploy', bytes(passkey), text(VEIL_RP_ID), text(VEIL_WEB_ORIGIN))
}

/** The entry of `entries` under `key`, or undefined when it is not there. */
const entryAt = (entries: rpc.Api.LedgerEntryResult[], key: xdr.LedgerKey) =>
  entries.find((entry) => entry.key.toXDR('base64') === key.toXDR('base64'))?.val

/**
 * Whether the mainnet account `account` (G…) can be paid `units` of Circle's
 * USDC now: it is there, with a trustline for that USDC that is fully
 * authorised, and room for them under its limit after what is already promised
 * to it. Throws when the ledger cannot be read, or answers about another account.
 */
async function checkAccount(account: string, units: bigint, ledger: LedgerReader): Promise<RecipientCheck> {
  const accountId = Keypair.fromPublicKey(account).xdrAccountId()
  const itself = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }))
  const usdc = xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({ accountId, asset: new Asset('USDC', USDC_MAINNET_ISSUER).toTrustLineXDRObject() }),
  )
  const { entries } = await ledger.getLedgerEntries(itself, usdc)
  const there = entryAt(entries, itself)?.account()
  const line = entryAt(entries, usdc)?.trustLine()
  const found = [there, line].filter((entry) => entry !== undefined)
  if (found.length !== entries.length || found.some((entry) => StrKey.encodeEd25519PublicKey(entry.accountId().ed25519()) !== account)) {
    throw new Error('The network answered about something other than the account asked for.')
  }
  const no = (code: AccountNeed, reason: string): RecipientCheck => ({ ok: false, reason, code })
  if (!there) return no('no-account', 'This spending account is not on Stellar. Send it about 2 XLM, then turn USDC on in Assets.')
  if (!line) return no('usdc-off', 'This spending account does not take USDC. Turn USDC on in Assets: 0.5 XLM is set aside for it.')
  if ((line.flags() & xdr.TrustLineFlags.authorizedFlag().value) === 0) {
    return no('usdc-blocked', 'This spending account may not receive USDC now: Circle, which issues it, has not authorised it.')
  }
  const promised = line.ext().switch() === 1 ? line.ext().v1().liabilities().buying().toBigInt() : 0n
  if (line.limit().toBigInt() - line.balance().toBigInt() - promised < units) {
    return no(
      'usdc-full',
      `This spending account has no room for ${formatStellarUsdc(units)} more USDC under the limit set on it. Move some out, or raise the limit.`,
    )
  }
  return { ok: true }
}

/**
 * Whether Veil will deliver a deposit to `recipient` on `network`. On testnet
 * to any address. On mainnet to two kinds of address, and never to a muxed one
 * (M…).
 *
 * A Veil wallet (C…) that is there and that Veil can sign for: a contract
 * running the v1 wallet's wasm, with Veil's own site and origin in its settings
 * and, when `walletKey` (hex) is sent, that passkey among its signers. An
 * address with no wallet yet is refused; when `walletKey` makes it, `setup`
 * says Veil can set the wallet up.
 *
 * A spending account (G…), when `goesWith.wallet` names a wallet as above and
 * `walletKey` is a passkey it answers to, before the burn and after, and Circle's
 * USDC can be paid to the account now (checkAccount): before the burn the most
 * one transfer may bring, and after it `goesWith.units`. The wallet may be one
 * made in the Android app, and `android` says so. The ledger does not record
 * which account goes with which wallet: that the account is this wallet's own is
 * for the page to know (keepableSpendingAccount in lib/feePayer.ts).
 *
 * The page asks this, through the route, before it burns. It is the web wallet,
 * so of the wallets themselves only one made for the web origin passes then, and only when
 * this browser's passkey for it is sent along. One made in the Android app is
 * refused with a code of its own, and only once that passkey is found among its
 * signers: the page may go on with that one when the person says they can open
 * it in the app (sendDeposit in lib/cctpDeposit.ts). The route asks it again
 * before it delivers, with `burned`: the USDC is on its way already, so a
 * wallet made in the Android app is paid too.
 *
 * Throws when the ledger cannot be read, or answers about something else.
 */
export async function checkRecipient(
  recipient: string,
  network: CctpNetwork,
  ledger: LedgerReader,
  walletKey?: string | null,
  burned = false,
  goesWith: { wallet?: string | null; units?: bigint } = {},
): Promise<RecipientCheck> {
  if (network !== 'mainnet') return { ok: true }
  if (StrKey.isValidEd25519PublicKey(recipient)) {
    const { wallet, units } = goesWith
    if (!wallet || !StrKey.isValidContract(wallet)) {
      return refused('On mainnet Veil delivers to a spending account (G…) only when the Veil wallet it goes with asks for it.')
    }
    const [account, owner] = await Promise.all([
      checkAccount(recipient, (burned && units) || MOST_ONE_BRINGS, ledger),
      // As before a burn, so that the passkey has to be sent and be one of its signers.
      checkRecipient(wallet, network, ledger, walletKey),
    ])
    const android = !owner.ok && owner.code === 'android-wallet'
    if (!owner.ok && !android && !owner.setup) return owner
    if (!account.ok) return account
    return android ? { ok: true, android } : owner
  }
  if (!StrKey.isValidContract(recipient)) {
    return refused('On mainnet Veil delivers to Veil wallets (C…) and their spending accounts (G…), not to an M… address.')
  }

  const key = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(recipient).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  )
  const { entries } = await ledger.getLedgerEntries(key)
  const passkey = walletKey ? walletPasskey(walletKey) : null
  if (entries.length > 0) {
    const data = entryAt(entries, key)?.contractData()
    if (!data || Address.fromScAddress(data.contract()).toString() !== recipient) {
      throw new Error('The network answered about something other than the wallet asked for.')
    }
    const instance = data.val().instance()
    if (wasmHashOf(instance) !== V1_WALLET_WASM_HASH) {
      return refused('This address is not a Veil wallet, so on mainnet Veil does not deliver to it.')
    }
    const settings = walletSettings(instance)
    const android = settings?.origin === VEIL_ANDROID_ORIGIN
    if (!settings || settings.rpId !== VEIL_RP_ID || !(android || settings.origin === VEIL_WEB_ORIGIN)) {
      return refused('This wallet has settings Veil cannot sign for, so money sent to it could not be moved.')
    }
    if (walletKey && !(passkey && settings.signers.includes(Buffer.from(passkey).toString('hex')))) {
      return refused('This wallet does not answer to the passkey sent with it, so money sent to it could not be moved from here.')
    }
    if (burned) return android ? { ok: true, android } : { ok: true }
    if (!walletKey) return { ok: false, reason: 'This browser has no passkey for this wallet. Recover the wallet here first, then try again.', code: 'no-passkey' }
    if (android) return { ok: false, reason: MADE_IN_ANDROID_APP, code: 'android-wallet' }
    return { ok: true }
  }

  // Nothing there yet.
  if (!walletKey) return refused('There is no Veil wallet at this address on Stellar mainnet yet.')
  if (!passkey) return refused("Veil could not read this wallet's passkey, so it cannot tell this is a Veil wallet's address.")
  return mainnetWalletOf(walletKey) === recipient
    ? { ok: false, reason: 'This wallet is not set up on Stellar mainnet yet.', setup: true }
    : refused('This address is not the Veil wallet of the passkey sent with it.')
}

// ---- The burn, on the source chain ----

const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')
const uintWord = (value: bigint | number) => {
  const n = BigInt(value)
  if (n < 0n || n >= 1n << 256n) throw new Error('Out of range.')
  return n.toString(16).padStart(64, '0')
}
const addressWord = (address: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('Not an EVM address.')
  return word(address)
}

export const SELECTORS = {
  approve: '0x095ea7b3',
  balanceOf: '0x70a08231',
  allowance: '0xdd62ed3e',
  depositForBurnWithHook: '0x779b432d',
} as const

export const encodeBalanceOf = (owner: string) => SELECTORS.balanceOf + addressWord(owner)
export const encodeAllowance = (owner: string, spender: string) =>
  SELECTORS.allowance + addressWord(owner) + addressWord(spender)
export const encodeApprove = (spender: string, amount: bigint) => SELECTORS.approve + addressWord(spender) + uintWord(amount)

export type BurnParams = {
  amount: bigint
  destinationDomain: number
  mintRecipient: string
  burnToken: string
  destinationCaller: string
  maxFee: bigint
  minFinalityThreshold: number
  hookData: Uint8Array
}

/** TokenMessengerV2.depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes). */
export function encodeDepositForBurnWithHook(p: BurnParams): string {
  const hook = bytesToHex(p.hookData).slice(2)
  const padded = hook.padEnd(Math.ceil(hook.length / 64) * 64, '0')
  return (
    SELECTORS.depositForBurnWithHook +
    uintWord(p.amount) +
    uintWord(p.destinationDomain) +
    word(p.mintRecipient) +
    addressWord(p.burnToken) +
    word(p.destinationCaller) +
    uintWord(p.maxFee) +
    uintWord(p.minFinalityThreshold) +
    uintWord(8 * 32) + // where the bytes start: after the eight head words
    uintWord(p.hookData.length) +
    padded
  )
}

/**
 * Read back calldata as encodeDepositForBurnWithHook lays it out, hex in
 * lower case. Throws if it is not exactly that.
 */
export function decodeDepositForBurnWithHook(data: string): BurnParams {
  const notOne = () => new Error('This is not a depositForBurnWithHook call.')
  const hex = data.toLowerCase()
  if (!hex.startsWith(SELECTORS.depositForBurnWithHook)) throw notOne()
  const body = hex.slice(SELECTORS.depositForBurnWithHook.length)
  if (!/^[0-9a-f]*$/.test(body) || body.length % 64 !== 0 || body.length < 9 * 64) throw notOne()
  const words = body.match(/.{64}/g) ?? []
  const uint = (i: number) => BigInt('0x' + words[i])
  const uint32 = (i: number) => {
    const n = uint(i)
    if (n > 0xffffffffn) throw notOne()
    return Number(n)
  }
  const tail = words.slice(9).join('')
  const length = uint(8)
  // The bytes start after the eight head words and fill whole words, padded with zeros.
  if (uint(7) !== 256n || length * 2n > BigInt(tail.length) || BigInt(tail.length) - length * 2n >= 64n) throw notOne()
  const used = Number(length) * 2
  if (/[^0]/.test(tail.slice(used)) || !words[3].startsWith('0'.repeat(24))) throw notOne()
  return {
    amount: uint(0),
    destinationDomain: uint32(1),
    mintRecipient: '0x' + words[2],
    burnToken: '0x' + words[3].slice(24),
    destinationCaller: '0x' + words[4],
    maxFee: uint(5),
    minFinalityThreshold: uint32(6),
    hookData: hexToBytes(tail.slice(0, used)),
  }
}

/** The burn that sends `amount` (6-decimal units) from `chain` to `recipient` on Stellar `network`. */
export function depositBurn(
  chain: SourceChain,
  recipient: string,
  amount: bigint,
  fast: { maxFee: bigint } | null,
  network: CctpNetwork = 'testnet',
): BurnParams {
  const forwarder = contractBytes32(CCTP_STELLAR[network].forwarder)
  return {
    amount,
    destinationDomain: STELLAR_DOMAIN,
    mintRecipient: forwarder,
    burnToken: chain.usdc,
    destinationCaller: forwarder,
    maxFee: fast ? fast.maxFee : 0n,
    minFinalityThreshold: fast ? FAST_FINALITY : STANDARD_FINALITY,
    hookData: forwarderHookData(recipient),
  }
}

const sameEvmAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Why the burn calldata `data` must not be sent, or null when it may. It is
 * read back from the bytes and compared with this network's own contracts and
 * source chains, never with ones the caller passes in: a burn has to name the
 * forwarder of the network it is for.
 */
export function burnRefusal(
  data: string,
  intended: { chain: SourceChain; recipient: string; amount: bigint; network?: CctpNetwork },
): string | null {
  const { chain, recipient, amount, network = 'testnet' } = intended
  const known = sourceChains(network).find((c) => c.domain === chain.domain)
  if (
    !known ||
    known.chainId !== chain.chainId ||
    !sameEvmAddress(known.usdc, chain.usdc) ||
    !sameEvmAddress(known.tokenMessenger, chain.tokenMessenger)
  ) {
    return `Veil does not take deposits to Stellar ${network} from ${chain.name}, so nothing was sent.`
  }
  let burn: BurnParams
  try {
    burn = decodeDepositForBurnWithHook(data)
  } catch {
    return 'Veil could not read back the transfer it built, so nothing was sent.'
  }
  const forwarder = contractBytes32(CCTP_STELLAR[network].forwarder)
  if (burn.destinationDomain !== STELLAR_DOMAIN) return 'This transfer is not going to Stellar, so nothing was sent.'
  if (burn.mintRecipient !== forwarder || burn.destinationCaller !== forwarder) {
    return `This transfer does not go through Circle's forwarder on Stellar ${network}, so nothing was sent.`
  }
  if (!sameEvmAddress(burn.burnToken, known.usdc)) return `This transfer is not of USDC on ${known.name}, so nothing was sent.`
  if (parseForwardRecipient(burn.hookData) !== recipient) {
    return 'This transfer does not name the Stellar address it is for, so nothing was sent.'
  }
  if (burn.amount !== amount) return 'This transfer is not for the amount chosen, so nothing was sent.'
  return amountRefusal(burn.amount, network)
}

/**
 * The most to allow Circle to take for a Fast transfer: its quoted fee in
 * basis points (it can be fractional, such as 1.3), rounded up, plus a unit.
 */
export function fastMaxFee(amount: bigint, feeBps: number): bigint {
  if (!(feeBps >= 0)) throw new Error('A fee cannot be negative.')
  const hundredthsOfBps = BigInt(Math.ceil(feeBps * 100))
  return (amount * hundredthsOfBps + 999_999n) / 1_000_000n + 1n
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/**
 * Circle's fee for a Fast transfer from `domain` to Stellar `network`, in
 * basis points, or null if it did not say. Asked by the server: the wallet's
 * pages may only reach a fixed list of hosts, and Circle's is not one of them.
 */
export async function fastFeeBps(domain: number, network: CctpNetwork = 'testnet', fetchImpl: Fetch = fetch): Promise<number | null> {
  try {
    const res = await fetchImpl(`${IRIS[network]}/v2/burn/USDC/fees/${domain}/${STELLAR_DOMAIN}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const rows = (await res.json()) as { finalityThreshold?: number; minimumFee?: number }[]
    const fast = Array.isArray(rows) ? rows.find((row) => row.finalityThreshold === FAST_FINALITY) : undefined
    return typeof fast?.minimumFee === 'number' && fast.minimumFee >= 0 ? fast.minimumFee : null
  } catch {
    return null
  }
}

/** USDC as 6-decimal units, from text such as "2.5". Null if it is not an amount. */
export function parseUsdc(text: string): bigint | null {
  const match = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim())
  if (!match) return null
  const units = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
  return units > 0n ? units : null
}

/** Stellar USDC units (7 decimals) as text. */
export function formatStellarUsdc(units: bigint): string {
  const whole = units / 10_000_000n
  const fraction = (units % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}
