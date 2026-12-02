import type { RegionalAmounts } from '@/lib/regionalCurrency'

/**
 * The Android app, drawn from its own screens.
 *
 * These are ports of the screens built for the demo film, which were taken
 * from the mobile app's styles: the silver balance card with Send and Receive
 * inside it, the Pay-for row (Buy, Airtime, Cash out, More), the asset
 * list with the app's own token logos, the five-tab bar with the raised centre button, and the send form
 * with its slide-to-send control. A mock that shows controls the app does not
 * have is worse than no mock, so change these only alongside the app.
 *
 * They are drawn rather than screenshotted so the amounts can follow the
 * visitor's currency and no real address or balance ends up on a public page.
 * The markup is fixed strings plus our own formatted amounts, which is why it
 * is safe to set as HTML.
 */

const mark = (size: number, c: string) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 96 96"><rect x="22" y="26" width="52" height="12" rx="6" fill="${c}"/><rect x="28" y="44" width="40" height="12" rx="6" fill="${c}" opacity=".5"/><rect x="34" y="62" width="28" height="12" rx="6" fill="${c}" opacity=".22"/></svg>`

const ico = (d: string, size = 22, c = 'currentColor', sw = 1.75, fill = 'none') =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="${c}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`

const I = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  send: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  recv: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  plane: '<path d="M21 3L3 10.5l7 2.5 2.5 7L21 3z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1" fill="currentColor"/>',
  yield: '<path d="M7 5v14M10 8.5C10 7 8.7 6.5 7 6.5S4 7.2 4 9s1.5 2.3 3 2.6 3 .8 3 2.6-1.3 2.5-3 2.5-3-.5-3-2"/><path d="M14 18l6-12"/><circle cx="14.5" cy="7.5" r="1.5"/><circle cx="19.5" cy="16.5" r="1.5"/>',
  agent: '<rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 8V4.5"/><circle cx="12" cy="3.5" r="1"/><circle cx="9.5" cy="13" r="1" fill="currentColor"/><circle cx="14.5" cy="13" r="1" fill="currentColor"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>',
  phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.5h2"/>',
  card: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M3 10.5h18"/>',
  bank: '<path d="M4 10l8-5 8 5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3.5 19h17"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8"/>',
  chev: '<path d="M6 9l6 6 6-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M7 12h10"/>',
  users: '<circle cx="9" cy="9" r="3"/><path d="M3.5 19c.6-3 2.8-4.5 5.500-4.500s4.900 1.500 5.500 4.500"/><circle cx="17" cy="9.5" r="2.3"/><path d="M16 14.6c2.3.2 4 1.600 4.500 4.400"/>',
}

/** The app's own token logos, copied from `frontend/mobile/assets/tokens`. */
const tokenIcon = (code: 'xlm' | 'usdc' | 'usdt0', s = 38) =>
  `<img src="/tokens/${code}.png" alt="" width="${s}" height="${s}" style="width:${s}px;height:${s}px;border-radius:50%;display:block;flex:none" />`

const STATUS =
  '<svg width="17" height="14" viewBox="0 0 17 14"><path d="M8.5 13.2L.4 3.6C2.6 1.5 5.400.4 8.500.4s5.900 1.100 8.100 3.200L8.500 13.200z" fill="#fff"/></svg>' +
  '<svg width="14" height="14" viewBox="0 0 14 14"><path d="M13.4.6v12.800H.600L13.400.600z" fill="#fff"/></svg>' +
  '<svg width="9" height="15" viewBox="0 0 9 15"><rect x="2.7" y="0" width="3.6" height="1.8" rx=".6" fill="#fff"/><rect x=".5" y="1.6" width="8" height="13" rx="1.6" fill="#fff"/></svg>'

function tabBar() {
  const item = (icon: string, label: string, on = false) =>
    `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:5px;padding:2px 0;color:${on ? 'var(--gold)' : 'var(--faint)'}">${ico(icon, 22, 'currentColor', on ? 2 : 1.6)}<span style="font-size:10px;font-weight:${on ? 600 : 400}">${label}</span></div>`
  return `<div style="position:absolute;left:0;right:0;bottom:0;padding:8px 16px 24px"><div style="display:flex;border-radius:999px;background:rgba(22,22,22,.97);border:1px solid var(--border);padding:10px 8px;box-shadow:0 6px 18px rgba(0,0,0,.18)">
    ${item(I.wallet, 'Wallet', true)}${item(I.yield, 'Earn')}
    <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:5px"><div style="width:50px;height:50px;border-radius:25px;background:var(--gold);margin-top:-28px;margin-bottom:2px;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 12px rgba(0,0,0,.3)">${ico(I.plus, 24, '#0F0F0F', 2.6)}</div><span style="font-size:10px;font-weight:600;color:var(--gold)">More</span></div>
    ${item(I.agent, 'Agent')}${item(I.gear, 'Settings')}</div></div>`
}

