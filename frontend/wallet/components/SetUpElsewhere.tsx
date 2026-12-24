import type { ReactNode } from 'react'

import type { NotFromHere } from '@/lib/walletSetup'

const WHY: Readonly<Record<NotFromHere, { title: string; why: string }>> = {
  'android-app': { title: 'Set up by the Veil app', why: 'Your wallet’s own address (C…) takes changes only from the Veil app on your phone' },
  'another-passkey': { title: 'Not with this passkey', why: 'The passkey of this browser does not open your wallet’s own address (C…)' },
  'other-settings': { title: 'Set up somewhere else', why: 'Your wallet’s own address (C…) takes changes only from where it was set up' },
}

/** Of a wallet that the Veil app set up. A second passkey is a way to its own address, and never back to the spending account. */
export const ANOTHER_IN_THE_APP =
  'You can add a second passkey in the Veil app: Settings, then Passkeys. It opens your wallet’s own address, and not your spending account.'

/**
 * What stands in the place of anything that the wallet's own contract would have to
 * approve, when it takes no approval from this website (lib/walletSetup.ts). One
 * notice for all of them, so that no page offers a button that can only fail.
 * `cannot` ends its sentence: "a guardian cannot be set on this website".
 */
export function SetUpElsewhere({ setup, cannot, children }: { setup: NotFromHere; cannot: string; children?: ReactNode }) {
  const { title, why } = WHY[setup]
  return (
    <section className="veil-note grid justify-items-start gap-2" role="note">
      <h2 className="veil-h3">{title}</h2>
      <p>{why}, so {cannot}.</p>
      {children}
    </section>
  )
}
