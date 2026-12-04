/** The year the page reviews. One place, so next year is a one-line change. */
export const WRAPPED_YEAR = 2026

/** The parts of a history record the page reads. Everything else is ignored. */
export interface RawOp {
  id: string
  paging_token: string
  type: string
  created_at: string
  transaction_hash: string
  source_account: string
  // payments and path payments
  from?: string
  to?: string
  amount?: string
  asset_type?: string
  asset_code?: string
  asset_issuer?: string
  source_amount?: string
  source_asset_type?: string
  source_asset_code?: string
  source_asset_issuer?: string
  // create_account
  funder?: string
  account?: string
  starting_balance?: string
  // account_merge
  into?: string
  // change_trust
  trustor?: string
  limit?: string
  // claimable balances
  claimants?: { destination: string }[]
  claimant?: string
  asset?: string
  // soroban
  function?: string
  parameters?: { value: string; type: string }[]
  asset_balance_changes?: {
    asset_type: string
    asset_code?: string
    asset_issuer?: string
    type: string
    from?: string
    to?: string
    amount: string
  }[]
  transaction?: {
    hash: string
    fee_charged: string | number
    fee_account?: string
    source_account: string
    memo?: string
    memo_type?: string
  }
}

export interface RawTrade {
  ledger_close_time: string
  trade_type: string
  base_asset_type: string
  base_asset_code?: string
  base_asset_issuer?: string
  base_amount: string
  counter_asset_type: string
  counter_asset_code?: string
  counter_asset_issuer?: string
  counter_amount: string
}

export interface AssetRef {
  code: string
  /** Empty for XLM. */
  issuer: string
}

export interface AssetStat extends AssetRef {
  /** How many times it moved in or out. */
  moves: number
  sent: number
  received: number
  /** Dollar value of everything moved, when the asset can be priced. */
  usd: number | null
  /** The web address the issuer's account names, once looked up. */
  domain?: string
}

export interface Party {
  address: string
  count: number
  usd: number
  /** What moved, by asset code, in the asset's own units. */
  amounts: Record<string, number>
  domain?: string
  /** The service's own file lists this account, so the name is confirmed both ways. */
  verified?: boolean
  /** The account asks every sender for a memo, which is what exchanges do. */
  memoRequired?: boolean
}

export interface Service {
  domain: string
  /** Both the account and the service's own file point at each other. */
  verified: boolean
  /** How you met it: you hold its asset, or you paid or were paid by it. */
  via: 'asset' | 'payment'
  /** The asset code or a short address, for the small print. */
  detail: string
  /** The name the service gives itself, when its file has one. */
  name?: string
}

export interface Moment {
  at: string
  /** What happened, as a short phrase the cards can drop into a sentence. */
  kind:
    | 'sent'
    | 'received'
    | 'swapped'
    | 'trusted'
    | 'contract'
    | 'created'
    | 'offer'
    | 'other'
  amount?: number
  code?: string
  usd?: number | null
  counterparty?: string
}

export type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night'

export type PersonaId =
  | 'trader'
  | 'builder'
  | 'giver'
  | 'collector'
  | 'explorer'
  | 'night-owl'
  | 'regular'
  | 'holder'

export interface MonthEra {
  /** 0 = January. */
  month: number
  count: number
  /** The kind of activity that led the month, or null for a silent one. */
  lead: 'sending' | 'receiving' | 'trading' | 'contracts' | 'setup' | null
}

export interface Wrapped {
  address: string
  year: number
  /** Made-up numbers for the "see an example" button. Always shown as such. */
  sample: boolean
  /** The read stopped at the page cap, so the year is not complete. */
  truncated: boolean
  /** The earliest moment the read reached, when truncated. */
  coveredFrom: string | null

  totals: {
    /** Transactions this account started. */
    transactions: number
    /** Every operation that touched the account, junk left out. */
    operations: number
    activeDays: number
  }
  first: Moment | null
  biggest: Moment | null
  money: {
    sentUsd: number
    receivedUsd: number
    sentCount: number
    receivedCount: number
    /** Moves in assets with no dollar price, which the totals leave out. */
    unpricedMoves: number
  }
  assets: AssetStat[]
  people: {
    paid: Party[]
    paidBy: Party[]
    /** Distinct accounts you sent to or were paid by. */
    unique: number
    /**
     * Accounts you paid exactly once and never heard from. Bills, airtime and
     * exchange deposits each use a fresh address, so a long list of these is
     * usually one service, not a crowd of people.
     */
    oneOffs: number
  }
  services: Service[]
  rhythm: {
    byHour: number[]
    byMonth: number[]
    partOfDay: PartOfDay
    /** Share of activity in that part of the day, 0 to 1. */
    partShare: number
    busiestDay: { date: string; count: number } | null
    /** Things done on each active day, keyed "2026-03-14" in the reader's own time zone. */
    days: Record<string, number>
    streak: { days: number; from: string; to: string } | null
    eras: MonthEra[]
  }
  trading: {
    swaps: number
    fills: number
    pairs: { pair: string; count: number }[]
  }
  contracts: {
    calls: number
    top: { address: string; count: number }[]
    distinct: number
  }
  fees: {
    xlm: number
    usd: number
    /** Transactions you paid the fee for. */
    paid: number
    /** Transactions of yours somebody else paid the fee for. */
    covered: number
  }
  junk: {
    /** Dust payments and unasked-for claimable balances. */
    count: number
    senders: number
  }
  trustlines: { added: number; removed: number }
  persona: { id: PersonaId; why: string }
}