const header = (title: string) =>
  `<div class="vp-fh"><div class="vp-back">${ico(I.back, 22, 'rgba(246,247,248,.62)')}</div><h4>${title}</h4></div>`

/**
 * One side of the balance card. The app's card flips on a tap: the whole
 * wallet in the visitor's currency on the front, the XLM balance on the back,
 * with Send and Receive on both (`SilverBalanceCard.tsx`).
 */
const face = (label: string, big: string, sub: string, cls: string) =>
  `<span class="vp-face${cls}"><span class="vp-face__shine"></span>
    <span class="vp-row" style="position:relative"><span style="font-weight:600;font-size:11px;letter-spacing:1.2px;color:rgba(15,15,15,.55)">${label}</span><span style="display:flex;gap:12px;align-items:center">${ico(I.eye, 18, 'rgba(15,15,15,.55)')}${mark(26, '#0F0F0F')}</span></span>
    <span class="vp-lora" style="display:block;position:relative;font-size:44px;color:#0F0F0F;margin-top:10px">${big}</span>
    <span class="vp-mono" style="display:block;position:relative;font-size:12px;color:rgba(15,15,15,.6);margin-top:12px">${sub}</span>
    <span style="position:relative;display:flex;gap:10px;padding-top:16px">
      <span style="flex:1;background:#0F0F0F;border-radius:999px;padding:9px 0;display:flex;justify-content:center;align-items:center;gap:6px;color:#FDDA24;font-weight:600;font-size:13px">${ico(I.plane, 15, '#FDDA24', 1.75, '#FDDA24')}Send</span>
      <span style="flex:1;border:1.5px solid rgba(15,15,15,.55);border-radius:999px;padding:7.5px 0;display:flex;justify-content:center;align-items:center;gap:6px;color:#0F0F0F;font-weight:600;font-size:13px">${ico(I.recv, 15, '#0F0F0F')}Receive</span>
    </span>
  </span>`

function home(a: RegionalAmounts) {
  const pay: [keyof typeof I, string, string, boolean][] = [
    ['card', 'Buy', 'With naira', true],
    ['phone', 'Airtime', 'All networks', false],
    ['bank', 'Cash out', 'To any bank', false],
    ['grid', 'More', 'All services', true],
  ]
  const holdings: ['xlm' | 'usdc' | 'usdt0', string, string, string, string][] = [
    ['xlm', 'Lumens', 'XLM', '120', a.holdings.xlm],
    ['usdc', 'USD Coin', 'USDC', '380', a.holdings.usdc],
    ['usdt0', 'Tether USD', 'USDT0', '19.66', a.holdings.usdt0],
  ]
  return `<div style="padding:12px 20px 140px;display:flex;flex-direction:column;gap:22px">
    <div class="vp-row" style="padding:0 4px;margin-bottom:6px">
      <div style="display:flex;align-items:center;gap:10px">${mark(22, '#FDDA24')}<span class="vp-anton" style="font-size:15px;letter-spacing:1.2px;color:var(--gold)">VEIL</span></div>
      <div style="display:flex;align-items:center;gap:6px"><div class="vp-mono" style="border:1px solid var(--border);background:var(--md);border-radius:999px;padding:5px 14px;font-size:13px;color:var(--gold)">CDVEIL…7QDEMO</div><div style="width:26px;height:26px;border-radius:50%;border:1px solid var(--border);background:var(--md);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:12px;color:var(--gold)">G</div></div>
    </div>
    <label class="vp-flip"><input type="checkbox" class="vp-flip__cb" aria-label="Flip the balance card" /><span class="vp-flip__in">${face('TOTAL BALANCE', a.balance, '380 USDC · 120 XLM · 19.66 USDT0', '')}${face('XLM', '120 XLM', '≈ ' + a.holdings.xlm, ' vp-face--back')}</span></label>
    <div style="background:var(--surface);border-radius:20px;padding:14px 14px 12px">
      <div style="font-weight:600;font-size:11px;letter-spacing:1.4px;color:var(--gold);padding:0 4px 6px">PAY FOR</div>
      <div style="display:flex">${pay
        .map(
          ([i, l, h, on]) =>
            `<div style="width:25%;display:flex;flex-direction:column;align-items:center;gap:6px;padding:12px 0"><div style="width:44px;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:${on ? 'rgba(253,218,36,.08)' : 'var(--md)'};border:1px solid ${on ? 'rgba(253,218,36,.22)' : 'var(--border)'};color:${on ? 'var(--gold)' : 'var(--text)'}">${ico(I[i], 20)}</div><span style="font-weight:500;font-size:13px;color:${on ? 'var(--gold)' : 'var(--text)'}">${l}</span><span style="font-size:10px;color:var(--faint)">${h}</span></div>`,
        )
        .join('')}</div>
    </div>
    <div style="background:var(--surface);border-radius:20px;padding:12px 18px 6px">
      <div style="font-weight:600;font-size:11px;letter-spacing:1.4px;color:var(--gold);padding:4px 0">ASSETS</div>
      ${holdings
        .map(
          ([code, name, sym, bal, fiat], n) =>
            `<div class="vp-row" style="padding:13px 0;${n ? 'border-top:1px solid var(--border)' : ''}"><div style="display:flex;align-items:center;gap:12px">${tokenIcon(code)}<div><div style="font-weight:500;font-size:15px;color:var(--text)">${name}</div><div style="font-size:12px;color:var(--faint);margin-top:2px">${sym}</div></div></div><div style="text-align:right"><div class="vp-mono" style="font-size:15px;color:var(--text)">${bal}</div><div style="font-size:12px;color:var(--faint);margin-top:2px">${fiat}</div></div></div>`,
        )
        .join('')}
      <div style="display:flex;align-items:center;gap:12px;padding:13px 0;border-top:1px solid var(--border)"><div style="width:38px;height:38px;border-radius:19px;border:1px solid var(--border);background:var(--md);display:flex;align-items:center;justify-content:center;font-weight:600;font-size:20px;color:var(--gold)">+</div><div><div style="font-weight:500;font-size:15px;color:var(--text)">Add an asset</div><div style="font-size:12px;color:var(--faint);margin-top:2px">USDC, USDT0, EURC and more</div></div></div>
    </div>
  </div>${tabBar()}`
}

