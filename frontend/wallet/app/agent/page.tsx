'use client'

import { PageHeader } from '@/components/ui/primitives'
import { useState, useEffect, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Asset, Keypair, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk'
import { signMessage } from '@veil/sdk'
// The purpose-bound bytes, straight from the source of truth (auth.ts's
// agentLogin.ts) — not the full agent-core barrel, which would pull the whole
// agent into this client bundle.
import { agentLoginMessage } from '@veil/agent-login'
import { parseInvestIntent } from '../earn/prefill'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { agentChatBody } from '@/lib/agentChatBody'
import { screenButton, type ScreenButton } from '@/lib/assistantScreens'
import { getNetwork } from '@/lib/network'
import { requirePasskey } from '@/lib/passkeyAuth'
import { isPasskeyCancellation } from '@/lib/passkeyOutcome'
import { buildSignAuthEntry } from '@/lib/passkeySigner'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import {
  proposalRefusal,
  reviewProposedTransaction,
  shortenAddress,
  type ProposalReview,
} from '@veil/agent-review'
import type { CancelTopupIntent, RecurringTopupIntent } from '@veil/agent-recurring'

const network = getNetwork()

interface Message {
  role: 'user' | 'agent'
  content: string
  pendingTxXdr?: string
  /** The agent's own description of the transaction — a claim, not evidence. */
  pendingTxSummary?: string
  /** What the transaction actually does, decoded here. Null when it would not decode. */
  review?: ProposalReview | null
  /** A swap the agent handed to the Swap screen, which quotes and confirms it. */
  swapIntent?: { from: string; to: string; amount?: string }
  investIntent?: { code?: string; asset?: string; issuer: string; amount?: string; quoteCurrency?: string }
  /** A wallet screen the assistant pointed to. The route is this app's own, looked up by id. */
  screen?: ScreenButton
  /** A cash-out the assistant prepared. The Cash out screen does the rest. */
  cashOutNgn?: number
  recurringTopupIntent?: RecurringTopupIntent
  cancelTopupIntent?: CancelTopupIntent
  planActionState?: 'idle' | 'submitting' | 'done' | 'error'
  planActionNote?: string
}

/** Link into the Swap screen, pre-filled. The Swap page validates it again. */
function swapHref(intent: { from: string; to: string; amount?: string }): string {
  const q = new URLSearchParams({ from: intent.from, to: intent.to })
  if (intent.amount) q.set('amount', intent.amount)
  return `/swap?${q}`
}

/** Link into the Earn/Invest section. */
function investHref(intent: { code?: string; asset?: string; issuer?: string; amount?: string; quoteCurrency?: string }): string {
  const code = intent.code ?? intent.asset ?? ''
  const q = new URLSearchParams()
  if (code) {
    q.set('code', code)
    q.set('asset', code)
  }
  if (intent.issuer) q.set('issuer', intent.issuer)
  if (intent.amount) q.set('amount', intent.amount)
  if (intent.quoteCurrency) q.set('quoteCurrency', intent.quoteCurrency)
  return `/earn?${q}`
}

/** Earlier turns for the agent, as plain text. The server keeps no history. */
function historyForAgent(messages: Message[]) {
  return messages.map((m) => ({
    role: m.role === 'user' ? ('user' as const) : ('assistant' as const),
    content: m.content,
  }))
}

interface ProposalConfirmation {
  destination: string
  amount: string
  asset: string
}

function describeAssetCode(asset: Asset): string {
  return asset.isNative() ? 'XLM' : asset.getCode()
}

function extractProposalConfirmations(xdr: string): ProposalConfirmation[] {
  try {
    const parsed = TransactionBuilder.fromXDR(xdr, network.networkPassphrase)
    const tx: Transaction =
      'innerTransaction' in parsed ? (parsed.innerTransaction as Transaction) : parsed
    const confirmations: ProposalConfirmation[] = []
    for (const op of tx.operations) {
      if (op.type === 'payment') {
        confirmations.push({
          destination: op.destination,
          amount: op.amount,
          asset: describeAssetCode(op.asset),
        })
      } else if (op.type === 'pathPaymentStrictSend') {
        confirmations.push({
          destination: op.destination,
          amount: `at least ${op.destMin}`,
          asset: describeAssetCode(op.destAsset),
        })
      } else if (op.type === 'pathPaymentStrictReceive') {
        confirmations.push({
          destination: op.destination,
          amount: op.destAmount,
          asset: describeAssetCode(op.destAsset),
        })
      } else if (op.type === 'createAccount') {
        confirmations.push({
          destination: op.destination,
          amount: op.startingBalance,
          asset: 'XLM',
        })
      }
    }
    return confirmations
  } catch {
    return []
  }
}

/**
 * The agent session: proof this device holds the wallet's passkey, not a
 * claimed address. Kept in memory, backed by sessionStorage so a reload does
 * not re-prompt while the tab lives. Never localStorage — a session token is
 * a live credential for reading this wallet's agent history.
 */
interface AgentSession {
  token: string
  walletAddress: string
  expiresAt: number
}

function loadAgentSession(walletAddress: string): AgentSession | null {
  try {
    const raw = sessionStorage.getItem('veil_agent_session')
    if (!raw) return null
    const saved = JSON.parse(raw) as AgentSession
    if (saved.walletAddress !== walletAddress) return null
    if (!saved.token || saved.expiresAt <= Date.now()) return null
    return saved
  } catch {
    return null
  }
}

function saveAgentSession(session: AgentSession) {
  try {
    sessionStorage.setItem('veil_agent_session', JSON.stringify(session))
  } catch { /* private mode — memory still works for this page */ }
}

function clearAgentSession() {
  try {
    sessionStorage.removeItem('veil_agent_session')
  } catch { /* ignore */ }
}

/**
 * Prove ownership of the wallet to the agent route: fetch a fresh challenge,
 * sign it with the passkey through the SAME signing path every other Veil
 * signature uses (VEIL_SIGNED_MESSAGE_V1 domain separation + WebAuthn
 * ceremony) — over the purpose-bound bytes, so a signature given for any
 * other Veil operation does not verify as an agent login — and trade the
 * assertion for a session token. The chat requests that follow carry the
 * token and no address. If this device cannot complete the ceremony (a
 * classic G… wallet, cleared storage), the send goes out without a session
 * and the server's grace path serves it, until enforcement turns on.
 */
async function openAgentSession(walletAddress: string): Promise<AgentSession> {
  const challengeRes = await fetch('/api/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'challenge', walletAddress }),
  })
  const challengeData = await challengeRes.json().catch(() => ({}))
  if (!challengeRes.ok || typeof challengeData.challenge !== 'string') {
    throw new Error(challengeData?.error ?? 'Could not start agent verification.')
  }

  const credentialId = walletLocal.getItem('invisible_wallet_key_id')
  if (!credentialId) {
    throw new Error('No passkey found on this device. Sign in to the wallet first.')
  }
  const signed = await signMessage(
    agentLoginMessage(challengeData.challenge),
    buildSignAuthEntry(),
    credentialId,
  )

  const verifyRes = await fetch('/api/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify', challenge: challengeData.challenge, signed }),
  })
  const verifyData = await verifyRes.json().catch(() => ({}))
  if (!verifyRes.ok || typeof verifyData.sessionToken !== 'string') {
    throw new Error(verifyData?.error ?? 'Agent verification failed.')
  }
  const session: AgentSession = {
    token: verifyData.sessionToken,
    walletAddress: verifyData.walletAddress ?? walletAddress,
    expiresAt: verifyData.expiresAt ?? Date.now() + 12 * 60 * 60 * 1000,
  }
  saveAgentSession(session)
  return session
}

