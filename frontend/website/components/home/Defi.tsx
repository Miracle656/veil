'use client'

import type { Messages } from '@/lib/i18n'
import { useRegionalCurrency } from '@/lib/regionalCurrency'
import { AppPhone } from './AppPhone'

/**
 * What the wallet does in DeFi, beside the app's own DeFi screen.
 *
 * The six tools are told apart by the money they work with, because that is the
 * first thing to know before opening one: three take real money, three take test
 * money. When a tool opens with real money, move it from one list to the other
 * in `messages/*.json`, and change its card in `AppPhone.tsx`.
 */
export function Defi({ t, label }: { t: Messages['home']['defi']; label: string }) {
  const amounts = useRegionalCurrency()
  return (
    <article id="defi" className="vh-panel vh-panel--wide vh-teal">
      <div className="vh-defi">
        <h2>{t.title}</h2>
        <p>{t.body}</p>
        <div className="vh-defi__lists">
          {[t.real, t.test].map((list) => (
            <div key={list.title}>
              <h3>{list.title}</h3>
              <dl>
                {list.items.map((item) => (
                  <div key={item.name}>
                    <dt>{item.name}</dt>
                    <dd>{item.body}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <p>{t.risk}</p>
      </div>
      <div className="vh-panel__phone">
        <AppPhone screen="defi" amounts={amounts} label={label} />
      </div>
    </article>
  )
}
