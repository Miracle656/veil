'use client'

import { useState } from 'react'
import Image from 'next/image'
import { bankInitials, bankMark } from '@/lib/bankMarks'

/**
 * A bank's mark in the cash-out picker: its logo over a lettered disc.
 *
 * The disc is what always renders and the logo is drawn over it, so a logo that
 * fails to load leaves the letters, never a broken image or a row that shifts.
 * It is decoration: the payout code and the account name the bank returns are
 * what identify the account.
 */
export function BankMark({ code, name, size = 32 }: { code: string; name: string; size?: number }) {
  const mark = bankMark(code)
  const [failed, setFailed] = useState(false)
  const initials = bankInitials(name, mark)
  return (
    <span className="vw-bankmark" style={{ width: size, height: size }} aria-hidden="true">
      <span style={{ fontSize: Math.round(size * (initials.length > 1 ? 0.34 : 0.42)) }}>{initials}</span>
      {mark.logo && !failed && (
        <Image
          src={mark.logo}
          alt=""
          width={size}
          height={size}
          className="vw-bankmark__logo"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  )
}