function decode(xdr: string): ProposalReview | null {
  try {
    return reviewProposedTransaction(xdr, network.networkPassphrase)
  } catch {
    return null
  }
}

// Agent output relays third-party data (transfer memos, token metadata, price
// payloads), so it is untrusted. Escape all HTML *before* applying the inline
// markup pass — the `**bold**` / `` `code` `` markers are not HTML-special, so
// they still match, and the only real tags produced are the ones injected here.
// Without the escape, a payload like `<img src=x onerror=...>` would execute in
// a wallet origin that holds the signing key.
function renderAgentMarkup(content: string): string {
  const escaped = content
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
  return escaped
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code style="font-family:Inconsolata,monospace;background:rgba(255,255,255,0.08);padding:1px 5px;border-radius:4px;font-size:0.8125rem">$1</code>')
}

// ── User roles ───────────────────────────────────────────────────────────────
const ROLE_ICONS: Record<string, JSX.Element> = {
  trader: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path d="M7 10l5-5 5 5M17 14l-5 5-5-5" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  ),
  investor: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      <polyline points="16 7 22 7 22 13" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  ),
  saver: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <path d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0H5m14 0h2m-16 0H3" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M9 7h6M9 11h6M9 15h4" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round"/>
    </svg>
  ),
  explorer: (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none">
      <circle cx="11" cy="11" r="8" stroke="var(--gold)" strokeWidth="2"/>
      <path d="M21 21l-4.35-4.35" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round"/>
    </svg>
  ),
}

const ROLES = [
  { value: 'trader',   label: 'Trader',   desc: 'I actively swap and trade assets' },
  { value: 'investor', label: 'Investor', desc: 'I hold long-term and look for yield' },
  { value: 'saver',    label: 'Saver',    desc: 'I save and send money to people' },
  { value: 'explorer', label: 'Explorer', desc: "I'm new and want to learn" },
]

const LANGUAGES = [
  'English', 'Spanish', 'French', 'Portuguese', 'Chinese', 'Japanese',
  'Korean', 'Arabic', 'Hindi', 'Russian', 'German', 'Turkish', 'Yoruba', 'Igbo', 'Swahili',
]

// ── Role-aware suggestions ───────────────────────────────────────────────────
const ROLE_SUGGESTIONS: Record<string, string[]> = {
  trader: ["What's my balance?", 'Best XLM/USDC rate?', 'Swap 100 XLM to USDC', 'Show recent trades'],
  investor: ["What's my balance?", 'Best XLM/USDC rate?', 'Show my portfolio', 'Any yield opportunities?'],
  saver: ["What's my balance?", 'Send 50 XLM', 'Show recent transfers', 'Who sent me XLM?'],
  explorer: ["What's my balance?", 'How do swaps work?', 'What can you do?', 'Show recent transfers'],
}

const DEFAULT_SUGGESTIONS = [
  "What's my balance?",
  'Swap 100 XLM to USDC',
  'Show recent transfers',
  'Best XLM/USDC rate?',
]

export interface UserProfile {
  name?: string
  language?: string
  persona?: string
  role?: string
}

