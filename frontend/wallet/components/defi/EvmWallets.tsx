'use client'

/**
 * The person's EVM wallets on the deposit screen: choosing one of several, and
 * what to do while one waits for an answer (lib/evmWallets.ts).
 */

import { useEffect, useState } from 'react'
import { Check, Wallet } from 'lucide-react'

import { Sheet } from '@/components/ui/Sheet'
import { askWords, type Ask, type EvmWallet } from '@/lib/evmWallets'

/** A wallet's own picture, or a plain one. Only ever an <img>, as EIP-6963 asks: it is the extension's file. */
export function EvmIcon({ wallet, size }: { wallet: EvmWallet; size: number }) {
  return wallet.icon ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={wallet.icon} alt="" width={size} height={size} className="veil-evmicon" />
  ) : (
    <span className="veil-evmicon" aria-hidden="true">
      <Wallet size={size} strokeWidth={1.75} />
    </span>
  )
}

export function EvmPicker({
  open,
  wallets,
  current,
  onPick,
  onClose,
}: {
  open: boolean
  wallets: readonly EvmWallet[]
  /** The one in use, or chosen before. */
  current: EvmWallet | null
  onPick: (wallet: EvmWallet) => void
  onClose: () => void
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Which wallet?" lead="Pick the one that holds your USDC.">
      <ul className="veil-sheet__list">
        {wallets.map((wallet, i) => {
          const chosen = wallet.provider === current?.provider
          return (
            <li key={i}>
              <button type="button" aria-current={chosen || undefined} onClick={() => onPick(wallet)}>
                <EvmIcon wallet={wallet} size={30} />
                <span>
                  <strong>{wallet.name ?? 'EVM wallet'}</strong>
                </span>
                <Check size={20} strokeWidth={2.5} aria-hidden="true" className={chosen ? '' : 'invisible'} />
              </button>
            </li>
          )
        })}
      </ul>
    </Sheet>
  )
}

/** Most answers come before this, so nothing is said until then. */
export const SAY_AFTER_MS = 1_500

/** The EVM wallet is waiting for the person: what to do there, and a way to stop. */
export function EvmWait({ wallet, ask, onStop }: { wallet: EvmWallet; ask: Ask; onStop: () => void }) {
  const [late, setLate] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), SAY_AFTER_MS)
    return () => clearTimeout(timer)
  }, [])
  if (!late) return null
  return (
    <div className="veil-evmwait">
      <EvmIcon wallet={wallet} size={30} />
      <p>{askWords(ask, wallet.name)}</p>
      <button type="button" className="veil-btn veil-btn--sm veil-btn--line" onClick={onStop}>
        Stop waiting
      </button>
    </div>
  )
}
