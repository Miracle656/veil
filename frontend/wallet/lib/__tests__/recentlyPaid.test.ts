import type { TxRecord } from '@/components/TxDetailSheet'
import { recentlyPaid } from '../recentlyPaid'

let at = 1_000
/** One row of the history. They are listed newest first, as Activity has them. */
const row = (type: TxRecord['type'], counterparty: string, hash?: string): TxRecord => {
  at -= 1
  return { id: String(at), type, amount: '1', asset: 'XLM', counterparty, timestamp: at, hash }
}

describe('recentlyPaid', () => {
  it('lists each person once, the last paid first, and nobody who only paid this wallet', () => {
    const rows = [row('sent', 'Ada', 'a'), row('received', 'Bayo', 'b'), row('sent', 'Chi', 'c'), row('sent', 'Ada', 'd'), row('swapped', 'Stellar DEX', 'e')]
    expect(recentlyPaid(rows)).toEqual(['Ada', 'Chi'])
  })

  it('leaves out the fee that went with a payment', () => {
    const rows = [row('sent', 'Veil fees', 'a'), row('sent', 'Ada', 'a'), row('sent', 'Veil fees', 'b'), row('sent', 'Chi', 'b')]
    expect(recentlyPaid(rows)).toEqual(['Ada', 'Chi'])
  })

  it('stops at three', () => {
    expect(recentlyPaid(['a', 'b', 'c', 'd'].map((who) => row('sent', who)))).toEqual(['a', 'b', 'c'])
  })

  // Breaks: the wallet or the account behind an address with a number is paid again without it, and does not know by whom.
  it('leaves out whom only the indexer named, until Horizon has named them with their number', () => {
    const C = 'C'.repeat(56), W = 'W'.repeat(69), G = 'G'.repeat(56), M = 'M'.repeat(69)
    const indexed = (counterparty: string) => ({ ...row('sent', counterparty, counterparty), id: `w-${at}` })
    expect(recentlyPaid([indexed(C), indexed(G)])).toEqual([])
    expect(recentlyPaid([row('sent', W, 'a'), row('sent', C, 'b'), row('sent', M, 'c')])).toEqual([W, C, M])
  })
})
