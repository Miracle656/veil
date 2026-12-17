/**
 * Shared pieces of the web wallet's look, the same as the website's
 * (useveilapp.xyz). The look itself is in app/globals.css: a screen's title in
 * Anton, the heading of a part in Lora, everything else in Inter, and colours
 * that follow the ground a piece stands on.
 *
 * These are presentation only — no data fetching, no wallet logic — so a screen
 * can adopt the look without touching the Stellar code underneath it.
 */
import Image from 'next/image'
import Link from 'next/link'
import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight } from 'lucide-react'

// ── Core wallet primitives ──────────────────────────────────────────────────

/**
 * Stands where a figure will be until it is read: a shimmering bar as tall as
 * the text around it. Hidden from screen readers, which hear the figure when
 * it comes.
 */
export function Pending({ className = '', width, label }: {
  className?: string
  width?: string
  /** Said to a screen reader, where nothing around it says what is being read. */
  label?: string
}) {
  return (
    <>
      <span aria-hidden="true" className={`skeleton veil-pending ${className}`} style={width ? { width } : undefined} />
      {label && <span className="sr-only">{label}</span>}
    </>
  )
}

/** Rows of a list that is being read for the first time: a name and a detail on the left, a figure on the right. */
export function PendingRows({ count, className, icon }: { count: number; className: string; icon?: number }) {
  return (
    <div aria-busy="true">
      <span className="sr-only" role="status">Loading</span>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} aria-hidden="true" className={`veil-pending-row ${className}`}>
          {icon !== undefined && <span className="skeleton veil-pending-row__icon" style={{ width: icon, height: icon }} />}
          <span className="veil-pending-row__text">
            <Pending className="is-name" />
            <Pending className="is-detail" />
          </span>
          <Pending />
        </div>
      ))}
    </div>
  )
}

/** Shared route header for flows that need a back action and optional actions. */
export function Nav({
  title,
  onBack,
  actions,
}: {
  title?: ReactNode
  onBack?: () => void
  actions?: ReactNode
}) {
  return (
    <nav className="wallet-nav">
      {onBack ? (
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-2 text-[0.9375rem] font-medium text-fg"
        >
          <span aria-hidden="true">←</span>
          Back
        </button>
      ) : <span />}
      {title ? <div className="text-base font-semibold text-fg">{title}</div> : null}
      <div className="flex items-center gap-2">{actions}</div>
    </nav>
  )
}

