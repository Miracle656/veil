// Copied from frontend/wallet/lib/evmWallets.ts by scripts/copy-shared.mjs. Change it there, then run the script.
import { window } from './onPhone'
/**
 * The EVM wallets in this browser, such as MetaMask: finding them, asking them
 * things, and saying what they answered.
 *
 * A wallet answers in one of two ways. What needs the person (connecting,
 * changing chain, sending) waits for as long as they take, so `askPerson` says
 * when it is waiting and can be stopped. What needs nobody (the chain, a
 * balance, a receipt) is given a time limit by `readEvm`.
 *
 * `window.ethereum` is whichever extension got there last, which need not be
 * the one the person is looking at. So each wallet is asked to say who it is
 * (EIP-6963), and `window.ethereum` is used only when none does.
 */

type Listener = (value: never) => void

/** The EIP-1193 provider an EVM wallet injects. */
export type Eip1193 = {
  request(args: { method: string; params?: unknown }): Promise<unknown>
  on?(event: string, listener: Listener): unknown
  removeListener?(event: string, listener: Listener): unknown
}

export type EvmWallet = {
  /** Null for `window.ethereum`, which does not say who it is. */
  name: string | null
  /** The wallet's own picture, as a data URI. It is shown only in an <img>, where nothing in it can run. */
  icon: string | null
  /** The wallet's own name for itself, the same on every visit, such as io.metamask. */
  rdns: string | null
  provider: Eip1193
}

const isProvider = (value: unknown): value is Eip1193 => typeof (value as Eip1193 | null)?.request === 'function'

/** `window.ethereum`, when no wallet says who it is. */
function injected(): EvmWallet[] {
  const provider = (window as unknown as { ethereum?: unknown }).ethereum
  return isProvider(provider) ? [{ name: null, icon: null, rdns: null, provider }] : []
}

/** What a wallet announced, or null when it is not a wallet Veil can use. Its words are the extension's own: kept short, and never trusted. */
function announced(detail: unknown): EvmWallet | null {
  const { info, provider } = (detail ?? {}) as { info?: Record<string, unknown>; provider?: unknown }
  if (!isProvider(provider) || typeof info?.uuid !== 'string') return null
  const text = (value: unknown) => (typeof value === 'string' && value.replace(/\s+/g, ' ').trim()) || null
  const icon = text(info.icon)
  return {
    name: text(info.name)?.slice(0, 32) ?? null,
    icon: icon?.startsWith('data:image/') ? icon : null,
    rdns: text(info.rdns),
    provider,
  }
}

/**
 * Ask every EVM wallet in this browser to say who it is, and tell `onChange`
 * now, and again whenever another one does. An empty list means none was
 * found. Returns how to stop listening.
 */
export function watchEvmWallets(onChange: (wallets: EvmWallet[]) => void): () => void {
  const found = new Map<Eip1193, EvmWallet>()
  let asking = true
  const report = () => onChange(found.size > 0 ? [...found.values()] : injected())
  const heard = (event: Event) => {
    const said = announced((event as CustomEvent).detail)
    // Asked again, a wallet says the same again. Told apart by what is asked, not by
    // the id it gives: another extension can give the same one, and the person has to see both.
    if (!said || found.has(said.provider)) return
    found.set(said.provider, said)
    if (!asking) report()
  }
  window.addEventListener('eip6963:announceProvider', heard)
  window.dispatchEvent(new Event('eip6963:requestProvider'))
  asking = false
  report()
  return () => window.removeEventListener('eip6963:announceProvider', heard)
}

/** Hear when the wallet changes account (null when Veil may see none) or chain. Returns how to stop listening. */
export function watchEvm(
  provider: Eip1193,
  { onAccount, onChain }: { onAccount: (account: string | null) => void; onChain: () => void },
): () => void {
  const accounts = (now: string[]) => onAccount(now?.[0] ?? null)
  provider.on?.('accountsChanged', accounts)
  provider.on?.('chainChanged', onChain)
  return () => {
    provider.removeListener?.('accountsChanged', accounts)
    provider.removeListener?.('chainChanged', onChain)
  }
}

/** Something only the person can answer, in their wallet. `what` finishes "Open MetaMask and …". */
export type Ask = { kind: 'connect' | 'switch' | 'approve' | 'send'; what: string }

/** How a page follows what the person is being asked, and stops waiting for it. */
export type Attention = {
  signal?: AbortSignal
  /** The question the wallet is waiting on, and null once it is answered or no longer waited for. */
  onAsk?: (ask: Ask | null) => void
}

/** The page stopped waiting. `ask` is what the wallet may still be asking, and `answer` its answer to come, or null when it is asking nothing. */
export class Stopped extends Error {
  constructor(
    readonly ask: Ask | null,
    readonly answer: Promise<unknown> | null = null,
  ) {
    super('Stopped.')
  }
}

/**
 * What was left in a wallet, and is not answered there yet. It is kept here,
 * not on the page, so that it outlives it: the person can go to another screen
 * or through the lock, come back, and still be told. It goes with the tab.
 */
