'use client'

import { useEffect, useState } from 'react'

import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { PageHeader, Part, Pending, RowLink } from '@/components/ui/primitives'
import { walletSession } from '@/lib/walletStorage'
import {
  getBuildId,
  getNetworkFacts,
  getContractEntries,
  explorerAddressUrl,
  shortAddress,
  EXTERNAL_LINKS,
} from '@/lib/about'

export default function AboutPage() {
  const [mounted, setMounted] = useState(false)
  const [walletAddress, setWalletAddress] = useState<string | null>(null)

  useEffect(() => {
    setMounted(true)
    setWalletAddress(walletSession.getItem('invisible_wallet_address'))
  }, [])

  // The active network comes from localStorage, which the server cannot see, and
  // mainnet's RPC URL resolves off `window.location.origin` — so rendering these
  // facts before mount would emit different server and client HTML (and show a
  // blank RPC row during SSR). Same reason `NetworkSwitcher` gates on mount.
  const networkFacts = mounted ? getNetworkFacts() : []
  const contractEntries = mounted ? getContractEntries(walletAddress) : []

  return (
    <div className="veil-page">
      <PageHeader
        title="About"
        lead="Veil is a product of Divinity Labs Limited, a company registered in Nigeria (RC 10031131)."
        back={{ href: '/settings', name: 'Settings' }}
      />

      <Part title="Network" lead="What this wallet is talking to.">
        <dl className="veil-rows">
          {!mounted && (
            <div>
              <dt>Network</dt>
              <dd><Pending label="Loading" /></dd>
            </div>
          )}
          {networkFacts.map((fact) => (
            <div key={fact.key}>
              <dt>{fact.label}</dt>
              <dd className={/^https?:/.test(fact.value) ? 'veil-mono' : undefined}>{fact.value}</dd>
            </div>
          ))}
        </dl>
        {/* On a phone the menu has no switch, and Perps sends people here for it. */}
        <NetworkSwitcher className="mt-4 max-w-[320px]" />
      </Part>

      <Part title="Contracts" lead="Anyone can read these on Stellar.">
        {contractEntries.map((entry) => {
          const url = explorerAddressUrl(entry.value)
          const short = <span className="font-mono">{shortAddress(entry.value)}</span>
          return url ? (
            <RowLink key={entry.key} href={url} name={entry.label} value={short} />
          ) : (
            <div key={entry.key} className="veil-row">
              <span className="veil-words"><strong>{entry.label}</strong></span>
              <span className="veil-row__end">{short}</span>
            </div>
          )
        })}
      </Part>

      <Part title="Help">
        {EXTERNAL_LINKS.map((link) => (
          <RowLink key={link.key} href={link.url} name={link.label} text={link.description} />
        ))}
      </Part>

      <Part title="The small print">
        <RowLink href="https://www.useveilapp.xyz/terms" name="Terms of Service" />
        <RowLink href="https://www.useveilapp.xyz/privacy" name="Privacy Policy" />
        <div className="veil-row">
          <span className="veil-words"><strong>Build</strong></span>
          <span className="veil-row__end font-mono">{getBuildId()}</span>
        </div>
      </Part>
    </div>
  )
}
