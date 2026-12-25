'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { CreateWallet } from '@/components/CreateWallet'
import { Shout } from '@/components/defi/Shout'
import { OnboardingTutorial } from '@/components/OnboardingTutorial'
import { Front } from '@/components/ui/Front'
import { walletLocal } from '@/lib/walletStorage'

export default function OnboardingPage() {
  const router = useRouter()
  const [showTutorial, setShowTutorial] = useState(false)

  useEffect(() => {
    // If a wallet already exists, go straight to the lock/unlock screen
    const existingWallet = walletLocal.getItem('invisible_wallet_address')
    if (existingWallet) {
      router.replace('/lock')
      return
    }
    const seen = localStorage.getItem('veil_seen_tutorial')
    if (!seen) {
      setShowTutorial(true)
    }
  }, [])

  const handleTutorialComplete = () => {
    localStorage.setItem('veil_seen_tutorial', '1')
    setShowTutorial(false)
  }

  return (
    <Front>
      {showTutorial && <OnboardingTutorial onComplete={handleTutorialComplete} />}
      {/* The same first line as the website, so a visitor who tapped "Create
          a wallet" there lands on the same promise. */}
      <CreateWallet
        title={<Shout lines={['The passkey wallet', 'for everyday * money', 'on Stellar *']} thing={['card', 'XLM']} />}
        lead={
          <>
            Hold dollars, send them in seconds, buy airtime, pay bills and cash out to your bank. There is no seed
            phrase. You unlock it the way you unlock your phone.
          </>
        }
      />
    </Front>
  )
}
