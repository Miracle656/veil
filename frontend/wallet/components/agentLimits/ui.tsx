/**
 * Small pieces shared by the Agent limits screen's panels (app/agent-limits).
 */
import { BookOpen, Coffee, ShoppingBasket, Store, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { Pill } from '@/components/ui/primitives'

export const hint = 'text-[12px] leading-relaxed text-white/45'
export const body = 'text-[14px] leading-relaxed text-white/60'
export const errorText = 'text-[12px] leading-relaxed text-[#FF8A80]'
export const heading = 'text-[15px] font-semibold text-off-white'
export const field =
  'w-full min-w-0 bg-surface-md border border-border-dim rounded-[10px] px-3.5 py-2.5 text-off-white text-[14px] outline-none focus:border-gold'

const ICONS: Record<string, LucideIcon> = { Cafe: Coffee, Bookshop: BookOpen, Market: ShoppingBasket }

export function ShopIcon({ name, size }: { name: string; size: number }) {
  const Icon = ICONS[name] ?? Store
  return <Icon size={size} strokeWidth={1.6} aria-hidden="true" />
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
  variant?: 'primary' | 'ghost' | 'outline-gold'
  disabled?: boolean
  className?: string
}) {
  return (
    <Pill variant={variant} label={busy === id ? undefined : label} disabled={disabled || busy !== null} onClick={onClick} className={className}>
      {busy === id ? 'Working…' : children}
    </Pill>
  )
}
