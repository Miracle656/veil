'use client'

/**
 * What a new visitor is told before the first screen: three things, each on a
 * window full of one of the website's colours.
 */
import { useEffect, useRef, useState } from 'react'

import { VeilWordmark } from '@/components/ui/VeilMark'

const STEPS = [
  {
    ground: 'on-gold',
    lines: ['No seed', 'phrase'],
    body: 'There is nothing to write down. Your key is a passkey on your device, and you unlock it with your face, your fingerprint or your screen lock.',
  },
  {
    ground: 'on-sand',
    lines: ['Only you', 'can sign'],
    body: 'When you create a wallet, your device makes the passkey. Stellar is given its public half. The other half stays with you, and every payment needs it.',
  },
  {
    ground: 'on-teal',
    lines: ['Open your', 'wallet'],
    body: 'Tap Create wallet and approve the passkey your device offers. It takes a few seconds.',
  },
] as const

export function OnboardingTutorial({ onComplete }: { onComplete: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [at, setAt] = useState(0)
  const step = STEPS[at]
  const last = at === STEPS.length - 1

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    <dialog ref={dialog} className={`veil-tour ${step.ground}`} aria-labelledby="tutorial-title" onClose={onComplete}>
      <div className="veil-tour__page">
        <VeilWordmark />
        {/* The button stays where it is, so what it brought is read out from here. */}
        <div aria-live="polite" className="veil-tour__words">
          <h2 id="tutorial-title" key={at} className="veil-shout veil-enter">
            {step.lines.map((line) => (
              <span key={line}>{line} </span>
            ))}
          </h2>
          <p className="veil-lead">{step.body}</p>
        </div>
        <div className="veil-tour__go">
          <button type="button" className="veil-btn" onClick={last ? onComplete : () => setAt(at + 1)}>
            {last ? 'Get started' : 'Next'}
          </button>
          {!last && (
            <button type="button" className="veil-btn veil-btn--line" onClick={onComplete}>
              Skip
            </button>
          )}
          <span>
            {at + 1} of {STEPS.length}
          </span>
        </div>
      </div>
    </dialog>
  )
}
