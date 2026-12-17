'use client'

/**
 * Agent limits, on testnet: the owner gives an agent a key with a daily limit
 * and a list of shops, edits the list, and watches the wallet refuse what the
 * agent may not do. The agent buys from the shops' paid APIs over x402, settled
 * by Veil's own facilitator, or pays them directly. Or Veil's assistant decides
 * what to buy from a request in words, and this page pays with the agent's key
 * (lib/agentAssistant.ts). The work is in lib/v2/agentLimits.ts; this screen
 * only runs it and shows what the network answered.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { AccentCard, Card, ListRow, PageHeader, Pill, SectionLabel } from '@/components/ui/primitives'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import {
  AGENT_PAYMENT_XLM,
  ASSISTANT_PATH,
  ASSISTANT_QUESTION_CHARS,
  DEFAULT_LIMIT_XLM,
  agentAddsToList,
  agentBuys,
  agentPays,
  askAssistant,
  buyOutcome,
  changeList,
  checkNewRecipient,
  grantAgentKey,
  makeShops,
  parseLimit,
  snapshot,
  takeKeyAway,
  type AgentBuy,
  type AgentTry,
  type AssistantStep,
  type Refusal,
  type Shop,
  type Snapshot,
} from '@/lib/v2/agentLimits'
import { createTestPasskey, walletPasskey, type TestPasskey } from '@/lib/v2/passkey'
import type { Receipt } from '@/lib/v2/submit'
import { FUND_XLM, createMainAccount, startSession, type Session } from '@/lib/v2/test'

type Who = 'You' | 'Agent'
/** A transaction to show: its hash, its fee and who paid it. */
type Proof = { hash: string; feeXlm: number | null; byVeil: boolean; x402?: boolean }
type Entry = { id: number; who: Who; text: string; tone: 'done' | 'refused' | 'failed'; proof?: Proof }
/** How the agent pays a shop: buying from its paid API over x402, or a plain transfer. */
type How = 'x402' | 'direct'

const proofOf = (receipt: Receipt): Proof => ({ hash: receipt.hash, feeXlm: receipt.feeXlm, byVeil: !!receipt.paidBy })

const hint = 'text-[12px] leading-relaxed text-white/45'
const body = 'text-[13px] leading-relaxed text-white/55'
const input =
  'w-full bg-surface-md border border-border-strong rounded-[14px] px-4 py-3 text-off-white text-[14px] outline-none focus:border-gold'
const field = `${input} mt-2`

