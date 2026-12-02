'use client'

import { useState, type FormEvent } from 'react'
import Link from 'next/link'
import { ArrowLeftRight, ArrowUpRight, Check, ChevronsRight, Download, Fingerprint, Landmark, Menu, Smartphone, Sprout, Wallet, X } from 'lucide-react'
import CodeBlock from '@/components/ui/code-block'
import HtmlLang from '@/components/HtmlLang'
import { supabase } from '@/lib/supabase'
import { DOCS_URL, REPO_URL, WALLET_URL } from '@/lib/site'
import { getMessages, localePath, type Locale, type Messages } from '@/lib/i18n'
import { useRegionalCurrency } from '@/lib/regionalCurrency'
import { ConfirmScreen, HomeScreen, Phone } from './home/PhoneScreens'
import { QrGlyph } from './home/Qr'

/**
 * The home page.
 *
 * It answers, in order, the questions a stranger arrives with: what is this,
 * what does using it look like, what else does it do, can I trust it, how do I
 * get it. Every section has one job and shows a piece of the product doing it.
 *
 * Three things are deliberately absent. Nothing fades in as you scroll: a page
 * whose sections are invisible until they animate reads as empty to anyone
 * moving fast, and to every crawler. No section carries a small label above its
 * heading or a status pill on its cards. And there is one main action, worded
 * the same everywhere it appears.
 */

type Home = Messages['home']

function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true">
      <rect x="22" y="26" width="52" height="12" rx="6" fill="#FDDA24" />
      <rect x="28" y="44" width="40" height="12" rx="6" fill="#FDDA24" opacity="0.5" />
      <rect x="34" y="62" width="28" height="12" rx="6" fill="#FDDA24" opacity="0.22" />
    </svg>
  )
}

function Header({ t, locale }: { t: Home; locale: Locale }) {
  const [open, setOpen] = useState(false)
  const other: Locale = locale === 'es' ? 'en' : 'es'
  const links = [
    { label: t.nav.send, href: '#send' },
    { label: t.nav.features, href: '#features' },
    { label: t.nav.security, href: '#security' },
    { label: t.nav.developers, href: '#developers' },
    // Product pages are English only for now, so every locale links the same ones.
    { label: t.nav.products, href: '/products' },
  ]
  const language = (
    <Link href={localePath(other, '/')} hrefLang={other} aria-label={other === 'es' ? 'Ver en español' : 'View in English'}>
      {other === 'es' ? 'Español' : 'English'}
    </Link>
  )

  return (
    <header className="vh-nav">
      <div className="vh-wrap">
        <div className="vh-nav__row">
          <a href={localePath(locale, '/')} className="vh-mark">
            <Mark />
            Veil
          </a>
          <nav className="vh-nav__links" aria-label="Main">
            {links.map((l) => (
              <a key={l.href} href={l.href}>
                {l.label}
              </a>
            ))}
          </nav>
          <div className="vh-nav__side">
            {language}
            <a href={DOCS_URL}>{t.nav.docs}</a>
            <a href={WALLET_URL} className="vh-btn vh-btn--sm">
              {t.action}
            </a>
          </div>
          <button type="button" className="vh-nav__toggle" aria-expanded={open} aria-label={open ? t.nav.close : t.nav.menu} onClick={() => setOpen((v) => !v)}>
            {open ? <X size={24} strokeWidth={1.75} /> : <Menu size={24} strokeWidth={1.75} />}
          </button>
        </div>
        {open && (
          <nav className="vh-nav__sheet" aria-label="Main">
            {links.map((l) => (
              <a key={l.href} href={l.href} onClick={() => setOpen(false)}>
                {l.label}
              </a>
            ))}
            <a href={DOCS_URL}>{t.nav.docs}</a>
            {language}
            <a href={WALLET_URL} className="vh-btn">
              {t.action}
            </a>
          </nav>
        )}
      </div>
    </header>
  )
}

