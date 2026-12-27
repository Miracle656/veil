'use client'

import { useState, type CSSProperties, type ReactNode } from 'react'
import type { RegionalAmounts } from '@/lib/regionalCurrency'

/**
 * The Android app, drawn from its own screens.
 *
 * The home screen with its Basic | DeFi switch, the page after a payment, the
 * three steps of a payment and the agent's answer. Sizes, colours and words are
 * the app's own (`frontend/mobile`), as it stands with real money switched on:
 * a card says "With test money" here because the app says it there. A mock that
 * shows controls the app does not have is worse than no mock, so change these
 * only alongside the app.
 *
 * They are drawn rather than screenshotted so the amounts can follow the
 * visitor's currency and no real address or balance ends up on a public page.
 */

/** The app's icons (`components/kit/Icon.tsx`). */
const PATHS = {
  back: 'M19 12H5M11 6l-6 6 6 6',
  go: 'M9 6l6 6-6 6',
  out: 'M7 17L17 7M8 7h9v9',
  down: 'M6 9l6 6 6-6',
  up: 'M12 19V5M6 11l6-6 6 6',
  home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
  services: 'M4 7h16M4 12h16M4 17h10',
  activity: 'M7 4v15M3.5 15.5L7 19l3.5-3.5M17 20V5M13.5 8.5L17 5l3.5 3.5',
  agent: 'M3.8 12a4.2 4.2 0 1 0 8.4 0 4.2 4.2 0 1 0-8.4 0M12.2 12H21M17 12v3.4M20.4 12v2.4',
  settings:
    'M4 7h8.8M17.2 7h2.8M4 17h2.8M11.2 17h8.8M12.8 7a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0M6.8 17a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0',
  eye: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM9.2 12a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0',
} as const

function Icon({ name, size = 24, weight = 1.8 }: { name: keyof typeof PATHS; size?: number; weight?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={weight} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  )
}

function Mark({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" fill={color} aria-hidden="true">
      <rect x="22" y="26" width="52" height="12" rx="6" />
      <rect x="28" y="44" width="40" height="12" rx="6" opacity=".55" />
      <rect x="34" y="62" width="28" height="12" rx="6" opacity=".28" />
    </svg>
  )
}

type Code = 'XLM' | 'USDC' | 'USDT0'

function Coin({ code, size = 40 }: { code: Code; size?: number }) {
  if (code === 'XLM') return <span className="vp-coin" style={{ width: size, height: size }} />
  return <img src={`/tokens/${code.toLowerCase()}.png`} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: '50%', flex: 'none' }} />
}

/** The width of Anton's letters at size 1, as the app measures them, so a long sum gets smaller and never wraps. */
const WIDE: Record<string, number> = { ',': 0.236, '.': 0.229, '1': 0.331, $: 0.462, '₦': 0.511, K: 0.472, S: 0.461, h: 0.505, T: 0.396, U: 0.474, F: 0.399, r: 0.347, R: 0.477, E: 0.412 }
const antonWidth = (text: string) => [...text].reduce((sum, letter) => sum + (WIDE[letter] ?? 0.494), 0)
const fit = (text: string, room: number, most: number) => Math.min(most, Math.floor(room / antonWidth(text)))

/** A sum with its coin beside it. */
function Figure({ sum, unit, size }: { sum: string; unit: string; size: number }) {
  return (
    <div className="vp-figure" style={{ fontSize: size }}>
      <span className="vp-anton">{sum}</span>
      <span className="vp-figure__unit">{unit}</span>
    </div>
  )
}

function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="vp-line">
      <span>{name}</span>
      <b>{children}</b>
    </div>
  )
}

/** Ada, who gets the money in every picture. */
const ADA = 'Ada GADA…VEIL'

const TABS = [
  ['home', 'Home'],
  ['services', 'Services'],
  ['activity', 'Activity'],
  ['agent', 'Agent'],
] as const