/** The small label above a value or a field, in sentence case. */
export function Label({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return <div className={`text-[0.9375rem] text-muted ${className}`}>{children}</div>
}

/** A figure: digits of equal width, so a column of them lines up. */
export function Amount({
  children,
  className = '',
}: {
  children: ReactNode
  className?: string
}) {
  return <span className={`tabular-nums whitespace-nowrap ${className}`}>{children}</span>
}

/** Consistent list row, optionally rendered as an accessible button. */
export function Row({
  children,
  onClick,
  last = false,
  className = '',
  ...buttonProps
}: {
  children: ReactNode
  onClick?: () => void
  last?: boolean
  className?: string
} & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'>) {
  const classes = `veil-row ${last ? 'border-b-0' : ''} ${onClick ? 'cursor-pointer' : ''} ${className}`
  return onClick ? (
    <button type="button" onClick={onClick} className={classes} {...buttonProps}>{children}</button>
  ) : (
    <div className={classes}>{children}</div>
  )
}

/** A row that leads somewhere: its name, a line on what is there, and how it stands now. */
export function RowLink({
  name,
  text,
  value,
  href,
  onClick,
}: {
  name: ReactNode
  text?: ReactNode
  value?: ReactNode
  /** A screen of the wallet's, or a whole web address, which opens in a tab of its own. */
  href?: string
  /** For what opens on the same page. */
  onClick?: () => void
}) {
  const inside = (
    <>
      <span className="veil-words">
        <strong>{name}</strong>
        {text && <small>{text}</small>}
      </span>
      {value && <span className="veil-row__end">{value}</span>}
      <ArrowUpRight size={20} strokeWidth={1.75} aria-hidden="true" />
    </>
  )
  if (!href) return <button type="button" onClick={onClick} className="veil-row">{inside}</button>
  if (/^https?:/.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer" className="veil-row">{inside}</a>
  return <Link href={href} className="veil-row">{inside}</Link>
}

// Every asset in the registry that has a real mark. The three that were
// missing (EURC, AQUA, USDT0) shipped in the mobile bundle and were never
// copied here, so a holder of any of them got the lettered gold fallback —
// a USDT0 balance read as a generic "U" next to real XLM and USDC logos.
export const TOKEN_LOGOS: Record<string, string> = {
  XLM: '/tokens/xlm.png',
  USDC: '/tokens/usdc.png',
  EURC: '/tokens/eurc.png',
  AQUA: '/tokens/aqua.png',
  // USDT0's mark is a square on #00805F rather than a circle with
  // transparency. The disc clips it, so it lands as a green circle.
  USDT0: '/tokens/usdt0.png',
}

/**
 * USDY's mark, transcribed from Ondo's SVG rather than rasterised.
 *
 * Two shapes — a navy disc and one path — so it stays sharp at every size the
 * app asks for and costs nothing to download. The mobile app draws the same
 * geometry; keep the two in step.
 */
/** Codes drawn as vector rather than from /public/tokens. */
export const VECTOR_TOKEN_MARKS = ['USDY'] as const

function UsdyMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 800 800" aria-hidden="true">
      <circle cx={400} cy={400} r={400} fill="#122A5F" />
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        fill="#FFFFFF"
        d="M620 400C620 278.497 521.502 180 400 180V100C420.71 100 440.931 102.099 460.46 106.095C597.165 134.069 700 255.025 700 400C700 565.685 565.685 700 400 700C269.378 700 158.254 616.519 117.07 500H203.988C240.402 571.234 314.506 620 400 620C521.502 620 620 521.503 620 400ZM134.602 260C184.902 355.156 284.878 420 400 420V340C301.404 340 217.956 275.14 189.997 185.76C167.921 207.402 149.176 232.429 134.602 260ZM223.837 157.143C240.953 238.734 313.322 300 400 300C455.229 300 500 344.772 500 400C500 455.229 455.229 500 400 500H250.311C282.601 548.239 337.592 580 400 580C499.411 580 580 499.411 580 400C580 300.589 499.411 220 400 220C344.772 220 300 175.228 300 120V117.071C272.56 126.769 246.953 140.346 223.837 157.143Z"
      />
    </svg>
  )
}

/**
 * Circular token mark with a branded image or a token-code fallback.
 *
 * Logos are keyed by code, and anyone can issue an asset with any code. Pass
 * `verified={false}` for an asset whose issuer Veil does not recognise: it then
 * gets the plain letter mark, never the logo of the token it imitates.
 */
export function TokenIcon({
  code,
  size = 32,
  verified = true,
  alt = code,
}: {
  code: string
  size?: number
  verified?: boolean
  /** Empty where the token's name stands beside its mark and is the name of a button or link. */
  alt?: string
}) {
  const normalized = code.toUpperCase()
  if (verified && normalized === 'USDY') {
    return (
      <span className="rounded-full overflow-hidden shrink-0 flex items-center justify-center" style={{ width: size, height: size }}>
        <UsdyMark size={size} />
      </span>
    )
  }
  const src = verified ? TOKEN_LOGOS[normalized] : undefined
  if (src) {
    return (
      <span className="rounded-full overflow-hidden shrink-0 flex items-center justify-center" style={{ width: size, height: size, background: normalized === 'XLM' ? 'var(--ink)' : 'transparent' }}>
        <Image src={src} alt={alt} width={size} height={size} className="object-contain" style={normalized === 'XLM' ? { filter: 'invert(1)', padding: 4 } : undefined} />
      </span>
    )
  }
  return (
    <span className="rounded-full shrink-0 flex items-center justify-center font-semibold bg-field text-fg" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {normalized[0]}
    </span>
  )
}

// ── Surfaces ─────────────────────────────────────────────────────────────────

/** A plain surface, for what does not need a colour of its own. Never one inside another. */
export function Card({
  children,
  className = '',
  padded = true,
}: {
  children: ReactNode
  className?: string
  /** Set false when the card supplies its own padding (e.g. list cards). */
  padded?: boolean
}) {
  return <div className={`${padded ? 'card' : 'rounded-[22px] bg-card'} ${className}`}>{children}</div>
}