const assetCard = () =>
  `<div class="vp-card vp-row"><div style="display:flex;align-items:center;gap:12px">${tokenIcon('usdc', 34)}<div><div style="font-weight:600;font-size:15px">USDC</div><div class="vp-mono" style="font-size:12px;color:var(--faint);margin-top:1px">380.00 available</div></div></div>${ico(I.chev, 18, 'rgba(246,247,248,.35)')}</div>`

const amountCard = (a: RegionalAmounts) =>
  `<div class="vp-card" style="text-align:center;padding:22px 16px 14px">
    <div><span class="vp-lora" style="font-size:46px;line-height:52px;color:var(--strong)">16.08</span><span style="font-weight:600;font-size:18px;color:var(--sec);margin-left:8px">USDC</span></div>
    <div class="vp-mono" style="font-size:14px;color:var(--muted);margin-top:8px">≈ ${a.transfer}</div>
    <div style="font-size:12px;color:var(--faint);margin-top:14px">Balance 380.00 USDC</div>
    <div style="display:flex;gap:6px;justify-content:center;margin-top:10px">${['25%', '50%', '75%', 'Max'].map((c) => `<span style="border:1px solid var(--border);border-radius:100px;padding:5px 12px;font-weight:600;font-size:11px;color:var(--muted)">${c}</span>`).join('')}</div>
  </div>`

const toCard = () =>
  `<div class="vp-card vp-row"><span class="vp-mono" style="font-size:15px;color:var(--text)">ada*useveilapp.xyz</span><span style="display:flex;gap:8px">${(['scan', 'users'] as const).map((i) => `<span style="width:30px;height:30px;border-radius:15px;background:var(--md);border:1px solid var(--border);display:flex;align-items:center;justify-content:center">${ico(I[i], 16, 'rgba(246,247,248,.62)')}</span>`).join('')}</span></div>`

const feeRow = () =>
  `<div class="vp-row" style="padding:0 4px"><span style="font-size:13px;color:var(--muted)">Network fee</span><span style="font-weight:500;font-size:13px;color:var(--pos)">Sponsored</span></div>`

/** `live` plays the slide once every four seconds; otherwise it rests. */
const slider = (live: boolean) =>
  `<div class="vp-slide${live ? ' is-live' : ''}"><div class="vp-slide__fill"></div><div class="vp-slide__lb">Slide to send</div><div class="vp-slide__ok">${ico(I.check, 20, '#0F0F0F', 2.6)}Payment sent</div><div class="vp-slide__th">${ico(I.send, 22, '#0F0F0F', 2.2)}</div></div>`

