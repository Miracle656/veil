'use client'

/** One payment or swap from the activity list, in full. */
import type { ReactNode } from 'react'

import { decodeMuxedContract } from '@veil/muxed-contract'

import { TxLink, WholeAddress } from '@/components/ui/Job'
import { Sheet } from '@/components/ui/Sheet'
import { useReverseName } from '@/hooks/useReverseName'
import { shortAddress } from '@/lib/about'
import { formatTxAmount } from '@/lib/formatTxAmount'
import { decodeSpendingAddress } from '@/lib/spendingAddress'

export interface TxRecord {
  id: string
  type: 'sent' | 'received' | 'swapped'
  amount: string
  asset: string
  counterparty: string
  timestamp: number
  hash?: string
  memo?: string
  /** What the owner calls the deposit address it was paid to (lib/depositActivity.ts). */
  deposit?: string
  /** The spending account paid an address of its own: its balance is the same as before. */
  toSelf?: boolean
  /** The id of the row for the same payment that this one took the place of (lib/depositActivity.ts). */
  insteadOf?: string
  // swap-specific
  destAmount?: string
  destAsset?: string
  /** What the exchange took. `amount` has it in it. */
  exchangeFee?: { amount: string; asset: string }
}

const TITLE = { sent: 'Sent', received: 'Received', swapped: 'Swapped' } as const
const WITH = { sent: 'To', received: 'From', swapped: 'Through' } as const

export function TxDetailSheet({ tx, onClose }: { tx: TxRecord; onClose: () => void }) {
  const { name } = useReverseName(tx.counterparty)
  // Paid to an address with a number in it: the wallet or the account that has the money is said as well.
  const muxed = tx.type === 'sent' ? decodeMuxedContract(tx.counterparty) : null
  const numbered = tx.type === 'sent' ? decodeSpendingAddress(tx.counterparty) : null
  const other = tx.toSelf ? 'Yourself. Your balance stayed the same.' : muxed || numbered ? <WholeAddress value={tx.counterparty} /> :
    name ??
    // An address is in mono and in full, to be read or copied; "Stellar DEX" is words.
    (tx.counterparty.length > 16 ? <span className="veil-mono">{tx.counterparty}</span> : tx.counterparty)

  return (
    <Sheet title={TITLE[tx.type]} ground="paper" onClose={onClose}>
      <p className="veil-figure text-[3.25rem]!">
        {formatTxAmount(tx.amount)} <span className="text-[0.5em]">{tx.asset}</span>
      </p>
      <dl className="veil-rows">
        {tx.type === 'swapped' && <Line name="For">{`${tx.destAmount ?? '?'} ${tx.destAsset ?? ''}`}</Line>}
        {tx.deposit && <Line name="Deposit address">{tx.deposit}</Line>}
        <Line name={WITH[tx.type]}>{other}</Line>
        {muxed && <Line name="The wallet it pays"><span className="veil-mono">{shortAddress(muxed.contract)}</span></Line>}
        {numbered && <Line name="The account it pays"><span className="veil-mono">{shortAddress(numbered.account)}</span></Line>}
        {tx.exchangeFee && <Line name="Exchange fee">{`${formatTxAmount(tx.exchangeFee.amount)} ${tx.exchangeFee.asset}, in what you gave`}</Line>}
        <Line name="When">{new Date(tx.timestamp * 1000).toLocaleString()}</Line>
        {tx.memo && <Line name="Memo">{tx.memo}</Line>}
      </dl>
      {tx.hash && (
        <footer>
          <TxLink hash={tx.hash} />
        </footer>
      )}
    </Sheet>
  )
}

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  )
}