function getUserProfile(): UserProfile {
  if (typeof window === 'undefined') return {}
  try {
    const raw = localStorage.getItem('veil_user_profile')
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}

function saveUserProfile(profile: UserProfile) {
  localStorage.setItem('veil_user_profile', JSON.stringify(profile))
}

function buildGreeting(profile: UserProfile, notification?: string | null): string {
  const name = profile.name ? `, ${profile.name}` : ''

  // If there's a pending notification (incoming funds), show that first
  if (notification) return notification

  switch (profile.role) {
    case 'trader':
      return `Hey${name}! Ready to trade? I can check live prices, find the best swap routes, and execute trades — all with your biometric approval.`
    case 'investor':
      return `Hey${name}! I can help you check your portfolio, find the best rates, and manage your positions. What would you like to review?`
    case 'saver':
      return `Hey${name}! Need to send or check on funds? I can show your balance, recent transfers, and help you send payments securely.`
    case 'explorer':
      return `Hey${name}! Welcome to Veil. I can help you check balances, explore prices, make swaps, and send payments. Ask me anything!`
    default:
      return `Hey${name}! I'm your Veil agent. I can check prices, view transfer history, and execute swaps — all with your approval. What would you like to do?`
  }
}

// ── Notification helpers ─────────────────────────────────────────────────────
function getPendingNotification(profile: UserProfile): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem('veil_agent_notification')
    if (!raw) return null
    const notif = JSON.parse(raw)
    // Clear after reading
    localStorage.removeItem('veil_agent_notification')

    const name = profile.name ? `, ${profile.name}` : ''
    const amount = notif.amount ?? '?'
    const asset = notif.asset ?? 'XLM'
    const from = notif.from
      ? `${notif.from.slice(0, 6)}…${notif.from.slice(-6)}`
      : 'someone'

    switch (profile.role) {
      case 'trader':
        return `Hey${name}! You just received **${amount} ${asset}** from ${from}. Want to check the current rates and make a trade?`
      case 'investor':
        return `Hey${name}! **${amount} ${asset}** just landed in your wallet from ${from}. Would you like to explore yield opportunities or check market prices?`
      case 'saver':
        return `Hey${name}! You received **${amount} ${asset}** from ${from}. Your updated balance is ready — want to see it?`
      case 'explorer':
        return `Hey${name}! Good news — you just received **${amount} ${asset}** from ${from}. Want me to explain what you can do with it?`
      default:
        return `Hey${name}! You received **${amount} ${asset}** from ${from}. What would you like to do?`
    }
  } catch { return null }
}