function Hero({ t }: { t: Home }) {
  const amounts = useRegionalCurrency()
  return (
    <section className="vh-hero vh-dark">
      <div className="vh-wrap vh-hero__grid">
        <div className="vh-hero__text vh-enter">
          <h1>
            {t.hero.h1a} <em>{t.hero.h1b}</em>
          </h1>
          <p className="vh-lead">{t.hero.lead}</p>
          <div className="vh-btns">
            <a href={WALLET_URL} className="vh-btn">
              {t.action}
            </a>
            <a href="/app" className="vh-btn vh-btn--line">
              <Download size={18} strokeWidth={2} aria-hidden="true" />
              {t.android}
            </a>
          </div>
          <ul className="vh-facts">
            {t.hero.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
        <div className="vh-phones vh-enter">
          <Phone tall>
            <HomeScreen amounts={amounts} />
          </Phone>
          <Phone>
            <ConfirmScreen amounts={amounts} />
          </Phone>
        </div>
      </div>
    </section>
  )
}

function Send({ t }: { t: Home }) {
  const amounts = useRegionalCurrency()
  const ui = t.send.ui
  const fragments = [
    <>
      <span className="vh-ui-label">{ui.recent}</span>
      <div className="vh-ui-row is-on">
        <span className="vh-ui-who">
          <span className="vh-ui-av">A</span>
          <span>
            <b>Adaeze</b>
            <span>adaeze*veil.xyz</span>
          </span>
        </span>
        <Check size={18} strokeWidth={2.5} color="#FDDA24" aria-hidden="true" />
      </div>
      <div className="vh-ui-row">
        <span className="vh-ui-who">
          <span className="vh-ui-av is-teal">T</span>
          <span>
            <b>Tunde</b>
            <span>tunde*veil.xyz</span>
          </span>
        </span>
      </div>
    </>,
    <>
      <span className="vh-ui-label" style={{ textAlign: 'center' }}>
        {ui.amount}
      </span>
      <div className="vh-ui-amount">{amounts.transfer}</div>
      <div>
        <div className="vh-ui-kv">
          <span>{ui.receive}</span>
          <span>{amounts.transfer}</span>
        </div>
        <div className="vh-ui-kv">
          <span>{ui.fee}</span>
          <span className="is-teal">{ui.feeValue}</span>
        </div>
      </div>
    </>,
    <>
      <div>
        <div className="vh-ui-kv" style={{ borderTop: 0 }}>
          <span>{ui.to}</span>
          <span>Adaeze</span>
        </div>
        <div className="vh-ui-kv">
          <span>{ui.arrives}</span>
          <span>{ui.arrivesValue}</span>
        </div>
      </div>
      <div className="vh-slide" aria-hidden="true">
        <span className="vh-slide__fill" />
        <span className="vh-slide__knob">
          <ChevronsRight size={22} strokeWidth={2.25} />
        </span>
        <span className="vh-slide__a">{ui.slide}</span>
        <span className="vh-slide__b">
          <Check size={18} strokeWidth={2.5} />
          {ui.sent}
        </span>
      </div>
    </>,
  ]

  return (
    <section id="send" className="vh-sec vh-light">
      <div className="vh-wrap">
        <div className="vh-head">
          <h2>{t.send.title}</h2>
          <p className="vh-lead">{t.send.body}</p>
        </div>
        <div className="vh-grid3">
          {t.send.steps.map((step, i) => (
            <article key={step.title} className="vh-card vh-step">
              <div className="vh-step__ui" aria-hidden="true">
                {fragments[i]}
              </div>
              <div className="vh-step__txt">
                <span className="vh-step__n">{i + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  )
}

const FEATURE_ICONS = [Sprout, ArrowLeftRight, Wallet, Smartphone, Landmark, Fingerprint]

function Features({ t }: { t: Home }) {
  return (
    <section id="features" className="vh-sec vh-dark">
      <div className="vh-wrap">
        <div className="vh-head">
          <h2>{t.features.title}</h2>
        </div>
        <div className="vh-grid3">
          {t.features.items.map((item, i) => {
            const Icon = FEATURE_ICONS[i]
            return (
              <article key={item.title} className="vh-card">
                <span className="vh-card__icon">
                  <Icon size={22} strokeWidth={1.75} aria-hidden="true" />
                </span>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </article>
            )
          })}
        </div>
      </div>
    </section>
  )
}

function Agent({ t }: { t: Home }) {
  const amounts = useRegionalCurrency()
  const fill = (s: string) => s.replace('{largeAmount}', amounts.largeAmount).replace('{smallAmount}', amounts.smallAmount)
  return (
    <section id="agent" className="vh-sec vh-sand">
      <div className="vh-wrap vh-split">
        <div className="vh-split__text">
          <h2>{t.agent.title}</h2>
          <p className="vh-lead">{t.agent.body}</p>
          <ul className="vh-list">
            {t.agent.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
        <div className="vh-chat" aria-hidden="true">
          <div className="vh-chat__ask">{fill(t.agent.ask)}</div>
          <div className="vh-chat__reply">{t.agent.reply}</div>
          <div className="vh-queue">
            <div className="vh-queue__label">{t.agent.queueLabel}</div>
            {t.agent.queue.map((q) => (
              <div key={q.title} className="vh-queue__row">
                <span>
                  <b>{fill(q.title)}</b>
                  <small>{q.sub}</small>
                </span>
                <span className="vh-queue__btn">{t.agent.sign}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Security({ t }: { t: Home }) {
  return (
    <section id="security" className="vh-sec vh-dark">
      <div className="vh-wrap vh-split">
        <div className="vh-split__text">
          <h2>{t.security.title}</h2>
          <p className="vh-lead">{t.security.body}</p>
          <p>
            <a href={`${DOCS_URL}/threat-model`} className="vh-link">
              {t.security.link}
              <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" />
            </a>
          </p>
        </div>
        <div className="vh-grid2">
          {t.security.items.map((item) => (
            <div key={item.title} className="vh-point">
              <h3>{item.title}</h3>
              <p>{item.body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function Mobile({ t }: { t: Home }) {
  const amounts = useRegionalCurrency()
  const [email, setEmail] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!email.trim()) return
    setState('sending')
    try {
      const { error } = await supabase.from('waitlist').insert({ email: email.trim().toLowerCase() })
      // 23505 is "already on the list", which is the outcome they asked for.
      if (error && error.code !== '23505') throw error
      setState('sent')
    } catch {
      setState('error')
    }
  }

  return (
    <section id="mobile" className="vh-sec vh-gold">
      <div className="vh-wrap vh-split">
        <div className="vh-split__text">
          <h2>{t.mobile.title}</h2>
          <p className="vh-lead">{t.mobile.body}</p>
          <ul className="vh-list">
            {t.mobile.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <div className="vh-btns" style={{ alignItems: 'center', gap: 28 }}>
            <a href="/app" className="vh-btn vh-btn--ink">
              <Download size={18} strokeWidth={2} aria-hidden="true" />
              {t.android}
            </a>
            <span className="vh-qr">
              <span>
                <QrGlyph />
              </span>
              <span>{t.mobile.qr}</span>
            </span>
          </div>
          <form className="vh-form" onSubmit={submit}>
            <label htmlFor="vh-email">{t.mobile.iphoneTitle}</label>
            <p>{t.mobile.iphoneBody}</p>
            {state === 'sent' ? (
              <p className="vh-form__msg" role="status">
                {t.mobile.sent}
              </p>
            ) : (
              <div className="vh-form__row">
                <input
                  id="vh-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder={t.mobile.emailLabel}
                  aria-label={t.mobile.emailLabel}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button type="submit" className="vh-btn vh-btn--line" disabled={state === 'sending'}>
                  {state === 'sending' ? t.mobile.sending : t.mobile.emailButton}
                </button>
              </div>
            )}
            {state === 'error' && (
              <p className="vh-form__msg" role="alert">
                {t.mobile.error}
              </p>
            )}
          </form>
        </div>
        <div className="vh-mobile__phone">
          <Phone tall>
            <HomeScreen amounts={amounts} />
          </Phone>
        </div>
      </div>
    </section>
  )
}

function Developers({ t }: { t: Home }) {
  return (
    <section id="developers" className="vh-sec vh-light">
      <div className="vh-wrap vh-split">
        <div className="vh-split__text">
          <h2>{t.developers.title}</h2>
          <p className="vh-lead">{t.developers.body}</p>
          <ul className="vh-list">
            {t.developers.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p>
            <a href={DOCS_URL} className="vh-link">
              {t.developers.link}
              <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" />
            </a>
          </p>
        </div>
        <div className="vh-code">
          <CodeBlock />
        </div>
      </div>
    </section>
  )
}

function Questions({ t }: { t: Home }) {
  return (
    <section id="questions" className="vh-sec vh-dark">
      <div className="vh-wrap vh-split">
        <div className="vh-split__text">
          <h2>{t.faq.title}</h2>
          <p>
            <a href={DOCS_URL} className="vh-link">
              {t.faq.more}
              <ArrowUpRight size={18} strokeWidth={2} aria-hidden="true" />
            </a>
          </p>
        </div>
        <div className="vh-faq">
          {t.faq.items.map((item, i) => (
            <details key={item.q} open={i === 0}>
              <summary>
                {item.q}
                <i aria-hidden="true" />
              </summary>
              <p>{item.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}

function Close({ t, locale }: { t: Home; locale: Locale }) {
  return (
    <footer className="vh-close">
      <div className="vh-wrap">
        <div className="vh-close__top">
          <h2>{t.close.title}</h2>
          <p className="vh-lead">{t.close.body}</p>
          <div className="vh-btns">
            <a href={WALLET_URL} className="vh-btn">
              {t.action}
            </a>
            <a href="/app" className="vh-btn vh-btn--line">
              <Download size={18} strokeWidth={2} aria-hidden="true" />
              {t.android}
            </a>
          </div>
        </div>
        <div className="vh-foot">
          <a href={localePath(locale, '/')} className="vh-mark">
            <Mark />
            Veil
          </a>
          <nav aria-label="Veil">
            <a href={DOCS_URL}>{t.footer.docs}</a>
            <a href={REPO_URL}>{t.footer.github}</a>
            <a href="https://x.com/veilonstellar">{t.footer.x}</a>
            <Link href="/wrapped">{t.footer.wrapped}</Link>
            <a href="https://stellar.org">{t.footer.stellar}</a>
          </nav>
          <nav aria-label="Legal">
            <Link href="/privacy">{t.footer.privacy}</Link>
            <Link href="/terms">{t.footer.terms}</Link>
          </nav>
        </div>
        <p style={{ marginTop: 24, fontSize: '0.875rem', color: 'var(--muted)' }}>
          © {new Date().getFullYear()} Divinity Labs Limited (RC 10031131). {t.footer.legal}
        </p>
      </div>
    </footer>
  )
}

export default function LandingPage({ locale }: { locale: Locale }) {
  const t = getMessages(locale).home

  return (
    <div lang={locale} className="vh">
      <HtmlLang locale={locale} />
      <Header t={t} locale={locale} />
      <main>
        <Hero t={t} />
        <Send t={t} />
        <Features t={t} />
        <Agent t={t} />
        <Security t={t} />
        <Mobile t={t} />
        <Developers t={t} />
        <Questions t={t} />
      </main>
      <Close t={t} locale={locale} />
    </div>
  )
}