export type Left = { wallet: EvmWallet; ask: Ask }
const left = new Set<Left>()
const watching = new Set<() => void>()

/** What a wallet still has, or null. Nothing else may be asked for until it is answered. */
export const leftInWallet = (): Left | null => [...left][0] ?? null

/** Hear when something left is held, answered, or heard of again. Returns how to stop listening. */
export function watchLeft(onChange: () => void): () => void {
  watching.add(onChange)
  return () => void watching.delete(onChange)
}
export const tellLeft = () => watching.forEach((onChange) => onChange())

/**
 * Hold what `wallet` was still asking when the page stopped waiting, until that
 * very question is answered. A connection is not held: it moves nothing, and
 * can be asked for again.
 */
export function holdLeft(wallet: EvmWallet, { ask, answer }: Stopped): void {
  if (!ask || !answer || ask.kind === 'connect') return
  const held = { wallet, ask }
  const answered = () => {
    left.delete(held)
    tellLeft()
  }
  left.add(held)
  tellLeft()
  answer.then(answered, answered)
}

/** The wallet refused, with its code (EIP-1193, EIP-1474), when it was asked `ask`. */
export class EvmRefused extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    readonly ask: Ask,
  ) {
    super(message)
  }
}

/** The wallet did not answer something that needs nobody. */
export class EvmSilent extends Error {
  constructor() {
    super('Your EVM wallet did not answer in time.')
  }
}

/**
 * Ask something only the person can answer. It is asked once, and never again.
 * Stopping does not take the question back, as no wallet offers that: the
 * answer still to come goes to `onLeft`, and nowhere else.
 */
export function askPerson(
  provider: Eip1193,
  ask: Ask,
  request: { method: string; params?: unknown },
  { signal, onAsk }: Attention = {},
  onLeft?: (answer: Promise<unknown>) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Stopped(null))
    onAsk?.(ask)
    const answer = (async () => provider.request(request))()
    let waiting = true
    /** Whether this is the first ending. */
    const ends = () => {
      if (!waiting) return false
      waiting = false
      signal?.removeEventListener('abort', stop)
      onAsk?.(null)
      return true
    }
    const stop = () => {
      if (!ends()) return
      reject(new Stopped(ask, answer))
      onLeft?.(answer)
    }
    signal?.addEventListener('abort', stop)
    answer.then(
      (value) => {
        if (ends()) resolve(value)
      },
      (error: unknown) => {
        if (!ends()) return
        const { code, message } = (error ?? {}) as { code?: number; message?: string }
        reject(new EvmRefused(message ?? '', code, ask))
      },
    )
  })
}

/** How long a wallet has to answer what needs nobody. */
export const READ_MS = 12_000

/** Ask something that needs nobody. Throws EvmSilent when there is no answer in time. */
export function readEvm(provider: Eip1193, method: string, params?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new EvmSilent()), READ_MS)
    ;(async () => provider.request({ method, params }))()
      .then(resolve, reject)
      .finally(() => clearTimeout(timer))
  })
}

/** A wallet by its name, or by what it is, inside a sentence. */
export const evmName = (name?: string | null) => name ?? 'your EVM wallet'
/** The same, starting one. */
const evmNameFirst = (name?: string | null) => name ?? 'Your EVM wallet'

/** What the person has to do while their wallet waits for them. */
export const askWords = ({ kind, what }: Ask, name?: string | null) =>
  `Open ${evmName(name)} and ${what}. ${
    kind === 'connect' ? 'Unlock it first if it is locked. ' : ''
  }If you see nothing, click its icon in your browser's toolbar.`

/** The same when something was waiting there already. It may be a transfer from before, so that is not asked for twice. */
const alreadyWaiting = (ask: Ask, name?: string | null) =>
  ask.kind === 'approve' || ask.kind === 'send'
    ? `${askWords({ ...ask, what: 'answer what is there' }, name)} If it is a transfer and you confirm it, do not send it again here.`
    : `${askWords(ask, name)} Then try again here.`

/** A plain message for what went wrong with an EVM wallet, called `name` if it has said its name. */
export function evmErrorMessage(error: unknown, name?: string | null): string {
  const first = evmNameFirst(name)
  if (error instanceof EvmSilent) return `${first} did not answer in time. Open it to check it is working, then try again.`
  const { code, message } = (error ?? {}) as { code?: number; message?: string }
  if (error instanceof EvmRefused) {
    if (code === -32002) return `${first} is already waiting for you. ${alreadyWaiting(error.ask, name)}`
    // Most wallets, MetaMask too, answer a closed window as a refusal. Some say which it was.
    if ((code === 4001 || code === undefined) && /\bclosed?\b/i.test(message ?? '')) return `The window of ${evmName(name)} was closed before you answered. Try again when you are ready.`
    if (code === 4001) return `You refused it in ${evmName(name)}, or closed its window. Try again when you are ready.`
    if (code === 4100) return `${first} is locked, or no longer connected to Veil. Open it, unlock it and try again.`
  }
  return message || `${first} refused.`
}
