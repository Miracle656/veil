'use client'

/**
 * dApp directory — web parity for discovery (#813).
 *
 * The desktop wallet cannot embed a WebView the way mobile can, and should not
 * try: a browser inside a browser adds a signing surface with none of the
 * isolation. Parity here means discovery, not embedding. Every entry comes
 * from the ONE allow-list module both apps read — mobile's
 * `lib/dappAllowlist.ts` (imported as `@veil/dapps`) — and opens in a NEW TAB.
 * Connecting happens through the existing WalletConnect flow, mounted below.
 *
 * The search matches name and category, exactly like the mobile directory
 * screen, and a query with no matches shows an empty state rather than a blank
 * screen.
 */

import { useMemo, useState } from 'react'
import Image from 'next/image'
import { useRouter } from 'next/navigation'
import { ArrowUpRight } from 'lucide-react'

import { ConnectDAppModal } from '@/components/ConnectDAppModal'
import { SetUpElsewhere } from '@/components/SetUpElsewhere'
import { VeilMark } from '@/components/ui/VeilMark'
import { Card, PageHeader } from '@/components/ui/primitives'
import { useSessionWallet } from '@/hooks/useSessionWallet'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { openDappInNewTab } from '@/lib/dapps'
import { dappLogo } from '@/lib/dappLogos'
import { isNotFromHere } from '@/lib/walletSetup'
import { filterDapps, type DappEntry } from '@veil/dapps'

/** The host people recognise, without the scheme in front of it. */
function hostOf(origin: string): string {
  try {
    return new URL(origin).host
  } catch {
    return origin
  }
}

export default function DappsPage() {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [showConnect, setShowConnect] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const setup = useWalletSetup(useSessionWallet())
  /** The wallet's own contract approves for an app, and it takes no approval from this website. */
  const elsewhere = isNotFromHere(setup) ? setup : null

  const results = useMemo(() => filterDapps(query), [query])
  const isEmpty = results.length === 0

  const handleOpen = (entry: DappEntry) => {
    if (!openDappInNewTab(entry.origin)) {
      setError(
        `Could not open ${entry.name} — your browser blocked the new tab. Allow pop-ups for this site, or copy ${entry.origin} into a new tab yourself.`,
      )
      return
    }
    setError(null)
  }

  return (
    <div className="wallet-shell">
      {/* Nav */}
      <nav className="wallet-nav">
        <button
          onClick={() => router.back()}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', alignItems: 'center', gap: '0.375rem', fontSize: '0.875rem' }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          Back
        </button>
        <VeilMark size={22} />
        <div style={{ width: 40 }} />
      </nav>

      <main className="wallet-main">
        <PageHeader
          title="dApps"
          action={elsewhere ? undefined :
            <button
              className="btn-gold"
              style={{ width: 'auto', padding: '0.5rem 1rem', fontSize: '0.8125rem' }}
              onClick={() => setShowConnect(true)}
            >
              Connect dApp
            </button>
          }
        />

        <p className="vw-dapps-intro">
          Apps built on Stellar that work with Veil. Each one opens in its own
          tab.{!elsewhere && ' When it asks to connect, you approve it here, and only the wallet can sign for you.'}
        </p>
        {elsewhere && (
          <div style={{ marginBottom: '1.25rem' }}>
            <SetUpElsewhere setup={elsewhere} cannot="nothing that an app asks for can be approved on this website" />
          </div>
        )}
        <p className="vw-dapps-note">
          Apps you let spend your tokens keep that permission after you disconnect.{' '}
          <button type="button" className="vw-dapps-note__link" onClick={() => router.push('/settings/allowances')}>
            See spending permissions
          </button>
        </p>

        {/* Search — matches name and category, like the mobile directory. */}
        <input
          type="search"
          className="vw-dapps-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or category"
          aria-label="Search dApps"
        />

        {isEmpty ? (
          <Card className="mt-4 text-center">
            <p style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'var(--fg)' }}>
              No dApps match &ldquo;{query.trim()}&rdquo;
            </p>
            <p style={{ marginTop: '0.5rem', fontSize: '0.8125rem', lineHeight: 1.6, color: 'var(--muted)' }}>
              Try a category like Swap, Trade or Learn, or clear the search to
              see everything Veil supports.
            </p>
            <button
              className="btn-ghost"
              style={{ marginTop: '1rem', fontSize: '0.8125rem' }}
              onClick={() => setQuery('')}
            >
              Clear search
            </button>
          </Card>
        ) : (
          <div className="vw-dapps">
            {results.map((dapp) => {
              const logo = dappLogo(dapp.id)
              return (
                <button key={dapp.id} type="button" className="vw-dapp" onClick={() => handleOpen(dapp)}>
                  <span className="vw-dapp__head">
                    <span className="vw-dapp__logo">
                      {logo ? (
                        <Image src={logo} alt="" width={44} height={44} />
                      ) : (
                        <span className="vw-dapp__initial" aria-hidden="true">{dapp.name.slice(0, 1)}</span>
                      )}
                    </span>
                    <span className="vw-dapp__title">
                      <span className="vw-dapp__name">{dapp.name}</span>
                      <span className="vw-dapp__meta">{dapp.category} · {hostOf(dapp.origin)}</span>
                    </span>
                    <ArrowUpRight className="vw-dapp__open" size={18} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  <span className="vw-dapp__desc">{dapp.description}</span>
                  <span className="sr-only">Opens in a new tab.</span>
                </button>
              )
            })}
          </div>
        )}

        {error && (
          <p style={{ marginTop: '1rem', fontSize: '0.8125rem', color: 'var(--up)' }}>{error}</p>
        )}

        {!elsewhere && <p className="vw-dapps-note" style={{ marginTop: '1.5rem' }}>
          Have a connection code from an app instead? Use <strong style={{ color: 'var(--muted)', fontWeight: 600 }}>Connect dApp</strong>.
        </p>}

        <ConnectDAppModal
          isOpen={showConnect}
          onClose={() => setShowConnect(false)}
        />
      </main>
    </div>
  )
}
