/**
 * Small pieces shared by the Agent limits screen's panels (app/agent-limits).
 */
import { BookOpen, Coffee, ShoppingBasket, Store, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { explorer } from '@/components/defi/screen'
import { Pill } from '@/components/ui/primitives'

/** A link to the explorer. This screen is on testnet whatever network the wallet is on. */
export const onTestnet = (kind: 'tx' | 'contract' | 'account', id: string) => explorer(kind, id, 'testnet')

const ICONS: Record<string, LucideIcon> = { Cafe: Coffee, Bookshop: BookOpen, Market: ShoppingBasket }

export function ShopIcon({ name }: { name: string }) {
  const Icon = ICONS[name] ?? Store
  return <Icon size={22} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
}

/** A button for one action of the screen. Only one runs at a time, so every other waits. */
export function Act({
  id,
  busy,
  onClick,
  children,
  label,
  variant,
  disabled = false,
  className,
}: {
  id: string
  /** The action running now, if any. */
  busy: string | null
  onClick?: () => void
  children: ReactNode
  /** Its name for a screen reader, when its words alone do not say to what. Starts with those words. */
  label?: string
  variant?: 'primary' | 'ghost'
  disabled?: boolean
  className?: string
}) {
  return (
    <Pill variant={variant} label={busy === id ? undefined : label} disabled={disabled || busy !== null} onClick={onClick} className={className}>
      {busy === id ? 'Working…' : children}
    </Pill>
  )
}

/** What went wrong with the last button pressed: `id` is that button's. */
export type Problem = { id: string; text: string; noPrf?: boolean }

/** Beside the buttons whose id starts as `at` says, so nobody has to look for it in the log. */
export function WentWrong({ problem, at }: { problem: Problem | null; at: string | readonly string[] }) {
  if (!problem || ![at].flat().some((id) => problem.id.startsWith(id))) return null
  return (
    <p role="alert" className="veil-error">
      {problem.text}
    </p>
  )
}
