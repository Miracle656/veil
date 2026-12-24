'use client'

/**
 * Agent limits, on testnet: the owner gives an agent a key with a daily limit
 * and a list of shops, edits the list, and watches the wallet refuse what the
 * agent may not do. The agent buys from the shops' paid APIs over x402, settled
 * by Veil's own facilitator, or pays them directly. Or Veil's assistant decides
 * what to buy from a request in words, and this page pays with the agent's key
 * (lib/agentAssistant.ts). The work is in lib/v2/agentLimits.ts; this screen
 * only runs it and shows what the network answered, in the panels of
 * components/agentLimits.
 */
import { useEffect, useRef, useState } from 'react'

import { ActivityLog, OWN_LIST, type Entry, type Proof } from '@/components/agentLimits/ActivityLog'
import { AgentBar, SHOPPING_ID, type AgentKey } from '@/components/agentLimits/AgentBar'
import { AgentPanel, Assistant, examplesFor, type Answer, type How } from '@/components/agentLimits/AgentPanel'
import { AllowForm, AllowPanel } from '@/components/agentLimits/AllowPanel'
import { Setup, type Testing } from '@/components/agentLimits/Setup'
import { type Problem } from '@/components/agentLimits/ui'
import { shortAddress } from '@/components/defi/screen'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import {
  AGENT_PAYMENT_XLM,
  ASSISTANT_PATH,
  agentAddsToList,
  agentBuys,
  agentPays,
  askAssistant,
  buyOutcome,
  changeList,
  grantAgentKey,
  makeShops,
  refusingContract,
  snapshot,
  takeKeyAway,
  type AgentBuy,
  type AgentTry,
  type AssistantStep,
  type Refusal,
  type Refused,
  type Shop,
  type Snapshot,
} from '@/lib/v2/agentLimits'
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'
import { NO_ANSWER, gotNoAnswer, type Receipt } from '@/lib/v2/submit'
import { FUND_XLM, NoPrfError, createMainAccount, startSession, type Session } from '@/lib/v2/test'

const proofOf = (receipt: Receipt): Proof => ({ hash: receipt.hash, feeXlm: receipt.feeXlm, byVeil: !!receipt.paidBy })

/** The first line of an error, short enough to read. */
const briefly = (error: unknown) => (gotNoAnswer(error) ? NO_ANSWER : passkeyErrorMessage(error)).split('\n')[0].slice(0, 240)

function refusalText(refusal: Refusal, payee: string | null, limitXlm: number | null): string {
  switch (refusal) {
    case 'not-listed':
      // It stays on the shop's card, and in the log, after the shop is added.
      return `${payee ?? 'That address'} was not on the list.`
    case 'over-limit':
      return `Paying ${payee ?? 'it'} would pass the daily limit${limitXlm === null ? '' : ` of ${limitXlm} XLM`}.`
    case 'wrong-key':
      return "The agent's key can only pay. Only your passkey changes the list."
    case 'no-key':
      return 'The agent has no key any more.'
  }
}