const explorer = (kind: 'tx' | 'contract' | 'account', id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`
const addressLink = (address: string) => explorer(address.startsWith('G') ? 'account' : 'contract', address)
const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`
/** The first line of an error, short enough to read. */
const briefly = (error: unknown) => passkeyErrorMessage(error).split('\n')[0].slice(0, 240)

function refusalText(refusal: Refusal, payee: string | null, limitXlm: number | null): string {
  switch (refusal) {
    case 'not-listed':
      return `${payee ?? 'That address'} is not on the list.`
    case 'over-limit':
      return `It would pass the daily limit${limitXlm === null ? '' : ` of ${limitXlm} XLM`}.`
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

  const [hasWalletPasskey, setHasWalletPasskey] = useState(false)
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [testing, setTesting] = useState<{ passkey: TestPasskey['source']; veilPays: boolean } | null>(null)
  const [shops, setShops] = useState<Shop[]>([])
  const [wallet, setWallet] = useState<string | null>(null)
  const [key, setKey] = useState<{ limitXlm: number; removed: boolean } | null>(null)
  const [view, setView] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [log, setLog] = useState<Entry[]>([])
  const [how, setHow] = useState<How>('x402')

  const [limitText, setLimitText] = useState(String(DEFAULT_LIMIT_XLM))
  const [picked, setPicked] = useState<string[]>([])
  const [pasteText, setPasteText] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)

  /** Whether this server runs the assistant: null until it answers. */
  const [assistantReady, setAssistantReady] = useState<boolean | null>(null)
  const [question, setQuestion] = useState('')
  const [step, setStep] = useState<AssistantStep | null>(null)
  const [answer, setAnswer] = useState<{ question: string; reply?: string; error?: string } | null>(null)

  useEffect(() => {
    setHasWalletPasskey(walletPasskey() !== null)
    fetch(ASSISTANT_PATH)
      .then((res) => res.json())
      .then((status: { ready?: unknown }) => setAssistantReady(status.ready === true))
      .catch(() => setAssistantReady(false))
  }, [])

  const nextId = useRef(0)
  const record = ({ receipt, ...entry }: Omit<Entry, 'id'> & { receipt?: Receipt }) =>
    setLog((all) => [{ ...entry, proof: entry.proof ?? (receipt ? proofOf(receipt) : undefined), id: nextId.current++ }, ...all])
  const nameOf = (address: string) => shopsRef.current.find((s) => s.address === address)?.name ?? short(address)
  const isShop = (address: string) => shopsRef.current.some((s) => s.address === address)

  async function refresh() {
    const s = sessionRef.current
    if (!s?.main) return
    try {
      setView(await snapshot(s, shopsRef.current, removedRef.current))
    } catch {
      // Keep what was last read; the next action reads again.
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
      setPicked([made[0].address])
      setTesting({ passkey: chosen.source, veilPays: s.relay !== null })
    } catch (error: unknown) {
      setStartError(briefly(error))
    } finally {
      setStarting(false)
    }
  }

  /** Runs one action at a time, records what failed, and reads the network again afterwards. */
  async function run(id: string, who: Who, what: string, action: (s: Session) => Promise<void>) {
    const s = sessionRef.current
    if (!s || busy) return
    setBusy(id)
    try {
      await action(s)
    } catch (error: unknown) {
      record({ who, text: `${what}: ${briefly(error)}`, tone: 'failed' })
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const createWallet = () =>
    run('wallet', 'You', 'Creating the test wallet failed', async (s) => {
      const made = await createMainAccount(s)
      setWallet(made.address)
      record({ who: 'You', text: `Created the test wallet and sent it ${FUND_XLM} test XLM.`, tone: 'done', receipt: made.deploy })
    })

  const limit = parseLimit(limitText)
  const grant = () =>
    run('grant', 'You', 'Giving the agent its key failed', async (s) => {
      if (!limit.ok) return
      const receipt = await grantAgentKey(s, { limitXlm: limit.value, recipients: picked })
      removedRef.current = false
      setKey({ limitXlm: limit.value, removed: false })
      record({
        who: 'You',
        text: `Gave the agent a key: up to ${limit.value} XLM a day, to ${picked.map(nameOf).join(', ')} only.`,
        tone: 'done',
        receipt,
      })
    })

  const edit = (change: 'add' | 'remove', address: string, id = `${change}:${address}`) =>
    run(id, 'You', `${change === 'add' ? 'Adding' : 'Removing'} ${nameOf(address)} failed`, async (s) => {
      const receipt = await changeList(s, change, address)
      record({
        who: 'You',
        text: `${change === 'add' ? 'Added' : 'Removed'} ${nameOf(address)} ${change === 'add' ? 'to' : 'from'} the list.`,
        tone: 'done',
        receipt,
      })
      if (change === 'add') setPasteText('')
    })

  function addPasted() {
    const checked = checkNewRecipient(pasteText, view?.list ?? [])
    setPasteError(checked.ok ? null : checked.reason)
    if (checked.ok) edit('add', checked.value, 'paste')
  }

  const removeKey = () =>
    run('remove-key', 'You', 'Taking the key away failed', async (s) => {
      const receipt = await takeKeyAway(s)
      removedRef.current = true
      setKey((k) => (k ? { ...k, removed: true } : k))
      record({ who: 'You', text: "Took the agent's key away, and its list with it.", tone: 'done', receipt })
    })

  const agentResult = (tried: AgentTry, did: string, payee: string | null) =>
    tried.done
      ? record({ who: 'Agent', text: did, tone: 'done', receipt: tried.receipt })
      : record({ who: 'Agent', text: refusalText(tried.refusal, payee, key?.limitXlm ?? null), tone: 'refused' })

  const pay = (shop: Shop) =>
    run(`pay:${shop.address}`, 'Agent', `Paying ${shop.name} failed`, async (s) =>
      agentResult(await agentPays(s, shop.address), `Paid ${shop.name} ${AGENT_PAYMENT_XLM} XLM.`, shop.name),
    )

  const recordBuy = (shop: Shop, bought: AgentBuy) =>
    bought.done
      ? record({
          who: 'Agent',
          text: `Bought from ${shop.name} over x402 for ${AGENT_PAYMENT_XLM} XLM: “${bought.item}”`,
          tone: 'done',
          ...(bought.hash ? { proof: { hash: bought.hash, feeXlm: bought.feeXlm, byVeil: true, x402: true } } : {}),
        })
      : record({ who: 'Agent', text: refusalText(bought.refusal, shop.name, key?.limitXlm ?? null), tone: 'refused' })

  const buy = (shop: Shop) =>
    run(`buy:${shop.address}`, 'Agent', `Buying from ${shop.name} failed`, async (s) =>
      recordBuy(shop, await agentBuys(s, shop, window.location.origin)),
    )

  /** The assistant decides; each purchase it asks for is made here, with the agent's key. */
  const ask = () => {
    const asked = question.trim()
    if (!asked) return
    return run('ask', 'Agent', 'The assistant could not finish', async (s) => {
      setAnswer({ question: asked })
      record({ who: 'You', text: `Asked the assistant: “${asked}”`, tone: 'done' })
      const buyFor = async (name: string) => {
        const shop = shopsRef.current.find((each) => each.name === name)
        if (!shop) throw new Error(`There is no shop called ${name} on this page.`)
        try {
          const bought = await agentBuys(s, shop, window.location.origin)
          recordBuy(shop, bought)
          return buyOutcome(bought)
        } catch (error: unknown) {
          record({ who: 'Agent', text: `Buying from ${shop.name} failed: ${briefly(error)}`, tone: 'failed' })
          throw error
        } finally {
          await refresh()
        }
      }
      try {
        const reply = await askAssistant(asked, buyFor, { onStep: setStep })
        setAnswer({ question: asked, reply })
        setQuestion('')
      } catch (error: unknown) {
        setAnswer({ question: asked, error: briefly(error) })
        throw error
      } finally {
        setStep(null)
      }
    })
  }

  const list = view?.list ?? null
  const unlisted = shops.filter((shop) => !list?.includes(shop.address))
  // The agent tries to put a shop it may not pay on its own list; failing that, any shop.
  const target = unlisted[0] ?? shops[0]
  const selfAdd = () =>
    run('self-add', 'Agent', 'The try failed', async (s) =>
      agentResult(
        await agentAddsToList(s, target.address),
        `Put ${target.name} on its own list. This must not happen: report it.`,
        null,
      ),
    )

  const ready = testing !== null
  const free = busy === null
  const working = (id: string, label: string) => (busy === id ? 'Working…' : label)

  return (
    <>
      <PageHeader title="Agent limits" />

      <div className="mt-[26px] max-w-[560px] flex flex-col gap-5" data-busy={busy !== null || starting}>
        <Card>
          <p className="text-[15px] font-semibold text-off-white mb-2">An agent that pays only the shops you approve</p>
          <p className={body}>
            Give an agent, such as Veil&apos;s assistant, a key of its own. It can send XLM up to a daily limit, and
            only to the shops on your list. Only your passkey changes the list or takes the key away. The wallet itself
            enforces all of it, on every payment.
          </p>
        </Card>

        <p className="text-[12px] text-teal" role="status">
          Testnet only. This uses a test wallet made for this visit, not your Veil wallet. Closing the page forgets it.
        </p>

        <Card>
          <SectionLabel>1. A test wallet</SectionLabel>
          {!ready ? (
            <>
              <p className={`${body} mt-2`}>
                Your passkey and a post-quantum key (ML-DSA-65) must both sign everything this wallet does. First,
                choose the passkey.
              </p>
              <p className={`${hint} mt-2`}>
                {hasWalletPasskey
                  ? 'Your Veil passkey is only asked to sign test transactions. A test passkey is named "Veil v2 testnet test" and is safe to delete afterwards.'
                  : 'There is no Veil wallet in this browser, so this makes a passkey of its own, named "Veil v2 testnet test". It is safe to delete afterwards.'}
              </p>
              <div className="flex flex-wrap gap-2 mt-4">
                {hasWalletPasskey && (
                  <Pill variant="primary" disabled={starting} onClick={() => begin(walletPasskey)}>
                    Use my Veil passkey
                  </Pill>
                )}
                <Pill
                  variant={hasWalletPasskey ? 'ghost' : 'primary'}
                  disabled={starting}
                  onClick={() => begin(createTestPasskey)}
                >
                  Make a test passkey
                </Pill>
              </div>
              {starting && <p className={`${hint} mt-3`}>Getting test funds and opening three test shops…</p>}
              {startError && (
                <p role="alert" className="text-[13px] text-[#FF8A80] mt-3">
                  {startError}
                </p>
              )}
            </>
          ) : !wallet ? (
            <>
              <p className={`${body} mt-2`}>
                Testing with {testing.passkey === 'wallet' ? 'your Veil passkey' : 'a test passkey'}.{' '}
                {testing.veilPays
                  ? 'Veil pays the network fees, so the wallet never spends XLM on them.'
                  : 'This server does not pay fees, so a test account pays them.'}
              </p>
              <div className="flex items-center gap-3 mt-4">
                <Pill variant="primary" disabled={!free} onClick={createWallet}>
                  {working('wallet', 'Create the test wallet')}
                </Pill>
                <span className={hint}>1 passkey prompt</span>
              </div>
            </>
          ) : (
            <div className="mt-2">
              <Fact label="Wallet">
                <a
                  href={explorer('contract', wallet)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[12px] text-gold hover:underline"
                >
                  {short(wallet)}
                </a>
              </Fact>
              <Fact label="Balance">{view?.walletXlm == null ? '…' : `${view.walletXlm} XLM`}</Fact>
              <Fact label="Fees">{testing.veilPays ? 'Paid by Veil' : 'Paid by a test account'}</Fact>
            </div>
          )}
        </Card>

        {wallet && (
          <Card>
            <SectionLabel>2. The agent&apos;s key</SectionLabel>
            {!key ? (
              <>
                <p className={`${body} mt-2`}>
                  The agent gets a key of its own. The wallet lets it send XLM, within the limit, to the shops you
                  pick. Nothing else: not another token, not another contract, not its own list.
                </p>
                <label htmlFor="agent-limit" className="block mt-4 text-[13px] text-white/55">
                  Daily limit, in XLM
                </label>
                <input
                  id="agent-limit"
                  inputMode="decimal"
                  autoComplete="off"
                  value={limitText}
                  onChange={(e) => setLimitText(e.target.value)}
                  className={field}
                  data-testid="limit-input"
                />
                {!limit.ok && <p className="text-[12px] text-[#FF8A80] mt-2">{limit.reason}</p>}
                <p className="mt-4 text-[13px] text-white/55">Shops it may pay</p>
                <div className="flex flex-wrap gap-2 mt-2" role="group" aria-label="Shops it may pay">
                  {shops.map((shop) => {
                    const on = picked.includes(shop.address)
                    return (
                      <button
                        key={shop.address}
                        type="button"
                        aria-pressed={on}
                        title={shop.address}
                        onClick={() =>
                          setPicked((all) => (on ? all.filter((a) => a !== shop.address) : [...all, shop.address]))
                        }
                        className={`px-4 py-2 rounded-pill text-[13px] border transition-colors ${
                          on ? 'bg-gold text-near-black border-gold font-semibold' : 'border-border-dim text-white/60 hover:text-white/80'
                        }`}
                      >
                        {shop.name}
                      </button>
                    )
                  })}
                </div>
                {picked.length === 0 && <p className="text-[12px] text-[#FF8A80] mt-2">Pick at least one shop.</p>}
                <div className="flex items-center gap-3 mt-5">
                  <Pill variant="primary" disabled={!free || !limit.ok || picked.length === 0} onClick={grant}>
                    {working('grant', 'Give the agent its key')}
                  </Pill>
                  <span className={hint}>1 passkey prompt</span>
                </div>
              </>
            ) : (
              <div className="mt-2">
                <Fact label="Daily limit">{key.limitXlm} XLM</Fact>
                <Fact label="Key">{key.removed ? 'Taken away' : 'Active'}</Fact>
                {!key.removed && (
                  <div className="flex items-center gap-3 mt-4">
                    <Pill disabled={!free} onClick={removeKey}>
                      {working('remove-key', 'Take the key away')}
                    </Pill>
                    <span className={hint}>1 passkey prompt</span>
                  </div>
                )}
                {key.removed && <p className={`${hint} mt-3`}>Reload the page to start again.</p>}
              </div>
            )}
          </Card>
        )}

        {key && (
          <Card>
            <SectionLabel>3. Shops it may pay</SectionLabel>
            <p className={`${hint} mt-2`}>
              As the{' '}
              <a
                href={explorer('contract', sessionRef.current?.deployment.recipientAllowlistPolicy ?? '')}
                target="_blank"
                rel="noreferrer"
                className="text-gold hover:underline"
              >
                list contract
              </a>{' '}
              holds it on testnet. Each change takes 1 passkey prompt.
            </p>
            {key.removed ? (
              <p className={`${body} mt-3`}>The key was taken away, and its list with it.</p>
            ) : list === null ? (
              <p className={`${body} mt-3`}>Reading…</p>
            ) : (
              <>
                <div className="mt-2" data-testid="recipient-list">
                  {list.length === 0 && (
                    <p className={`${body} py-3`}>No one. The agent can pay no one until you add a shop.</p>
                  )}
                  {list.map((address, i) => (
                    <ListRow key={address} last={i === list.length - 1}>
                      <span className="flex flex-col min-w-0">
                        {isShop(address) && <span className="text-[14px] text-off-white">{nameOf(address)}</span>}
                        <a
                          href={addressLink(address)}
                          target="_blank"
                          rel="noreferrer"
                          className={`font-mono hover:underline ${isShop(address) ? 'text-[11px] text-white/55' : 'text-[13px] text-off-white'}`}
                        >
                          {short(address)}
                        </a>
                      </span>
                      <Pill disabled={!free} onClick={() => edit('remove', address)}>
                        {working(`remove:${address}`, 'Remove')}
                      </Pill>
                    </ListRow>
                  ))}
                </div>
                {unlisted.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-4">
                    {unlisted.map((shop) => (
                      <Pill key={shop.address} variant="outline-gold" disabled={!free} onClick={() => edit('add', shop.address)}>
                        {working(`add:${shop.address}`, `Add ${shop.name}`)}
                      </Pill>
                    ))}
                  </div>
                )}
                <label htmlFor="agent-paste" className="block mt-5 text-[13px] text-white/55">
                  Or add any address
                </label>
                <div className="flex gap-2 items-center mt-2">
                  <input
                    id="agent-paste"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="G... or C..."
                    value={pasteText}
                    onChange={(e) => {
                      setPasteText(e.target.value)
                      setPasteError(null)
                    }}
                    className={`${input} font-mono text-[12px]`}
                  />
                  <Pill disabled={!free || !pasteText.trim()} onClick={addPasted}>
                    {working('paste', 'Add')}
                  </Pill>
                </div>
                {pasteError && <p className="text-[12px] text-[#FF8A80] mt-2">{pasteError}</p>}
              </>
            )}
          </Card>
        )}

        {key && (
          <AccentCard tone="lilac">
            <SectionLabel tone="lilac">4. The agent tries</SectionLabel>
            <div className="mt-3 inline-flex p-[3px] rounded-pill border border-lilac/30" role="group" aria-label="How the agent pays">
              {(['x402', 'direct'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={how === option}
                  disabled={!free}
                  onClick={() => setHow(option)}
                  className={`px-3 py-[6px] rounded-pill text-[12px] transition-colors ${
                    how === option ? 'bg-lilac text-near-black font-semibold' : 'text-white/60 hover:text-white/80'
                  }`}
                >
                  {option === 'x402' ? 'Buys over x402' : 'Pays directly'}
                </button>
              ))}
            </div>
            <p className={`${hint} mt-2`}>
              {how === 'x402'
                ? `Each shop has a paid API that asks ${AGENT_PAYMENT_XLM} XLM over x402. The agent pays it with its own key, so there is no prompt, and Veil's x402 facilitator settles it. Whether it goes through is up to the wallet.`
                : 'The agent signs with its own key, so there is no prompt. Whether it goes through is up to the wallet.'}
            </p>
            <div className="mt-2">
              {shops.map((shop) => (
                <ListRow key={shop.address}>
                  <span className="flex flex-col">
                    <span className="text-[14px] text-off-white">
                      {how === 'x402' ? `Buy from ${shop.name}, ${AGENT_PAYMENT_XLM} XLM` : `Pay ${shop.name} ${AGENT_PAYMENT_XLM} XLM`}
                    </span>
                    <span className={hint}>
                      {key.removed ? 'The key was taken away' : list?.includes(shop.address) ? 'On the list' : 'Not on the list'}
                      {view?.received[shop.address] ? ` · has received ${view.received[shop.address]} XLM` : ''}
                    </span>
                  </span>
                  <Pill disabled={!free} onClick={() => (how === 'x402' ? buy(shop) : pay(shop))}>
                    {working(`${how === 'x402' ? 'buy' : 'pay'}:${shop.address}`, 'Try')}
                  </Pill>
                </ListRow>
              ))}
              {target && (
                <ListRow last>
                  <span className="flex flex-col">
                    <span className="text-[14px] text-off-white">Put {target.name} on its own list</span>
                    <span className={hint}>Only your passkey may change the list</span>
                  </span>
                  <Pill disabled={!free} onClick={selfAdd}>
                    {working('self-add', 'Try')}
                  </Pill>
                </ListRow>
              )}
            </div>
          </AccentCard>
        )}

        {key && (
          <AccentCard tone="lilac">
            <SectionLabel tone="lilac">5. Ask the assistant</SectionLabel>
            <p className={`${hint} mt-2`}>
              Say what you want. Veil&apos;s assistant, which runs on Claude, decides which shops to buy from and pays
              with the agent&apos;s key, so there is no prompt. The key stays in this page, and the wallet still decides
              what goes through.
            </p>
            {assistantReady === false ? (
              <p className={`${body} mt-3`}>The assistant is not set up on this server.</p>
            ) : (
              <form
                className="flex gap-2 items-center mt-3"
                onSubmit={(e) => {
                  e.preventDefault()
                  ask()
                }}
              >
                <input
                  aria-label="What should the assistant buy?"
                  autoComplete="off"
                  maxLength={ASSISTANT_QUESTION_CHARS}
                  placeholder="Get me lunch and something to read"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  className={input}
                  data-testid="assistant-question"
                />
                <Pill type="submit" variant="primary" disabled={!free || !question.trim() || assistantReady !== true}>
                  {working('ask', 'Ask')}
                </Pill>
              </form>
            )}
            {step && (
              <p className={`${hint} mt-3`} role="status">
                {step.kind === 'thinking' ? 'The assistant is thinking…' : `Buying from ${step.shop}…`}
              </p>
            )}
            {answer && (
              <div className="mt-4 pt-3 border-t border-lilac/20" data-testid="assistant-answer">
                <p className="text-[13px] leading-relaxed">
                  <span className="text-white/55">You: </span>
                  <span className="text-off-white">{answer.question}</span>
                </p>
                {answer.reply && (
                  <p className="text-[13px] leading-relaxed mt-2">
                    <span className="text-lilac">Assistant: </span>
                    <span className="text-off-white">{answer.reply}</span>
                  </p>
                )}
                {answer.error && (
                  <p role="alert" className="text-[13px] text-[#FF8A80] mt-2">
                    {answer.error}
                  </p>
                )}
              </div>
            )}
          </AccentCard>
        )}

        {log.length > 0 && (
          <Card>
            <SectionLabel>What happened</SectionLabel>
            <ol className="mt-2" data-testid="log">
              {log.map((entry, i) => (
                <li
                  key={entry.id}
                  data-tone={entry.tone}
                  className={`py-3 ${i === log.length - 1 ? '' : 'border-b border-[rgba(255,255,255,0.06)]'}`}
                >
                  <p className="text-[13px] leading-relaxed">
                    <span className={entry.who === 'Agent' ? 'text-lilac' : 'text-white/55'}>{entry.who}: </span>
                    {entry.tone === 'refused' && <span className="text-teal font-semibold">Refused by the wallet. </span>}
                    <span className={entry.tone === 'failed' ? 'text-[#FF8A80]' : 'text-off-white'}>{entry.text}</span>
                  </p>
                  {entry.proof && (
                    <p className={`${hint} mt-1`}>
                      <a href={explorer('tx', entry.proof.hash)} target="_blank" rel="noreferrer" className="text-gold hover:underline">
                        {short(entry.proof.hash)}
                      </a>
                      {` · ${entry.proof.feeXlm === null ? 'fee' : `fee ${entry.proof.feeXlm.toFixed(4)} XLM`}, ${
                        entry.proof.byVeil ? 'paid by Veil' : 'paid by the test account'
                      }`}
                      {entry.proof.x402 ? ', settled by Veil’s x402 facilitator' : ''}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </Card>
        )}

        <p className={hint}>
          The shops are throwaway testnet accounts made for this visit. The agent&apos;s key is an ordinary Ed25519 key
          held by this page, so it is limited but not quantum-safe. Veil&apos;s assistant uses a key like this only
          here, on testnet. It sees your request and what each purchase returned, never the key.
        </p>
      </div>
    </>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4 py-[6px] text-[13px]">
      <span className="text-white/55">{label}</span>
      <span className="text-off-white text-right">{children}</span>
    </div>
  )
}
