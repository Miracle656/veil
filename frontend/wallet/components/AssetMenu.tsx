'use client'

/**
 * The token list behind Send's asset card and Swap's token chips.
 *
 * Each option shows the token's logo, its registered name and issuer, and how
 * much of it the wallet holds, the way the mobile app's "Select asset" sheet
 * does. A registry name is shown only when code and issuer both match the
 * registry, so a counterfeit "USDC" is listed as USDC with its issuer and never
 * as "USD Coin".
 *
 * Keyboard: the picked option takes focus when the list opens; arrows and
 * Home/End move between options, also to one that cannot be picked, so that its
 * reason is read out; Enter or Space picks; Escape or Tab closes and returns
 * focus to the control that opened the list. A press anywhere outside the list
 * and that control closes it too.
 */

import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { Check } from 'lucide-react'

import { TokenIcon } from '@/components/ui/primitives'
import { getRegisteredAsset } from '@/lib/assets'
import { formatHeld } from '@/lib/formatTxAmount'

export interface AssetOption {
  /** Unique per asset: the code, plus the issuer when there is one. */
  key: string
  code: string
  issuer: string | null
  /** How much the wallet holds. Left out when it holds none or it is unknown. */
  balance?: string | null
  /** Set when the asset is listed but cannot be picked; shown under its code. */
  disabledReason?: string
}

export function shortIssuer(issuer: string): string {
  return `${issuer.slice(0, 4)}…${issuer.slice(-4)}`
}

/** "USD Coin · GA5Z…KZVN": the issuer stays so two holdings of one code are told apart. */
function subtitle(code: string, issuer: string | null): ReactNode {
  const name = getRegisteredAsset(code, issuer)?.name ?? null
  if (!issuer) return name ?? code
  const made = <span className="whitespace-nowrap">{shortIssuer(issuer)}</span>
  return name ? <>{name}&nbsp;· {made}</> : made
}

const PICKABLE = '[role="option"]:not([aria-disabled="true"])'

export function AssetMenu({
  label,
  options,
  selectedKey,
  onSelect,
  onClose,
  anchorRef,
  placement = 'inline',
}: {
  /** The list's accessible name, e.g. "Select asset". */
  label: string
  options: AssetOption[]
  selectedKey: string | null
  onSelect: (option: AssetOption) => void
  onClose: () => void
  /** The control that opened the list. Presses on it are not "outside", and focus returns to it. */
  anchorRef: RefObject<HTMLElement | null>
  /** 'inline' sits in the page under its card; 'popover' floats under a chip. */
  placement?: 'inline' | 'popover'
}) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const picked = list.querySelector<HTMLButtonElement>(`[aria-selected="true"]:not([aria-disabled="true"])`)
    ;(picked ?? list.querySelector<HTMLButtonElement>(PICKABLE))?.focus()
    list.scrollIntoView?.({ block: 'nearest' })
  }, [])

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node
      if (listRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      onClose()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [anchorRef, onClose])

  function closeAndReturnFocus() {
    onClose()
    anchorRef.current?.focus()
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    let next: HTMLButtonElement | undefined
    switch (event.key) {
      case 'ArrowDown': next = items[Math.min(items.length - 1, at + 1)]; break
      case 'ArrowUp': next = items[Math.max(0, at - 1)]; break
      case 'Home': next = items[0]; break
      case 'End': next = items[items.length - 1]; break
      case 'Escape':
        event.preventDefault()
        closeAndReturnFocus()
        return
      case 'Tab':
        // Focus goes back to the opener first, so Tab then moves on from it
        // rather than from an option that is about to disappear.
        closeAndReturnFocus()
        return
      default:
        return
    }
    event.preventDefault()
    next?.focus()
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={label}
      className={`vw-assetmenu vw-assetmenu--${placement} on-paper`}
      onKeyDown={onKeyDown}
    >
      {options.map((option) => {
        const selected = option.key === selectedKey
        const disabled = Boolean(option.disabledReason)
        const hasBalance = option.balance != null && option.balance !== ''
        return (
          <button
            key={option.key}
            type="button"
            role="option"
            aria-selected={selected}
            aria-disabled={disabled || undefined}
            className="vw-assetmenu__option"
            onClick={() => {
              if (disabled) return
              onSelect(option)
              closeAndReturnFocus()
            }}
          >
            <TokenIcon code={option.code} size={34} alt="" verified={getRegisteredAsset(option.code, option.issuer) !== null} />
            <span className="vw-assetmenu__text">
              <span className="vw-assetmenu__code">{option.code}</span>
              <span className="vw-assetmenu__sub">
                {option.disabledReason ?? subtitle(option.code, option.issuer)}
              </span>
            </span>
            {hasBalance && <span className="vw-assetmenu__bal">{formatHeld(option.balance!)}</span>}
            {selected && !hasBalance && (
              <Check className="shrink-0" size={18} strokeWidth={2.5} aria-hidden="true" />
            )}
          </button>
        )
      })}
    </div>
  )
}