export function AgentLimits() {
  const sessionRef = useRef<Session | null>(null)
  const shopsRef = useRef<Shop[]>([])
  const removedRef = useRef(false)

  const [hasWalletPasskey, setHasWalletPasskey] = useState<boolean | null>(null)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [testing, setTesting] = useState<Testing | null>(null)
  const [shops, setShops] = useState<Shop[]>([])
  const [wallet, setWallet] = useState<string | null>(null)
  const [key, setKey] = useState<AgentKey | null>(null)
  const [view, setView] = useState<Snapshot | null>(null)
  /** The last try to read the network failed: what `view` holds is older, or nothing. */
  const [unread, setUnread] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [log, setLog] = useState<Entry[]>([])
  const [problem, setProblem] = useState<Problem | null>(null)

  /** Whether this server runs the assistant: null until it answers. */
  const [assistantReady, setAssistantReady] = useState<boolean | null>(null)
  const [step, setStep] = useState<AssistantStep | null>(null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  /** The id of the first entry of the log that the last question led to. */
  const [askedAt, setAskedAt] = useState(0)

  useEffect(() => {
    setHasWalletPasskey(walletPasskey() !== null)
    fetch(ASSISTANT_PATH)
      .then((res) => res.json())
      .then((status: { ready?: unknown }) => setAssistantReady(status.ready === true))
      .catch(() => setAssistantReady(false))
  }, [])

  // The key was given from the panel beside the shopping, on a phone far under it: go to where it starts.
  const hasKey = key !== null
  useEffect(() => {
    if (!hasKey) return
    const shopping = document.getElementById(SHOPPING_ID)
    const heading = shopping?.querySelector('h2')
    if (!shopping || !heading) return
    heading.tabIndex = -1
    heading.focus({ preventScroll: true })
    const assistant = shopping.querySelector('.veil-assistant')?.getBoundingClientRect()
    if (assistant && (assistant.top < 0 || assistant.bottom > window.innerHeight)) shopping.scrollIntoView?.({ block: 'start' })
  }, [hasKey])

  // What went wrong is said beside the button, which on a phone may be the last thing in the window.
  useEffect(() => {
    if (problem) document.querySelector('.veil-agent [role="alert"]')?.parentElement?.scrollIntoView?.({ block: 'nearest' })
  }, [problem])

  const nextId = useRef(0)
  const record = ({ receipt, ...entry }: Omit<Entry, 'id'> & { receipt?: Receipt }) =>
    setLog((all) => [{ ...entry, proof: entry.proof ?? (receipt ? proofOf(receipt) : undefined), id: nextId.current++ }, ...all])
  const nameOf = (address: string) => shopsRef.current.find((s) => s.address === address)?.name ?? shortAddress(address)

  async function refresh() {
    const s = sessionRef.current
    if (!s?.main) return
    try {
      setView(await snapshot(s, shopsRef.current, removedRef.current))
      setUnread(false)
    } catch {
      // Keep what was last read; the next action reads again.
      setUnread(true)
    }
  }

  async function begin(pick: () => Promise<TestPasskey> | TestPasskey | null) {
    setStarting(true)
    setStartError(null)
    try {
      const chosen = await pick()
      if (!chosen) throw new Error('No Veil wallet passkey was found in this browser.')
      const s = await startSession(chosen)
      const made = await makeShops(s)
      sessionRef.current = s
      shopsRef.current = made
      setShops(made)
      setTesting({ passkey: chosen.source, veilPays: s.relay !== null })
    } catch (error: unknown) {
      setStartError(briefly(error))
    } finally {
      setStarting(false)
    }
  }

  /**
   * Runs one action at a time, records what failed, says it beside the button
   * that was pressed too, and reads the network again afterwards. Says whether it went through.
   */
  async function run(
    id: string,
    { who, failed, about }: { who: Entry['who']; failed: string; about?: string },
    action: (s: Session) => Promise<void>,
  ): Promise<boolean> {
    const s = sessionRef.current
    if (!s || busy) return false
    setBusy(id)
    setProblem(null)
    try {
      await action(s)
      return true
    } catch (error: unknown) {
      record({ who, text: `${failed}: ${briefly(error)}`, tone: 'failed', about })
      setProblem({ id, text: briefly(error), noPrf: error instanceof NoPrfError })
      return false
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const createWallet = () =>
    run('wallet', { who: 'You', failed: 'Creating the test wallet failed' }, async (s) => {
      const made = await createMainAccount(s)
      setWallet(made.address)
      record({ who: 'You', text: `Created the test wallet and sent it ${FUND_XLM} test XLM.`, tone: 'done', receipt: made.deploy })
    })

  /** Go on with a test passkey in place of one that has no PRF. The test shops and the funds stay. */
  const anotherPasskey = () =>
    run('another-passkey', { who: 'You', failed: 'Making another passkey failed' }, async (s) => {
      s.passkey = await createTestPasskey()
      setTesting((now) => now && { ...now, passkey: s.passkey.source })
    })

  const grant = (limitXlm: number, shopNames: string[]) =>
    run('grant', { who: 'You', failed: 'Giving the agent its key failed' }, async (s) => {
      const recipients = shopsRef.current.filter(({ name }) => shopNames.includes(name)).map(({ address }) => address)
      const receipt = await grantAgentKey(s, { limitXlm, recipients })
      removedRef.current = false
      setKey({ limitXlm, removed: false })
      record({
        who: 'You',
        text: `Gave the agent a key: up to ${limitXlm} XLM a day, to ${recipients.map(nameOf).join(', ')} only.`,
        tone: 'done',
        receipt,
      })
    })

  const change = (what: 'add' | 'remove', address: string, id: string) =>
    run(id, { who: 'You', failed: `${what === 'add' ? 'Adding' : 'Removing'} ${nameOf(address)} failed` }, async (s) => {
      const receipt = await changeList(s, what, address)
      record({
        who: 'You',
        text: `${what === 'add' ? 'Added' : 'Removed'} ${nameOf(address)} ${what === 'add' ? 'to' : 'from'} the list.`,
        tone: 'done',
        receipt,
      })
    })

  const removeKey = () =>
    run('remove-key', { who: 'You', failed: 'Taking the key away failed' }, async (s) => {
      const receipt = await takeKeyAway(s)
      removedRef.current = true
      setKey((k) => (k ? { ...k, removed: true } : k))
      record({ who: 'You', text: "Took the agent's key away, and its list with it.", tone: 'done', receipt })
    })

  const recordRefusal = ({ refusal, code }: Refused, about: string, payee: string | null) =>
    record({
      who: 'Agent',
      text: refusalText(refusal, payee, key?.limitXlm ?? null),
      tone: 'refused',
      about,
      refused: { code, ...refusingContract(sessionRef.current!, refusal) },
    })

  const recordTry = (tried: AgentTry, did: string, about: string, payee: string | null) =>
    tried.done
      ? record({ who: 'Agent', text: did, tone: 'done', receipt: tried.receipt, about })
      : recordRefusal(tried, about, payee)

  const recordBuy = (shop: Shop, bought: AgentBuy) =>
    bought.done
      ? record({
          who: 'Agent',
          text: `Bought from ${shop.name} over x402 for ${AGENT_PAYMENT_XLM} XLM: “${bought.item}”`,
          tone: 'done',
          about: shop.address,
          ...(bought.hash ? { proof: { hash: bought.hash, feeXlm: bought.feeXlm, byVeil: true, x402: true } } : {}),
        })
      : recordRefusal(bought, shop.address, shop.name)

  const tryShop = (shop: Shop, how: How) => {
    const about = shop.address
    return how === 'x402'
      ? run(`buy:${about}`, { who: 'Agent', failed: `Buying from ${shop.name} failed`, about }, async (s) =>
          recordBuy(shop, await agentBuys(s, shop, window.location.origin)),
        )
      : run(`pay:${about}`, { who: 'Agent', failed: `Paying ${shop.name} failed`, about }, async (s) =>
          recordTry(await agentPays(s, about), `Paid ${shop.name} ${AGENT_PAYMENT_XLM} XLM.`, about, shop.name),
        )
  }

  /** The assistant decides; each purchase it asks for is made here, with the agent's key. */
  const ask = (asked: string) =>
    run('ask', { who: 'Agent', failed: 'The assistant could not finish' }, async (s) => {
      setAnswer({ question: asked })
      setAskedAt(nextId.current)
      record({ who: 'You', text: `Asked the assistant: “${asked}”`, tone: 'done' })
      const buyFor = async (name: string) => {
        const shop = shopsRef.current.find((each) => each.name === name)
        if (!shop) throw new Error(`There is no shop called ${name} on this page.`)
        try {
          const bought = await agentBuys(s, shop, window.location.origin)
          recordBuy(shop, bought)
          return buyOutcome(bought)
        } catch (error: unknown) {
          record({ who: 'Agent', text: `Buying from ${shop.name} failed: ${briefly(error)}`, tone: 'failed', about: shop.address })
          throw error
        } finally {
          await refresh()
        }
      }
      try {
        const reply = await askAssistant(asked, buyFor, { onStep: setStep })
        setAnswer({ question: asked, reply })
      } catch (error: unknown) {
        setAnswer({ question: asked, error: briefly(error) })
        throw error
      } finally {
        setStep(null)
      }
    })

  const selfAdd = (shop: Shop) =>
    run('self-add', { who: 'Agent', failed: 'The try failed', about: OWN_LIST }, async (s) =>
      recordTry(
        await agentAddsToList(s, shop.address),
        `Put ${shop.name} on its own list. This must not happen: report it.`,
        OWN_LIST,
        null,
      ),
    )

  // Amounts read before the last try failed are not what they are now.
  const received = unread ? {} : (view?.received ?? {})
  // Only the agent ever pays these shops: they were opened for this visit. The
  // sum is known once each of them has been read.
  const spent = shops.every(({ address }) => received[address] !== undefined)
    ? Math.round(Object.values(received).reduce((sum, xlm) => sum + xlm, 0) * 1e7) / 1e7
    : null
  const list = view?.list ?? null
  // Veil's facilitator pays from the fee relay's account: this server has both or neither.
  const x402 = testing?.veilPays ?? false
  const incomplete = unread || (view !== null && spent === null)

  return (
    <div className="veil-agent" data-busy={busy !== null || starting} data-tour-hold={busy !== null || starting || undefined}>
      <AgentBar
        wallet={wallet}
        balance={unread ? undefined : view && (view.walletXlm ?? undefined)}
        agentKey={key}
        spent={spent}
        veilPays={testing?.veilPays ?? null}
      />

      <div className="veil-agent-grid">
        {key ? (
          <AgentPanel
            shops={shops}
            list={list}
            received={received}
            unread={unread}
            keyRemoved={key.removed}
            log={log}
            busy={busy}
            step={step}
            x402={x402}
            assistantFirst={x402 && assistantReady !== false}
            onTry={tryShop}
            onSelfAdd={selfAdd}
          >
            <Assistant
              ready={assistantReady}
              x402={x402}
              busy={busy}
              step={step}
              answer={answer}
              examples={examplesFor(log, shops, list)}
              refusals={answer?.reply ? log.filter(({ id, refused }) => refused && id >= askedAt) : []}
              onAsk={ask}
            />
          </AgentPanel>
        ) : (
          <Setup
            hasWalletPasskey={hasWalletPasskey}
            starting={starting}
            startError={startError}
            testing={testing}
            wallet={wallet}
            busy={busy}
            problem={problem}
            onBegin={begin}
            onCreate={createWallet}
            onAnotherPasskey={anotherPasskey}
          />
        )}

        {key ? (
          <AllowPanel
            agentKey={key}
            spent={spent}
            shops={shops}
            list={list}
            unread={incomplete}
            listContract={sessionRef.current?.deployment.recipientAllowlistPolicy ?? ''}
            busy={busy}
            problem={problem}
            onChange={change}
            onTakeAway={removeKey}
            onReadAgain={() => {
              setView(null)
              setUnread(false)
              void refresh()
            }}
          />
        ) : (
          <AllowForm ready={wallet !== null} busy={busy} problem={problem} onGrant={grant} />
        )}

        <ActivityLog log={log} />
      </div>

      <p className="veil-small max-w-[88ch]">
        The shops are throwaway testnet accounts made for this visit. The agent&apos;s key is an ordinary Ed25519 key
        held by this page, so it is limited but not quantum-safe. Veil&apos;s assistant uses a key like this only here,
        on testnet. It sees your request and what each purchase returned, never the key.
      </p>
    </div>
  )
}
