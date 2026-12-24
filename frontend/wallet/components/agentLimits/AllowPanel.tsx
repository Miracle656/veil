'use client'

/**
 * The owner's side of Agent limits. Before the agent has a key: the limit and
 * the shops it will get. After: the list as the contract holds it, to change
 * or to take away.
 */
import { Check } from 'lucide-react'
import { useState } from 'react'

import { shortAddress } from '@/components/defi/screen'
import { PendingRows } from '@/components/ui/primitives'
import {
  DEFAULT_LIMIT_XLM,
  SHOP_NAMES,
  checkNewRecipient,
  parseLimit,
  type Shop,
} from '@/lib/v2/agentLimits'

import type { AgentKey } from './AgentBar'
import { Act, ShopIcon, WentWrong, onTestnet, type Problem } from './ui'

export function AllowForm({
  ready,
  busy,
  problem,
  onGrant,
}: {
  /** There is a test wallet to give the key to. */
  ready: boolean
  busy: string | null
  /** What went wrong with the last button pressed. */
  problem: Problem | null
  onGrant: (limitXlm: number, shopNames: string[]) => void
}) {
  const [limitText, setLimitText] = useState(String(DEFAULT_LIMIT_XLM))
  const [picked, setPicked] = useState<readonly string[]>(SHOP_NAMES.slice(0, 1))
  const limit = parseLimit(limitText)

  return (
    <section aria-label="What you allow" data-area="allow" className={`veil-form ${ready ? 'on-lilac' : 'bg-card'}`}>
      <h2 className="veil-h2">What you allow</h2>

      <div data-tour="agent-limit">
        <div className="veil-form__line">
          <label htmlFor="agent-limit">Daily limit</label>
        </div>
        <div className="veil-form__amount">
          <input
            id="agent-limit"
            inputMode="decimal"
            autoComplete="off"
            value={limitText}
            onChange={(e) => setLimitText(e.target.value)}
            className="veil-amount"
            data-testid="limit-input"
          />
          <span>XLM</span>
        </div>
        {!limit.ok && <p className="veil-error mt-3">{limit.reason}</p>}
      </div>

      <div data-tour="agent-shops">
        <p className="veil-form__line">Shops it may pay</p>
        <div className="veil-ticks" role="group" aria-label="Shops it may pay">
          {SHOP_NAMES.map((name) => {
            const on = picked.includes(name)
            return (
              <button
                key={name}
                type="button"
                aria-pressed={on}
                onClick={() => setPicked((all) => (on ? all.filter((n) => n !== name) : [...all, name]))}
              >
                <ShopIcon name={name} />
                <span>{name}</span>
                <span className="veil-tick">{on && <Check size={16} strokeWidth={3} aria-hidden="true" />}</span>
              </button>
            )
          })}
        </div>
        {picked.length === 0 && <p className="veil-error mt-3">Pick at least one shop.</p>}
      </div>

      <div className="veil-form__go" data-tour="agent-give">
        <Act
          id="grant"
          busy={busy}
          variant="primary"
          disabled={!ready || !limit.ok || picked.length === 0}
          onClick={() => limit.ok && onGrant(limit.value, [...picked])}
          className="w-full !min-h-[52px] !text-base"
        >
          Give the agent its key
        </Act>
        <WentWrong problem={problem} at="grant" />
        <p className="veil-hint text-center">{ready ? '1 passkey prompt' : 'Make the test wallet first.'}</p>
      </div>
    </section>
  )
}