/** DeFi's five cards, in the app's order. `fact` is what the app writes at the end of a card with real money on. */
const CARDS = [
  { name: 'Perps', line: 'Gain or lose as a price moves', fact: 'With test money', on: 'gold' },
  { name: 'Yield', line: 'Lend dollars, earn interest', fact: 'Not open yet', on: 'teal' },
  { name: 'Other chains', line: 'Bring USDC into this wallet', fact: 'From Base', on: 'sand' },
  { name: 'Agent limits', line: 'Your agent pays only shops you pick', fact: 'With test money', on: 'lilac' },
  { name: 'Pools', line: 'Earn a share of each swap’s fee', fact: '25 XLM + 2.78 USDC', on: 'ink' },
] as const

type Mode = 'basic' | 'defi'

/** The home screen. The switch works: DeFi rises over the list of coins, as it does in the app. */
function Home({ amounts, start }: { amounts: RegionalAmounts; start: Mode }) {
  const [mode, setMode] = useState<Mode>(start)
  const size = fit(amounts.balance, 320, 120)
  const figure = {
    fontSize: size,
    '--y': `${54 + (202 - size) / 2 - size * 0.075}px`,
    '--small': 50 / size,
  } as CSSProperties
  const assets: [Code, string, string, string][] = [
    ['XLM', 'Stellar Lumens', amounts.prices.xlm, '120.00'],
    ['USDC', 'USD Coin', amounts.prices.usdc, '380.00'],
    ['USDT0', 'Tether USD', amounts.prices.usdt0, '19.66'],
  ]
  return (
    <div className="vp-home" data-mode={mode}>
      <div className="vp-top">
        <span className="vp-top__name" aria-hidden="true">
          <Mark size={26} color="#FDDA24" />
          Veil
        </span>
        <div className="vp-pill">
          <i />
          {(['basic', 'defi'] as const).map((one) => (
            <button key={one} type="button" aria-pressed={mode === one} onClick={() => setMode(one)}>
              {one === 'basic' ? 'Basic' : 'DeFi'}
            </button>
          ))}
        </div>
        <Icon name="settings" />
      </div>
      <div aria-hidden="true">
        <div className="vp-silver">
          <span className="vp-silver__label">Total balance</span>
          <span className="vp-silver__eye">
            <Icon name="eye" size={22} />
          </span>
          <span className="vp-silver__sum vp-anton" style={figure}>
            {amounts.balance}
          </span>
          <span className="vp-silver__buttons">
            <b>Send</b>
            <b>Receive</b>
          </span>
        </div>
        <div className="vp-list">
          <div className="vp-heading">Assets</div>
          {assets.map(([code, name, price, sum]) => (
            <div key={code} className="vp-asset">
              <Coin code={code} />
              <span className="vp-asset__name">
                <b>{name}</b>
                <span>{`1 ${code} is ${price}`}</span>
              </span>
              <span className="vp-asset__sum vp-anton">{sum}</span>
            </div>
          ))}
        </div>
        <div className="vp-flood">
          <span className="vp-flood__word vp-anton">DeFi</span>
          <span className="vp-flood__use">380.00 USDC to use</span>
          {CARDS.map((card, i) => (
            <div key={card.name} className={`vp-strip vp-strip--${card.on}`} style={{ top: 84 + i * 78, '--i': i } as CSSProperties}>
              <div className="vp-strip__top">
                <span className="vp-anton">{card.name}</span>
                <b>{card.fact}</b>
              </div>
              <div className="vp-strip__line">{card.line}</div>
            </div>
          ))}
        </div>
        <div className="vp-tabs">
          {TABS.map(([icon, name], i) => (
            <span key={name} className={i ? undefined : 'is-here'}>
              <Icon name={icon} weight={i ? 1.7 : 2.3} />
              {name}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

/** The page after a payment. */
function Sent() {
  return (
    <div aria-hidden="true">
      <div className="vp-head">
        <Icon name="back" />
        <span className="vp-anton">Money sent</span>
        <span className="vp-little">
          <Mark size={18} color="#0F0F0F" />
        </span>
      </div>
      <div className="vp-sheet">
        <div className="vp-heading vp-heading--sent">Ada has it</div>
        <Figure sum="20" unit="USDC" size={228} />
        <Line name="To">{ADA}</Line>
        <Line name="When">Today, 9:30 AM</Line>
        <Line name="Network fee">At most 0.01 XLM</Line>
        <Line name="You have now">360 USDC</Line>
        <span className="vp-ledger">
          <u>See it on Stellar’s ledger</u>
          <Icon name="out" size={18} weight={2} />
        </span>
        <span className="vp-button">Done</span>
      </div>
    </div>
  )
}

export type Screen = 'home' | 'defi' | 'sent'

/** A whole phone showing one screen of the app. */
export function AppPhone({ screen, amounts, label }: { screen: Screen; amounts: RegionalAmounts; label: string }) {
  return (
    <div className="vp-fit">
      <div className="vp" role="group" aria-label={label}>
        <div className="vp-screen">
          <div className="vp-status" aria-hidden="true">
            <span>9:30</span>
            <svg width="50" height="15" viewBox="0 0 50 15" fill="currentColor">
              <path d="M8.5 13.2L.4 3.6C2.600 1.500 5.400.400 8.500.400s5.900 1.100 8.100 3.200L8.500 13.200zM33.400.600v12.800H20.600L33.400.600z" />
              <rect x="42.700" y="0" width="3.600" height="1.800" rx=".6" />
              <rect x="40.500" y="1.600" width="8" height="13" rx="1.600" />
            </svg>
          </div>
          <div className="vp-island" />
          {screen === 'sent' ? <Sent /> : <Home amounts={amounts} start={screen === 'defi' ? 'defi' : 'basic'} />}
          <div className={screen === 'sent' ? 'vp-gesture vp-gesture--ink' : 'vp-gesture'} />
          <div className="vp-gloss" />
        </div>
      </div>
    </div>
  )
}

/** One piece of the payment, for the three steps. */
export function SendPiece({ step, amounts }: { step: 0 | 1 | 2; amounts: RegionalAmounts }) {
  if (step === 0) {
    return (
      <div className="vp-ui" aria-hidden="true">
        <div className="vp-heading">Who is it for?</div>
        <div className="vp-field">ada</div>
        {[
          ['Ada', 'GADA…VEIL'],
          ['Adaeze', 'GBZE…Q4TM'],
        ].map(([name, address]) => (
          <div key={name} className="vp-person">
            <b>{name}</b>
            <span>{address}</span>
            <Icon name="go" size={20} />
          </div>
        ))}
      </div>
    )
  }
  if (step === 1) {
    return (
      <div className="vp-ui" aria-hidden="true">
        <div className="vp-between">
          <b>Amount</b>
          <span className="vp-pick">
            <Coin code="USDC" size={24} />
            <b>USDC</b>
            <Icon name="down" size={18} weight={2} />
          </span>
        </div>
        <Figure sum="20" unit="USDC" size={112} />
        <div className="vp-under">
          <span>≈ {amounts.transfer}</span>
          <span>380 USDC available</span>
        </div>
        <div className="vp-parts">
          {['25%', '50%', '75%', 'Max'].map((part) => (
            <span key={part}>{part}</span>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="vp-ui" aria-hidden="true">
      <div className="vp-between">
        <div className="vp-heading">Check it</div>
        <span className="vp-pick">
          <b>Change it</b>
        </span>
      </div>
      <Line name="To">{ADA}</Line>
      <Line name="Network fee">At most 0.01 XLM</Line>
      <Line name="You keep">360 USDC</Line>
      <span className="vp-button">Confirm with your passkey</span>
    </div>
  )
}

export type Turn = { ask: string; reply: string; button?: string }

/** The agent's page: what was asked, what it answered, and the payment it filled in. */
export function AgentThread({ turns, placeholder, amounts }: { turns: Turn[]; placeholder: string; amounts: RegionalAmounts }) {
  return (
    <div className="vp-ui vp-agent" aria-hidden="true">
      <div className="vp-agent__head vp-anton">Agent</div>
      <div className="vp-agent__page">
        {turns.map((turn) => (
          <div key={turn.ask} className="vp-turn">
            <div className="vp-heading">{turn.ask}</div>
            <div className="vp-said">{turn.reply.replace('{balance}', amounts.balance)}</div>
            {turn.button ? <span className="vp-button">{turn.button}</span> : null}
          </div>
        ))}
        <div className="vp-ask">
          {placeholder}
          <i>
            <Icon name="up" size={22} weight={2.2} />
          </i>
        </div>
      </div>
    </div>
  )
}