/** A solid block in the colour of what it is about: teal earns, lilac is the agent, gold is the main thing. */
export function AccentCard({
  tone,
  children,
  className = '',
}: {
  tone: 'teal' | 'lilac' | 'gold' | 'sand'
  children: ReactNode
  className?: string
}) {
  const grounds = { teal: 'on-teal', lilac: 'on-lilac', gold: 'on-gold', sand: 'on-sand' } as const
  return <div className={`rounded-[28px] p-7 max-sm:p-5 ${grounds[tone]} ${className}`}>{children}</div>
}

// ── Labels and headings ──────────────────────────────────────────────────────

/** The title of a card or a group of fields, in sentence case. */
export function SectionLabel({
  children,
  tone = 'default',
  className = '',
}: {
  children: ReactNode
  tone?: 'default' | 'dim'
  className?: string
}) {
  return <div className={`veil-h3 ${tone === 'dim' ? 'text-muted' : 'text-fg'} ${className}`}>{children}</div>
}

/**
 * The top of a screen: its name, and a sentence on what it does where the name
 * alone does not say. There is no label above the name.
 */
export function PageHeader({
  title,
  lead,
  action,
  back,
}: {
  title: string
  lead?: ReactNode
  /** Optional controls, on the right where there is room. */
  action?: ReactNode
  /** The screen this one is under. */
  back?: { href: string; name: string }
}) {
  return (
    <header className="vw-head">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="vw-backlink">
            <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" /> {back.name}
          </Link>
        )}
        <h1 className="veil-title">{title}</h1>
        {lead ? <p className="veil-lead mt-3">{lead}</p> : null}
      </div>
      {action ? <div className="vw-actions">{action}</div> : null}
    </header>
  )
}

/** A part of a screen: what it is on the left, what is in it on the right, stacked on a phone. */
export function Part({
  title,
  lead,
  action,
  children,
}: {
  title: ReactNode
  lead?: ReactNode
  /** A link or a button that belongs to the whole part. */
  action?: ReactNode
  children: ReactNode
}) {
  const heading = useId()
  return (
    <section className="veil-part" aria-labelledby={heading}>
      <header>
        <h2 id={heading} className="veil-h2">{title}</h2>
        {lead && <p className="veil-small">{lead}</p>}
        {action}
      </header>
      <div className="min-w-0">{children}</div>
    </section>
  )
}

// ── Controls ─────────────────────────────────────────────────────────────────

/** A button that takes its own width. `primary` is filled; the others are outlines. */
export function Pill({
  children,
  onClick,
  variant = 'ghost',
  disabled = false,
  className = '',
  type = 'button',
  label,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'primary' | 'ghost' | 'outline-gold'
  disabled?: boolean
  className?: string
  type?: 'button' | 'submit'
  /** Its accessible name, when its words alone are not enough: "Remove" in a list. */
  label?: string
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`veil-btn veil-btn--sm ${variant === 'primary' ? '' : 'veil-btn--line'} ${className}`}
    >
      {children}
    </button>
  )
}

/** The full-width action that ends every signing flow. */
export function PrimaryAction({
  children,
  onClick,
  disabled = false,
  className = '',
}: {
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  className?: string
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`btn-gold ${className}`}>
      {children}
    </button>
  )
}

/** A switch that is on or off at once, without a save button. */
export function Toggle({
  on,
  onChange,
  label,
}: {
  on: boolean
  onChange: (next: boolean) => void
  label: string
}) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)} className="veil-toggle">
      <span aria-hidden="true" />
    </button>
  )
}

// ── Data display ─────────────────────────────────────────────────────────────

/** How something stands, in a word behind a dot: "Testnet", "Paused", "Active". */
export function Tag({
  children,
  tone = 'dim',
}: {
  children: ReactNode
  tone?: 'teal' | 'gold' | 'lilac' | 'dim'
}) {
  return <span className="veil-state" data-tone={tone === 'teal' ? 'up' : tone === 'dim' ? 'off' : undefined}>{children}</span>
}

/** An address or a hash. */
export function Mono({
  children,
  size = 15,
  className = '',
}: {
  children: ReactNode
  size?: number
  className?: string
}) {
  return (
    <span
      className={`font-mono text-muted whitespace-nowrap ${className}`}
      style={{ fontSize: size }}
    >
      {children}
    </span>
  )
}