export function AllowPanel({
  agentKey,
  spent,
  shops,
  list,
  unread,
  listContract,
  busy,
  problem,
  onChange,
  onTakeAway,
  onReadAgain,
}: {
  agentKey: AgentKey
  /** What the agent has spent, in XLM: null when it is not known. */
  spent: number | null
  shops: Shop[]
  /** The addresses on the list, as the contract holds it. Null while it is read. */
  list: string[] | null
  /** The last try to read the list and what was spent failed, or got only part of it. */
  unread: boolean
  listContract: string
  busy: string | null
  /** What went wrong with the last button pressed. */
  problem: Problem | null
  /** Says whether the change went through. */
  onChange: (change: 'add' | 'remove', address: string, id: string) => Promise<boolean>
  onTakeAway: () => void
  onReadAgain: () => void
}) {
  const [pasted, setPasted] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  const nameOf = (address: string) => shops.find((shop) => shop.address === address)?.name

  async function addPasted() {
    const checked = checkNewRecipient(pasted, list ?? [])
    setPasteError(checked.ok ? null : checked.reason)
    if (checked.ok && (await onChange('add', checked.value, 'paste'))) setPasted('')
  }

  if (agentKey.removed) {
    return (
      <section aria-label="What you allow" data-area="allow" className="veil-form bg-card">
        <h2 className="veil-h2">What you allow</h2>
        <p className="veil-text">
          Nothing. You took the agent&apos;s key away, and its list went with it. Anything it tries now is refused.
        </p>
        <p className="veil-small">Reload the page to start again.</p>
      </section>
    )
  }

  return (
    <section aria-label="What you allow" data-area="allow" className="veil-form bg-card">
      <h2 className="veil-h2">What you allow</h2>

      <div data-tour="agent-limit">
        <p className="veil-form__line">
          <span>Daily limit</span>
          <span>
            {spent === null ? '—' : spent} of {agentKey.limitXlm} XLM spent
          </span>
        </p>
        <span className="veil-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, ((spent ?? 0) / agentKey.limitXlm) * 100)}%` }} />
        </span>
      </div>

      <div data-tour="agent-list">
        <p className="veil-form__line">
          <span>Shops it may pay</span>
          <a href={onTestnet('contract', listContract)} target="_blank" rel="noreferrer" className="veil-inline">
            List contract ↗
          </a>
        </p>

        {unread && (
          <p className="veil-unread" role="status">
            {list === null ? 'The list could not be read.' : 'This could not all be read just now, so it may be out of date.'}
            <button type="button" onClick={onReadAgain} className="veil-inline">
              Try again
            </button>
          </p>
        )}
        {list === null ? (
          !unread && <PendingRows count={3} className="is-dense" />
        ) : (
          <>
            <ul className="veil-payees" data-testid="recipient-list">
              {list.length === 0 && <li className="text-muted">No one, until you add a shop.</li>}
              {list.map((address) => {
                const name = nameOf(address)
                return (
                  <li key={address} data-address={address}>
                    <ShopIcon name={name ?? ''} />
                    <span>
                      <strong>{name ?? 'An address you added'}</strong>
                      <a
                        href={onTestnet(address.startsWith('G') ? 'account' : 'contract', address)}
                        target="_blank"
                        rel="noreferrer"
                        className="veil-mono"
                      >
                        {shortAddress(address)}
                      </a>
                    </span>
                    <Act
                      id={`remove:${address}`}
                      busy={busy}
                      label={`Remove ${name ?? shortAddress(address)}`}
                      onClick={() => void onChange('remove', address, `remove:${address}`)}
                    >
                      Remove
                    </Act>
                  </li>
                )
              })}
            </ul>
            <ul className="veil-payees is-off">
              {shops
                .filter(({ address }) => !list.includes(address))
                .map(({ name, address }) => (
                  <li key={address}>
                    <ShopIcon name={name} />
                    <span>
                      <strong>{name}</strong>
                      <span>Not on the list</span>
                    </span>
                    <Act id={`add:${address}`} busy={busy} label={`Add ${name}`} onClick={() => void onChange('add', address, `add:${address}`)}>
                      Add
                    </Act>
                  </li>
                ))}
            </ul>
          </>
        )}
        <WentWrong problem={problem} at={['add:', 'remove:']} />
      </div>

      {list !== null && (
        <div>
          <label htmlFor="agent-paste" className="veil-label">
            Or any other address
          </label>
          <div className="flex gap-2 items-center">
            <input
              id="agent-paste"
              autoComplete="off"
              spellCheck={false}
              placeholder="G… or C…"
              value={pasted}
              onChange={(e) => {
                setPasted(e.target.value)
                setPasteError(null)
              }}
              className="input-field mono min-w-0"
            />
            <Act id="paste" busy={busy} label="Add this address" disabled={!pasted.trim()} onClick={addPasted}>
              Add
            </Act>
          </div>
          {pasteError && <p className="veil-error mt-3">{pasteError}</p>}
          <WentWrong problem={problem} at="paste" />
        </div>
      )}

      <div className="veil-form__part" data-tour="agent-take">
        <Act id="remove-key" busy={busy} onClick={onTakeAway}>
          Take the key away
        </Act>
        <WentWrong problem={problem} at="remove-key" />
        <p className="veil-hint !mt-0">Each change takes 1 passkey prompt.</p>
      </div>
    </section>
  )
}
