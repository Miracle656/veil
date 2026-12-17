'use client'

/**
 * The owner's side of Agent limits. Before the agent has a key: the limit and
 * the shops it will get. After: the list as the contract holds it, to change
 * or to take away.
 */
import { Check } from 'lucide-react'
import { useState } from 'react'

import { explorer, panel, shortAddress, tabularNums } from '@/components/defi/screen'
import { PendingRows } from '@/components/ui/primitives'
import {
  DEFAULT_LIMIT_XLM,
  SHOP_NAMES,
  checkNewRecipient,
  parseLimit,
  type Shop,
} from '@/lib/v2/agentLimits'

import type { AgentKey } from './AgentBar'
import { Act, ShopIcon, errorText, field, heading, hint } from './ui'

const label = 'block text-[13px] text-white/55'
/** Room for a thumb, at the panel's size. */
const small = '!px-3.5 !py-2 !text-[12px]'

export function AllowForm({
  ready,
  busy,
  onGrant,
}: {
  /** There is a test wallet to give the key to. */
  ready: boolean
  busy: string | null
  onGrant: (limitXlm: number, shopNames: string[]) => void
}) {
  const [limitText, setLimitText] = useState(String(DEFAULT_LIMIT_XLM))
  const [picked, setPicked] = useState<readonly string[]>(SHOP_NAMES.slice(0, 1))
  const limit = parseLimit(limitText)

  return (
    <section aria-label="What you allow" data-area="allow" data-ready={ready} className={`${panel} veil-agent-allow p-5`}>
      <h2 className={heading}>What you allow</h2>

      <label htmlFor="agent-limit" className={`${label} mt-4`}>
        Daily limit
      </label>
      <div className="relative mt-2">
        <input
          id="agent-limit"
          inputMode="decimal"
          autoComplete="off"
          value={limitText}
          onChange={(e) => setLimitText(e.target.value)}
          className={`${field} pr-14 ${tabularNums}`}
          data-testid="limit-input"
        />
        <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[12px] text-white/45">XLM</span>
      </div>
      {!limit.ok && <p className={`${errorText} mt-2`}>{limit.reason}</p>}

      <p className={`${label} mt-5`}>Shops it may pay</p>
      <div className="flex flex-col gap-1.5 mt-2" role="group" aria-label="Shops it may pay">
        {SHOP_NAMES.map((name) => {
          const on = picked.includes(name)
          return (
            <button
              key={name}
              type="button"
              aria-pressed={on}
              onClick={() => setPicked((all) => (on ? all.filter((n) => n !== name) : [...all, name]))}
              className="veil-agent-pick"
            >
              <ShopIcon name={name} size={17} />
              <span className="flex-1 text-left">{name}</span>
              <span className="veil-agent-pick__box">{on && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
            </button>
          )
        })}
      </div>
      {picked.length === 0 && <p className={`${errorText} mt-2`}>Pick at least one shop.</p>}

      <Act
        id="grant"
        busy={busy}
        variant="primary"
        disabled={!ready || !limit.ok || picked.length === 0}
        onClick={() => limit.ok && onGrant(limit.value, [...picked])}
        className="w-full mt-5 !py-3"
      >
        Give the agent its key
      </Act>
      <p className={`${hint} mt-2 text-center`}>{ready ? '1 passkey prompt' : 'Make the test wallet first.'}</p>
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
      <section aria-label="What you allow" data-area="allow" className={`${panel} p-5`}>
        <h2 className={heading}>What you allow</h2>
        <p className="mt-3 text-[13px] leading-relaxed text-white/60">
          Nothing. You took the agent&apos;s key away, and its list went with it. Anything it tries now is refused.
        </p>
        <p className={`${hint} mt-3`}>Reload the page to start again.</p>
      </section>
    )
  }

  return (
    <section aria-label="What you allow" data-area="allow" className={`${panel} p-5`}>
      <h2 className={heading}>What you allow</h2>

      <div className="mt-4">
        <p className="flex items-baseline justify-between gap-3 text-[13px]">
          <span className="text-white/55">Daily limit</span>
          <span className={`text-off-white ${tabularNums}`}>
            {spent === null ? '—' : spent} of {agentKey.limitXlm} XLM spent
          </span>
        </p>
        <span className="veil-agent-meter" aria-hidden="true">
          <span style={{ width: `${Math.min(100, ((spent ?? 0) / agentKey.limitXlm) * 100)}%` }} />
        </span>
      </div>

      <p className="mt-5 flex items-baseline justify-between gap-3 text-[13px]">
        <span className="text-white/55">Shops it may pay</span>
        <a href={explorer('contract', listContract)} target="_blank" rel="noreferrer" className="text-[12px] text-gold hover:underline">
          List contract ↗
        </a>
      </p>

      {unread && (
        <p className="flex items-center justify-between gap-3 py-4 text-[13px] text-white/60" role="status">
          {list === null ? 'The list could not be read.' : 'This could not all be read just now, so it may be out of date.'}
          <button type="button" onClick={onReadAgain} className="shrink-0 py-2 text-gold hover:underline">
            Try again
          </button>
        </p>
      )}
      {list === null ? (
        !unread && <PendingRows count={3} className="is-dense" />
      ) : (
        <>
          <ul className="mt-1" data-testid="recipient-list">
            {list.length === 0 && (
              <li className="py-3 text-[13px] text-white/60">No one, until you add a shop.</li>
            )}
            {list.map((address) => {
              const name = nameOf(address)
              return (
                <li key={address} className="veil-agent-payee" data-address={address}>
                  <ShopIcon name={name ?? ''} size={17} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px] text-off-white">{name ?? 'An address you added'}</span>
                    <a
                      href={explorer(address.startsWith('G') ? 'account' : 'contract', address)}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-[11px] text-white/45 hover:text-gold"
                    >
                      {shortAddress(address)}
                    </a>
                  </span>
                  <Act
                    id={`remove:${address}`}
                    busy={busy}
                    label={`Remove ${name ?? shortAddress(address)}`}
                    onClick={() => void onChange('remove', address, `remove:${address}`)}
                    className={small}
                  >
                    Remove
                  </Act>
                </li>
              )
            })}
          </ul>
          <ul>
            {shops
              .filter(({ address }) => !list.includes(address))
              .map(({ name, address }) => (
                <li key={address} className="veil-agent-payee is-off">
                  <ShopIcon name={name} size={17} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px]">{name}</span>
                    <span className="text-[11px] text-white/45">Not on the list</span>
                  </span>
                  <Act
                    id={`add:${address}`}
                    busy={busy}
                    label={`Add ${name}`}
                    variant="outline-gold"
                    onClick={() => void onChange('add', address, `add:${address}`)}
                    className={small}
                  >
                    Add
                  </Act>
                </li>
              ))}
          </ul>

          <label htmlFor="agent-paste" className={`${label} mt-4`}>
            Or any other address
          </label>
          <div className="flex gap-2 items-center mt-2">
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
              className={`${field} font-mono !text-[12px]`}
            />
            <Act id="paste" busy={busy} label="Add this address" disabled={!pasted.trim()} onClick={addPasted} className={small}>
              Add
            </Act>
          </div>
          {pasteError && <p className={`${errorText} mt-2`}>{pasteError}</p>}
        </>
      )}

      <div className="mt-5 pt-4 border-t border-border-dim flex flex-wrap items-center justify-between gap-3">
        <span className={hint}>Each change takes 1 passkey prompt.</span>
        <Act id="remove-key" busy={busy} onClick={onTakeAway} className={small}>
          Take the key away
        </Act>
      </div>
    </section>
  )
}