export default function AgentPage() {
  const router = useRouter()
  useInactivityLock()

  const [showOnboarding, setShowOnboarding] = useState(false)
  const [onboardingStep, setOnboardingStep] = useState(0) // 0=name, 1=role, 2=language
  const [draft, setDraft] = useState<UserProfile>({ name: '', role: '', language: 'English' })

  // Check if onboarding needed
  useEffect(() => {
    const profile = getUserProfile()
    if (!profile.role) {
      setShowOnboarding(true)
      setDraft({ name: profile.name ?? '', role: '', language: profile.language ?? 'English' })
    }
  }, [])

  const [messages, setMessages] = useState<Message[]>(() => {
    const profile = getUserProfile()
    if (!profile.role) return [] // will be set after onboarding
    const notification = getPendingNotification(profile)
    return [{ role: 'agent', content: buildGreeting(profile, notification) }]
  })
  const [input, setInput] = useState('')
  const [isThinking, setIsThinking] = useState(false)
  const [pendingTxXdr, setPendingTxXdr] = useState<string | null>(null)
  const [pendingTxSummary, setPendingTxSummary] = useState<string | null>(null)
  const [confirmingXdr, setConfirmingXdr] = useState<string | null>(null)
  const [confirmedDetails, setConfirmedDetails] = useState(false)
  const [approving, setApproving] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const walletAddress =
    typeof window !== 'undefined'
      ? (walletSession.getItem('invisible_wallet_address') ?? '')
      : ''

  // Always derive fee-payer public key from the secret — never from the cached
  // veil_signer_public_key, which can be stale and cause address/signer mismatch (400).
  const feePayerAddress = (() => {
    if (typeof window === 'undefined') return ''
    try {
      const secret = walletSession.getItem('veil_signer_secret')
        ?? walletLocal.getItem('veil_signer_secret')
      if (!secret) return ''
      return Keypair.fromSecret(secret).publicKey()
    } catch { return '' }
  })()

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isThinking])

  // One POST per message to the wallet's own /api/agent route. It used to be a
  // WebSocket to a separate always-on server; the route is serverless, so the
  // recent conversation travels with each request instead.
  //
  // The request carries a session token, never a wallet address: the first
  // message opens a session by signing a server challenge with the passkey,
  // and the route resolves the address from that session.
  const sessionRef = useRef<AgentSession | null>(null)
  const ensureSession = useCallback(async (): Promise<AgentSession> => {
    const cached = sessionRef.current ?? loadAgentSession(walletAddress)
    if (cached) {
      sessionRef.current = cached
      return cached
    }
    const opened = await openAgentSession(walletAddress)
    sessionRef.current = opened
    return opened
  }, [walletAddress])

  const postChat = useCallback(
    async (text: string, history: { role: 'user' | 'assistant'; content: string }[], sessionToken: string) => {
      // The token is the authority; the header keeps it out of logged bodies.
      // An empty token means the grace path — the server accepts the request
      // without a session while AGENT_REQUIRE_SESSION is off.
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (sessionToken) headers['Authorization'] = `Bearer ${sessionToken}`
      return fetch('/api/agent', {
        method: 'POST',
        headers,
        // walletAddress is always in the body: see lib/agentChatBody.ts.
        body: JSON.stringify(
          agentChatBody({
            message: text,
            walletAddress,
            feePayerAddress,
            profile: getUserProfile(),
            history,
            sessionToken,
          }),
        ),
      })
    },
    [walletAddress, feePayerAddress],
  )

  const sendMessage = useCallback(async () => {
    const text = input.trim()
    if (!text || isThinking) return

    const history = historyForAgent(messages)
    setMessages((prev) => [...prev, { role: 'user', content: text }])
    setInput('')

    // If fee-payer key was cleared (cache clear), warn the user before sending
    if (!feePayerAddress) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'agent',
          content:
            'Your signing key is missing — this usually happens after clearing browser storage.\n\nGo to the **Dashboard** and tap **Set up fee-payer** to restore it, then come back and try again.',
        },
      ])
      return
    }

    setIsThinking(true)
    try {
      let session: AgentSession | null = null
      try {
        session = await ensureSession()
      } catch (err) {
        // No session on this device — a dismissed prompt, a classic (G…)
        // wallet, cleared storage, or a ceremony that could not complete.
        // While AGENT_REQUIRE_SESSION is off (the default) the server still
        // accepts session-less requests, so the message goes out anyway: a
        // dismissed passkey prompt must not eat it. (If enforcement is on,
        // the server answers 401 and the retry below asks once more.)
        session = null
      }
      let res = await postChat(text, history, session?.token ?? '')
      if (res.status === 401) {
        // Enforcement is on and this request needs a session: sign once
        // more and retry once. Here a dismissed prompt cannot fall back —
        // the server has said it will only accept a session — so the
        // message genuinely cannot be sent.
        clearAgentSession()
        sessionRef.current = null
        try {
          session = await openAgentSession(walletAddress)
        } catch (err) {
          if (isPasskeyCancellation(err)) {
            setMessages((prev) => [...prev, { role: 'agent', content: 'Cancelled — nothing was sent.' }])
            return
          }
          throw err
        }
        sessionRef.current = session
        res = await postChat(text, history, session.token)
      }
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`)

      const msg: Message = { role: 'agent', content: data.response ?? '' }
      if (data.swapIntent && typeof data.swapIntent.from === 'string' && typeof data.swapIntent.to === 'string') {
        msg.swapIntent = data.swapIntent
      }
      if (data.investIntent) {
        const parsed = parseInvestIntent(data.investIntent)
        if (parsed) {
          msg.investIntent = {
            code: parsed.asset,
            asset: parsed.asset,
            issuer: parsed.issuer,
            amount: parsed.amount,
          }
        } else if (typeof data.investIntent.code === 'string' && typeof data.investIntent.issuer === 'string') {
          msg.investIntent = data.investIntent
        }
      }
      const screen = screenButton(data.screenIntent)
      if (screen) msg.screen = screen
      const cashOutNgn = Number(data.cashOutIntent?.amountNGN)
      if (Number.isFinite(cashOutNgn) && cashOutNgn > 0) msg.cashOutNgn = cashOutNgn
      if (data.recurringTopupIntent) {
        msg.recurringTopupIntent = data.recurringTopupIntent
        msg.planActionState = 'idle'
      }
      if (data.cancelTopupIntent && typeof data.cancelTopupIntent.planId === 'string') {
        msg.cancelTopupIntent = data.cancelTopupIntent
        msg.planActionState = 'idle'
      }
      if (data.pendingTxXdr) {
        msg.pendingTxXdr = data.pendingTxXdr
        msg.pendingTxSummary = data.pendingTxSummary
        msg.review = decode(data.pendingTxXdr)
        setPendingTxXdr(data.pendingTxXdr)
        setPendingTxSummary(data.pendingTxSummary ?? null)
        setConfirmingXdr(null)
        setConfirmedDetails(false)
      }
      setMessages((prev) => [...prev, msg])
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'agent', content: `Something went wrong: ${(err as Error).message}` },
      ])
    } finally {
      setIsThinking(false)
    }
  }, [input, isThinking, messages, feePayerAddress, ensureSession, postChat, walletAddress])

  const confirmRecurringPlan = async (index: number, intent: RecurringTopupIntent) => {
    const spenderAddress =
      process.env.NEXT_PUBLIC_ASSISTANT_SPENDER_ADDRESS?.trim() || feePayerAddress
    const tokenContractId =
      intent.coin === 'usdc'
        ? KNOWN_SAC_CONTRACT_IDS[network.name === 'mainnet' ? 'mainnet' : 'testnet']?.USDC ?? ''
        : getNativeAssetContractId()
    const customerRef = getCustomerRef()
    if (!customerRef || !tokenContractId || !spenderAddress) {
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === index
            ? {
                ...m,
                planActionState: 'error',
                planActionNote: 'Wallet details or assistant spender address are not configured.',
              }
            : m,
        ),
      )
      return
    }

    setMessages((prev) =>
      prev.map((m, idx) => (idx === index ? { ...m, planActionState: 'submitting', planActionNote: undefined } : m)),
    )
    try {
      const res = await fetch('/api/recurring-topups', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          walletAddress,
          refundAddress: feePayerAddress,
          spenderAddress,
          tokenContractId,
          customerRef,
          category: intent.category,
          provider: intent.provider,
          phoneNumber: intent.phoneNumber,
          amountNgn: intent.amountNgn,
          coin: intent.coin,
          frequency: intent.frequency,
          totalPeriods: intent.totalPeriods,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? `Could not confirm plan (${res.status})`)
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === index
            ? {
                ...m,
                planActionState: 'done',
                planActionNote: `Confirmed (${data.plan?.id ?? 'active'}). Manage or cancel anytime on Spending permissions.`,
              }
            : m,
        ),
      )
    } catch (err) {
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === index
            ? { ...m, planActionState: 'error', planActionNote: (err as Error).message }
            : m,
        ),
      )
    }
  }

  const confirmCancelPlan = async (index: number, planId: string) => {
    setMessages((prev) =>
      prev.map((m, idx) => (idx === index ? { ...m, planActionState: 'submitting', planActionNote: undefined } : m)),
    )
    try {
      const res = await fetch(`/api/recurring-topups/${encodeURIComponent(planId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ walletAddress }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? `Could not cancel plan (${res.status})`)
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === index
            ? { ...m, planActionState: 'done', planActionNote: `Plan ${planId} has been cancelled.` }
            : m,
        ),
      )
    } catch (err) {
      setMessages((prev) =>
        prev.map((m, idx) =>
          idx === index
            ? { ...m, planActionState: 'error', planActionNote: (err as Error).message }
            : m,
        ),
      )
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  const declineTransaction = (xdrToDecline: string) => {
    setMessages((prev) => [
      ...prev.map((m) =>
        m.pendingTxXdr === xdrToDecline
          ? { ...m, pendingTxXdr: undefined, pendingTxSummary: undefined, review: undefined }
          : m,
      ),
      { role: 'agent', content: 'Cancelled — nothing was sent.' },
    ])
    if (pendingTxXdr === xdrToDecline) {
      setPendingTxXdr(null)
      setPendingTxSummary(null)
    }
    if (confirmingXdr === xdrToDecline) {
      setConfirmingXdr(null)
      setConfirmedDetails(false)
    }
  }

  const approveTransaction = async () => {
    if (!pendingTxXdr) return
    const xdrToSubmit = pendingTxXdr

    // Decide from the decoded transaction, never from the agent's summary: the
    // source must be this wallet's fee payer and every operation one we can
    // show. The same rule the mobile app applies (proposalRefusal).
    const decodedReview = decode(xdrToSubmit)
    const refusal = proposalRefusal(decodedReview, feePayerAddress || null)
    if (refusal) {
      setMessages((prev) => [
        ...prev.map((m) =>
          m.pendingTxXdr === xdrToSubmit
            ? { ...m, pendingTxXdr: undefined, pendingTxSummary: undefined, review: undefined }
            : m,
        ),
        { role: 'agent', content: refusal },
      ])
      setPendingTxXdr(null)
      setPendingTxSummary(null)
      setConfirmingXdr(null)
      setConfirmedDetails(false)
      return
    }

    const confirmations = extractProposalConfirmations(xdrToSubmit)
    const requiresExplicitRecipientConfirm = confirmations.length > 0
    if (confirmingXdr !== xdrToSubmit || (requiresExplicitRecipientConfirm && !confirmedDetails)) {
      return
    }

    setApproving(true)
    // Remove the approval card immediately so it can't be double-submitted
    setMessages((prev) =>
      prev.map((m) =>
        m.pendingTxXdr === xdrToSubmit
          ? { ...m, pendingTxXdr: undefined, pendingTxSummary: undefined }
          : m,
      ),
    )
    setPendingTxXdr(null)
    setPendingTxSummary(null)
    setConfirmingXdr(null)
    setConfirmedDetails(false)
    try {
      // Require biometric / passkey approval before signing
      await requirePasskey()

      const signerSecret =
        walletSession.getItem('veil_signer_secret') ??
        walletLocal.getItem('veil_signer_secret')

      if (!signerSecret) {
        setMessages((prev) => [
          ...prev,
          { role: 'agent', content: 'Signing key not found. Please return to the dashboard first.' },
        ])
        return
      }

      const { Keypair, TransactionBuilder, Horizon } = await import('@stellar/stellar-sdk')
      const feePayer = Keypair.fromSecret(signerSecret)
      const horizonServer = new Horizon.Server(network.horizonUrl)

      const tx = TransactionBuilder.fromXDR(xdrToSubmit, network.networkPassphrase)
      tx.sign(feePayer)

      const result = await horizonServer.submitTransaction(tx)

      setMessages((prev) => [
        ...prev,
        {
          role: 'agent',
          content: `Transaction submitted.\n\nHash: \`${result.hash}\`\n\nSettles in ~5 seconds.`,
        },
      ])
    } catch (err: any) {
      // The user closed the prompt; that is not a failed transaction.
      if (isPasskeyCancellation(err)) {
        setMessages((prev) => [
          ...prev,
          { role: 'agent', content: 'Cancelled — nothing was sent.' },
        ])
        return
      }
      // Extract detailed Horizon error codes when available
      let detail = err?.message ?? 'Unknown error'
      try {
        const extras = err?.response?.data?.extras
        if (extras?.result_codes) {
          const codes = extras.result_codes
          const opCodes = codes.operations?.join(', ') ?? ''
          detail = `${codes.transaction ?? 'tx_failed'}${opCodes ? ` — ${opCodes}` : ''}`
        }
      } catch { /* use generic message */ }
      setMessages((prev) => [
        ...prev,
        { role: 'agent', content: `Transaction failed: ${detail}` },
      ])
    } finally {
      setApproving(false)
    }
  }

  const clearHistory = useCallback(() => {
    const profile = getUserProfile()
    setMessages([{ role: 'agent', content: buildGreeting(profile) }])
    // The server keeps no per-wallet history, but the acknowledgement is
    // still session-gated, so a stranger cannot clear someone else's chat.
    const token = sessionRef.current?.token ?? loadAgentSession(walletAddress)?.token
    if (token) {
      fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'clear_history', sessionToken: token }),
      }).catch(() => { /* local clear already happened */ })
    }
  }, [walletAddress])

  // Finish onboarding → save profile, show greeting, enter chat
  const finishOnboarding = () => {
    const existing = getUserProfile()
    const merged: UserProfile = { ...existing, ...draft }
    saveUserProfile(merged)
    setShowOnboarding(false)
    const notification = getPendingNotification(merged)
    setMessages([{ role: 'agent', content: buildGreeting(merged, notification) }])
    // Mark notification as seen
    localStorage.setItem('veil_agent_last_visit', Date.now().toString())
  }

  const suggestions = ROLE_SUGGESTIONS[getUserProfile().role ?? ''] ?? DEFAULT_SUGGESTIONS

  // ── Onboarding screen ────────────────────────────────────────────────────
  if (showOnboarding) {
    return (
      <div className="wallet-shell">
        <header className="wallet-nav">
          <button
            onClick={() => router.back()}
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '0.25rem', color: 'var(--warm-grey)', display: 'flex' }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
              <path d="M19 12H5M12 19l-7-7 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
          <span style={{ fontWeight: 600, fontSize: '0.9375rem' }}>Set Up Your Agent</span>
          <div style={{ width: '28px' }} />
        </header>

        <main className="wallet-main" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', paddingTop: '2rem' }}>

          {/* The page's own title, above the wizard rather than inside its
              first step. It was nested in step 0, so naming yourself and then
              answering two more questions happened on a screen with no title
              on it, which reads as having fallen out of the app. */}
          <div style={{ marginBottom: '1.25rem' }}>
            <PageHeader eyebrow="Assistant" title="Agent" />
          </div>

          {/* Progress dots */}
          <div style={{ display: 'flex', justifyContent: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
            {[0, 1, 2].map(i => (
              <div key={i} style={{
                width: '8px', height: '8px', borderRadius: '50%',
                background: i <= onboardingStep ? 'var(--gold)' : 'var(--border-dim)',
                transition: 'background 200ms',
              }} />
            ))}
          </div>

          {/* Step 0: Name */}
          {onboardingStep === 0 && (
            <>
              <p style={{ fontSize: '0.875rem', color: 'rgba(246,247,248,0.5)', textAlign: 'center', lineHeight: 1.6 }}>
                Your agent will greet you by name and personalize conversations.
              </p>
              <input
                className="input-field"
                type="text"
                placeholder="Your name"
                value={draft.name ?? ''}
                onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
                autoFocus
                autoComplete="off"
                style={{ fontSize: '1rem', textAlign: 'center' }}
              />
              <button
                className="btn-gold"
                onClick={() => setOnboardingStep(1)}
              >
                {draft.name?.trim() ? 'Continue' : 'Skip'}
              </button>
            </>
          )}

          {/* Step 1: Role */}
          {onboardingStep === 1 && (
            <>
              <h2 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontStyle: 'italic', fontSize: '1.75rem', textAlign: 'center' }}>
                How do you use your wallet?
              </h2>
              <p style={{ fontSize: '0.875rem', color: 'rgba(246,247,248,0.5)', textAlign: 'center', lineHeight: 1.6 }}>
                This helps your agent give smarter suggestions when you receive funds or ask for help.
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {ROLES.map(r => (
                  <button
                    key={r.value}
                    onClick={() => setDraft(d => ({ ...d, role: r.value }))}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '1rem',
                      padding: '1rem 1.25rem', borderRadius: '0.75rem',
                      cursor: 'pointer', textAlign: 'left',
                      border: draft.role === r.value ? '1.5px solid var(--gold)' : '1px solid var(--border-dim)',
                      background: draft.role === r.value ? 'rgba(253,218,36,0.06)' : 'transparent',
                      transition: 'all 120ms',
                    }}
                  >
                    <span style={{ flexShrink: 0, display: 'flex' }}>{ROLE_ICONS[r.value]}</span>
                    <div>
                      <div style={{ fontSize: '0.9375rem', fontWeight: 600, color: draft.role === r.value ? 'var(--gold)' : 'var(--off-white)' }}>
                        {r.label}
                      </div>
                      <div style={{ fontSize: '0.8125rem', color: 'var(--warm-grey)', marginTop: '0.125rem' }}>
                        {r.desc}
                      </div>
                    </div>
                    {draft.role === r.value && (
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" style={{ marginLeft: 'auto', flexShrink: 0 }}>
                        <path d="M20 6L9 17l-5-5" stroke="var(--gold)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                      </svg>
                    )}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button className="btn-ghost" onClick={() => setOnboardingStep(0)} style={{ flex: 1 }}>
                  Back
                </button>
                <button
                  className="btn-gold"
                  onClick={() => setOnboardingStep(2)}
                  disabled={!draft.role}
                  style={{ flex: 2 }}
                >
                  Continue
                </button>
              </div>
            </>
          )}

          {/* Step 2: Language */}
          {onboardingStep === 2 && (
            <>
              <h2 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontStyle: 'italic', fontSize: '1.75rem', textAlign: 'center' }}>
                Preferred language
              </h2>
              <p style={{ fontSize: '0.875rem', color: 'rgba(246,247,248,0.5)', textAlign: 'center', lineHeight: 1.6 }}>
                Your agent will respond in this language.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'center' }}>
                {LANGUAGES.map(lang => (
                  <button
                    key={lang}
                    onClick={() => setDraft(d => ({ ...d, language: lang }))}
                    style={{
                      padding: '0.5rem 0.875rem',
                      borderRadius: '2rem',
                      fontSize: '0.8125rem',
                      fontWeight: 500,
                      cursor: 'pointer',
                      border: draft.language === lang ? '1.5px solid var(--gold)' : '1px solid var(--border-dim)',
                      background: draft.language === lang ? 'rgba(253,218,36,0.1)' : 'var(--surface-md)',
                      color: draft.language === lang ? 'var(--gold)' : 'var(--off-white)',
                      transition: 'all 120ms',
                    }}
                  >
                    {lang}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '0.75rem' }}>
                <button className="btn-ghost" onClick={() => setOnboardingStep(1)} style={{ flex: 1 }}>
                  Back
                </button>
                <button
                  className="btn-gold"
                  onClick={finishOnboarding}
                  style={{ flex: 2 }}
                >
                  Start chatting
                </button>
              </div>
            </>
          )}
        </main>
      </div>
    )
  }

  // ── Chat UI (redesigned) ─────────────────────────────────────────────────
  return (
    <div className="agent-chat">
      {/* Header — online status + agent identity */}
      <header className="agent-header">
        <button
          onClick={() => router.back()}
          className="agent-header__back"
          aria-label="Back"
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path d="M19 12H5M12 19l-7-7 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>

        <div className="agent-header__identity">
          <div className="agent-header__avatar">
            {/* Agent sparkle icon */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" stroke="var(--gold)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            {/* Online indicator */}
            <span className="agent-header__online" />
          </div>
          <div className="agent-header__text">
            <div className="agent-header__name">Veil Agent</div>
            <div className="agent-header__status">Online · Claude · x402</div>
          </div>
        </div>

        <button
          onClick={clearHistory}
          className="agent-header__action"
          title="Clear history"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M3 3v5h5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </button>
      </header>

      {/* Messages area */}
      <div className="agent-messages">
        {messages.map((msg, i) => (
          <div key={i} className={`agent-bubble-row ${msg.role === 'user' ? 'agent-bubble-row--user' : 'agent-bubble-row--agent'}`}>
            {/* Agent avatar — only on agent messages */}
            {msg.role === 'agent' && (
              <div className="agent-bubble__avatar">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                  <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" stroke="var(--lilac)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </div>
            )}

            <div className={`agent-bubble ${msg.role === 'user' ? 'agent-bubble--user' : 'agent-bubble--agent'}`}>
              <div
                className="agent-bubble__content"
                dangerouslySetInnerHTML={{ __html: renderAgentMarkup(msg.content) }}
              />

              {/* Swap hand-off — the Swap screen quotes, shows the route and confirms */}
              {msg.swapIntent && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">Swap ready</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    {msg.swapIntent.amount ? `${msg.swapIntent.amount} ` : ''}
                    {msg.swapIntent.from} → {msg.swapIntent.to}
                  </div>
                  <button
                    onClick={() => router.push(swapHref(msg.swapIntent!))}
                    className="agent-tx-card__btn"
                  >
                    Open Swap
                  </button>
                </div>
              )}

              {/* Invest hand-off — open Earn/Invest section */}
              {msg.investIntent && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">Earn / Invest</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    Route to Earn section ({msg.investIntent.code ?? msg.investIntent.asset ?? ''})
                  </div>
                  <button
                    onClick={() => router.push(investHref(msg.investIntent!))}
                    className="agent-tx-card__btn"
                  >
                    Open Earn Section
                  </button>
                </div>
              )}

              {/* Cash-out hand-off. The server prepared it; until now the web page dropped it. */}
              {msg.cashOutNgn !== undefined && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">Cash out</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    ₦{msg.cashOutNgn.toLocaleString('en-US')} to your bank. You choose the bank and confirm on the Cash out screen.
                  </div>
                  <button onClick={() => router.push('/cashout')} className="agent-tx-card__btn">
                    Open Cash out
                  </button>
                </div>
              )}

              {/* A screen the assistant pointed to. Nothing has been done: the user does it there. */}
              {msg.screen && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">{msg.screen.title}</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    Nothing has been done yet. You do it, and confirm it, on that screen.
                  </div>
                  <button onClick={() => router.push(msg.screen!.href)} className="agent-tx-card__btn">
                    Open {msg.screen.title}
                  </button>
                </div>
              )}

              {/* Recurring top-up plan confirmation card — confirm once */}
              {msg.recurringTopupIntent && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">Repeating top-up plan</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    {msg.recurringTopupIntent.provider} {msg.recurringTopupIntent.category} · ₦
                    {msg.recurringTopupIntent.amountNgn.toLocaleString('en-NG')} ({msg.recurringTopupIntent.frequency} ×{' '}
                    {msg.recurringTopupIntent.totalPeriods}) for {msg.recurringTopupIntent.maskedPhone}
                  </div>
                  {msg.planActionNote && (
                    <div className="agent-tx-card__summary" style={{ opacity: 0.85 }}>
                      {msg.planActionNote}
                    </div>
                  )}
                  {msg.planActionState !== 'done' && (
                    <button
                      onClick={() => confirmRecurringPlan(i, msg.recurringTopupIntent!)}
                      disabled={msg.planActionState === 'submitting'}
                      className="agent-tx-card__btn"
                    >
                      {msg.planActionState === 'submitting' ? 'Confirming…' : 'Confirm plan'}
                    </button>
                  )}
                </div>
              )}

              {/* Cancel recurring top-up plan card */}
              {msg.cancelTopupIntent && (
                <div className="agent-tx-card">
                  <div className="agent-tx-card__header">
                    <span className="agent-tx-card__label">Cancel repeating top-up</span>
                  </div>
                  <div className="agent-tx-card__summary">
                    Plan ID: {msg.cancelTopupIntent.planId}
                  </div>
                  {msg.planActionNote && (
                    <div className="agent-tx-card__summary" style={{ opacity: 0.85 }}>
                      {msg.planActionNote}
                    </div>
                  )}
                  {msg.planActionState !== 'done' && (
                    <button
                      onClick={() => confirmCancelPlan(i, msg.cancelTopupIntent!.planId)}
                      disabled={msg.planActionState === 'submitting'}
                      className="agent-tx-card__btn"
                    >
                      {msg.planActionState === 'submitting' ? 'Cancelling…' : 'Cancel plan'}
                    </button>
                  )}
                </div>
              )}

              {/* Transaction approval card — inline, passkey-gated */}
              {msg.pendingTxXdr && (() => {
                const refusal = proposalRefusal(msg.review ?? null, feePayerAddress || null)
                const confirmations = extractProposalConfirmations(msg.pendingTxXdr)
                const isConfirmStep = confirmingXdr === msg.pendingTxXdr
                return (
                  <div className="agent-tx-card" data-testid="agent-proposal-card">
                    <div className="agent-tx-card__header">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" stroke="var(--gold)" strokeWidth="2"/>
                        <path d="M7 11V7a5 5 0 0 1 10 0v4" stroke="var(--gold)" strokeWidth="2" strokeLinecap="round"/>
                      </svg>
                      <span className="agent-tx-card__label">
                        {refusal
                          ? 'Transaction refused'
                          : isConfirmStep
                            ? 'Confirm destination and amount'
                            : 'Transaction ready'}
                      </span>
                    </div>
                    {msg.review ? (
                      <div className="agent-tx-card__summary">
                        {msg.review.operations.map((op, j) => (
                          <div key={j}>{op}</div>
                        ))}
                        <div style={{ opacity: 0.6, marginTop: 6 }}>
                          From: {shortenAddress(msg.review.source)} · Fee: {Number(msg.review.fee) / 1e7} XLM
                        </div>
                      </div>
                    ) : (
                      <div className="agent-tx-card__summary">
                        This transaction could not be decoded and cannot be approved.
                      </div>
                    )}
                    {msg.pendingTxSummary && (
                      <div className="agent-tx-card__summary" style={{ opacity: 0.6 }}>
                        Agent says: {msg.pendingTxSummary}
                      </div>
                    )}
                    {refusal ? (
                      <div
                        className="agent-tx-card__summary"
                        data-testid="agent-proposal-refusal"
                        style={{ color: '#f87171', marginTop: 6 }}
                      >
                        {refusal}
                      </div>
                    ) : !isConfirmStep ? (
                      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
                        <button
                          type="button"
                          data-testid="review-confirmation-step-button"
                          onClick={() => {
                            setConfirmingXdr(msg.pendingTxXdr ?? null)
                            setConfirmedDetails(confirmations.length === 0)
                          }}
                          disabled={approving}
                          className="agent-tx-card__btn"
                          style={{ flex: 2 }}
                        >
                          Review destination &amp; amount
                        </button>
                        <button
                          type="button"
                          data-testid="decline-proposal-button"
                          onClick={() => declineTransaction(msg.pendingTxXdr!)}
                          disabled={approving}
                          className="btn-ghost"
                          style={{ flex: 1 }}
                        >
                          Decline
                        </button>
                      </div>
                    ) : (
                      <div
                        data-testid="agent-explicit-confirmation"
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.625rem',
                          marginTop: '0.5rem',
                          paddingTop: '0.5rem',
                          borderTop: '1px solid var(--border-dim)',
                        }}
                      >
                        {confirmations.map((item, idx) => (
                          <div key={idx} style={{ fontSize: '0.8125rem', lineHeight: 1.5 }}>
                            <div>
                              <span style={{ opacity: 0.65 }}>Amount: </span>
                              <strong data-testid="confirm-amount">
                                {item.amount} {item.asset}
                              </strong>
                            </div>
                            <div style={{ wordBreak: 'break-all' }}>
                              <span style={{ opacity: 0.65 }}>Destination: </span>
                              <code
                                data-testid="confirm-destination"
                                style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.75rem' }}
                              >
                                {item.destination}
                              </code>
                            </div>
                          </div>
                        ))}
                        {confirmations.length > 0 && (
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '0.5rem',
                              fontSize: '0.8125rem',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              data-testid="confirm-destination-amount-checkbox"
                              checked={confirmedDetails}
                              onChange={(e) => setConfirmedDetails(e.target.checked)}
                            />
                            <span>I confirm the destination address and amount above</span>
                          </label>
                        )}
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button
                            type="button"
                            data-testid="cancel-confirmation-step-button"
                            onClick={() => {
                              setConfirmingXdr(null)
                              setConfirmedDetails(false)
                            }}
                            disabled={approving}
                            className="btn-ghost"
                            style={{ flex: 1 }}
                          >
                            Back
                          </button>
                          <button
                            type="button"
                            data-testid="confirm-and-sign-button"
                            onClick={approveTransaction}
                            disabled={approving || (confirmations.length > 0 && !confirmedDetails)}
                            className="agent-tx-card__btn"
                            style={{ flex: 2 }}
                          >
                            {approving ? (
                              <>
                                <span className="spinner" style={{ width: '14px', height: '14px' }} />
                                Verifying…
                              </>
                            ) : (
                              <>
                                <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" stroke="currentColor" strokeWidth="2"/>
                                  <path d="M7 11V7a5 5 0 0 1 10 0v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
                                </svg>
                                Confirm &amp; Sign
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })()}
            </div>
          </div>
        ))}

        {/* Thinking dots */}
        {isThinking && (
          <div className="agent-bubble-row agent-bubble-row--agent">
            <div className="agent-bubble__avatar">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
                <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8L12 2z" stroke="var(--lilac)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </div>
            <div className="agent-bubble agent-bubble--agent agent-bubble--thinking">
              {[0, 150, 300].map((delay) => (
                <span key={delay} className="agent-thinking-dot" style={{ animationDelay: `${delay}ms` }} />
              ))}
            </div>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Input area — suggestion chips + rounded input bar */}
      <div className="agent-input-area">
        {/* Suggestion chips — role-aware, horizontally scrollable */}
        <div className="agent-chips">
          {suggestions.map((s) => (
            <button
              key={s}
              className="agent-chip"
              onClick={() => { setInput(s); inputRef.current?.focus() }}
            >
              {s}
            </button>
          ))}
        </div>

        {/* Rounded input bar */}
        <div className="agent-input-bar">
          <input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask me anything…"
            disabled={isThinking}
            className="agent-input"
          />
          <button
            onClick={sendMessage}
            disabled={!input.trim() || isThinking}
            className={`agent-send ${!input.trim() || isThinking ? 'agent-send--disabled' : ''}`}
            aria-label="Send message"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <path d="M22 2L11 13M22 2L15 22l-4-9-9-4 20-7z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        </div>
      </div>

      <style>{`
        @keyframes agentBounce {
          0%, 80%, 100% { transform: translateY(0); opacity: 0.35; }
          40% { transform: translateY(-5px); opacity: 1; }
        }
      `}</style>
    </div>
  )
}