function send(a: RegionalAmounts) {
  return `<div style="padding:16px 24px 40px">
    ${header('Send')}
    <div class="vp-lab">Asset</div>${assetCard()}
    <div class="vp-lab">Amount</div>${amountCard(a)}
    <div class="vp-lab">To</div>${toCard()}
    <div style="height:18px"></div>${feeRow()}
    <div style="height:28px"></div>${slider(false)}
  </div>`
}

function Markup({ html, className, label }: { html: string; className: string; label?: string }) {
  return <div className={className} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} dangerouslySetInnerHTML={{ __html: html }} />
}

/** A whole phone showing one screen of the app. */
export function AppPhone({ screen, amounts, label }: { screen: 'home' | 'send'; amounts: RegionalAmounts; label: string }) {
  const body = screen === 'home' ? home(amounts) : send(amounts)
  const html = `<div class="vp-screen"><div class="vp-status"><span>9:30</span><span class="vp-status__r">${STATUS}</span></div><div class="vp-island"></div><div class="vp-sc">${body}</div><div class="vp-gesture"></div><div class="vp-gloss"></div></div>`
  return (
    <div className="vp-fit">
      <div className="vp" role="group" aria-label={label} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )
}

/** One piece of the send screen, for the three steps. */
export function SendPiece({ step, amounts }: { step: 0 | 1 | 2; amounts: RegionalAmounts }) {
  const html =
    step === 0
      ? `<div class="vp-lab" style="margin-top:0">To</div>${toCard()}<div class="vp-lab">Asset</div>${assetCard()}`
      : step === 1
        ? `<div class="vp-lab" style="margin-top:0">Amount</div>${amountCard(amounts)}<div style="height:16px"></div>${feeRow()}`
        : `<div class="vp-card" style="display:grid;gap:12px"><div class="vp-row"><span style="font-size:13px;color:var(--muted)">To</span><span class="vp-mono" style="font-size:14px">ada*useveilapp.xyz</span></div><div class="vp-row"><span style="font-size:13px;color:var(--muted)">Amount</span><span class="vp-mono" style="font-size:14px">16.08 USDC</span></div><div class="vp-row"><span style="font-size:13px;color:var(--muted)">Network fee</span><span style="font-weight:500;font-size:13px;color:var(--pos)">Sponsored</span></div></div><div style="height:22px"></div>${slider(true)}`
  return <Markup className="vp-ui" html={html} />
}

/** The assistant's thread: a request, and a prepared payment waiting for approval. */
export function AgentThread({ ask, reply, cardLabel, cardLine, cardSub, button }: { ask: string; reply: string; cardLabel: string; cardLine: string; cardSub: string; button: string }) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
  const html = `<div style="display:flex;flex-direction:column;gap:14px">
    <div style="align-self:flex-end;max-width:86%;border-radius:18px 18px 4px 18px;border:1px solid rgba(253,218,36,.18);background:rgba(253,218,36,.08);padding:14px 16px;font-size:16px;line-height:24px">${esc(ask)}</div>
    <div style="align-self:flex-start;max-width:90%;border-radius:18px 18px 18px 4px;border:1px solid var(--border);background:var(--md);padding:14px 16px;font-size:16px;line-height:24px">
      <div>${esc(reply)}</div>
      <div style="background:var(--md);border:1px solid var(--border);border-radius:16px;padding:16px;margin-top:12px;display:flex;flex-direction:column;gap:8px">
        <div class="vp-anton" style="font-size:12px;letter-spacing:1px;color:var(--gold)">${esc(cardLabel)}</div>
        <div style="font-weight:500;font-size:16px;line-height:22px">${esc(cardLine)}</div>
        <div style="font-size:13px;color:var(--muted)">${esc(cardSub)}</div>
      </div>
      <div style="background:var(--gold);border-radius:100px;padding:14px 0;text-align:center;font-weight:600;font-size:15px;color:var(--on);margin-top:12px">${esc(button)}</div>
    </div>
    <div style="background:var(--surface);border:1px solid var(--border);border-radius:26px;padding:14px 16px 10px;display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:6px">
      <div style="font-size:16px;line-height:22px;color:var(--faint)">Ask about balances, rates, or a payment</div>
      <div style="flex:none;width:38px;height:38px;border-radius:19px;background:var(--md);display:flex;align-items:center;justify-content:center;color:var(--faint)">${ico(I.up, 20, 'currentColor', 2.6)}</div>
    </div>
  </div>`
  return <Markup className="vp-ui vp-thread" html={html} />
}
