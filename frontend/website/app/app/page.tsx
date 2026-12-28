import type { Metadata } from 'next'
import { banner, socialMetadata } from '@/lib/metadata'
import { Download } from 'lucide-react'
import { DefiSection, HomePhone, Shout, SiteShell } from '@/components/home/ProductPage'

/**
 * The install page behind every "Download for Android" and the QR on the
 * landing page.
 *
 * Both used to point at `/app`, which did not exist — the button did nothing
 * and the QR, labelled "Scan to install", was a hand-drawn pattern that
 * decoded to nothing at all.
 *
 * The button links to a fixed-name asset, `veil.apk`, which the release
 * workflow uploads beside the versioned one. GitHub redirects
 * `releases/latest/download/veil.apk` to the newest release itself, so the link
 * is right the moment a build is published and nothing here can make it stale.
 *
 * It used to take the link from the GitHub API at render time. That answer is
 * cached, and a refresh that fails keeps the old one: on 2026-11-12 this page
 * was still handing out build 26 a day after build 28 shipped, and a new user
 * installed it twice and hit a bug 28 had fixed. The API is now used only for
 * the label next to the button (build number and size), where being an hour
 * behind costs nothing.
 */

const RELEASES = 'https://github.com/Miracle656/veil/releases'
const API = 'https://api.github.com/repos/Miracle656/veil/releases/latest'
const LATEST_APK = `${RELEASES}/latest/download/veil.apk`

const TITLE = 'Veil for Android'
const DESCRIPTION =
  'Download the Veil Android app. The whole wallet on your phone: open it with your passkey, spend in naira and cash out to your bank.'

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: '/app' },
  ...socialMetadata({ title: TITLE, description: DESCRIPTION, path: '/app', image: banner('android', TITLE) }),
}

// An hour is far shorter than the gap between builds, and keeps this page well
// inside GitHub's unauthenticated rate limit however much traffic it sees.
export const revalidate = 3600

type Release = {
  tag_name?: string
  name?: string
  published_at?: string
  assets?: { name?: string; browser_download_url?: string; size?: number }[]
}

/** Build number and size for the label. Never the download link. */
async function latestApk() {
  try {
    const res = await fetch(API, {
      headers: { Accept: 'application/vnd.github+json' },
      next: { revalidate },
    })
    if (!res.ok) return null
    const release = (await res.json()) as Release
    const apk = release.assets?.find((a) => a.name?.endsWith('.apk'))
    if (!apk) return null
    return {
      // Megabytes, because a number of bytes means nothing to someone deciding
      // whether to start this download on mobile data.
      mb: apk.size ? Math.round(apk.size / 1e5) / 10 : null,
      version: release.name ?? release.tag_name ?? null,
      published: release.published_at ?? null,
    }
  } catch {
    // The page works without it: the button does not depend on this.
    return null
  }
}

const STEPS = [
  {
    title: 'Tap download',
    body: 'The file is an APK, the standard Android install package. It is signed with the same key every time, so it installs over any Veil you already have without touching your wallet or your passkey.',
  },
  {
    title: 'Allow the install',
    body: 'Android will ask whether to allow installs from your browser. It asks that for every app that does not come from the Play Store, and you can turn the permission back off straight afterwards.',
  },
  {
    title: 'Open it and make your passkey',
    body: 'There is no seed phrase to write down. Your passkey is the wallet. You unlock it the way you already unlock your phone: face, fingerprint or PIN.',
  },
]

export default async function AppPage() {
  const apk = await latestApk()
  const label = apk ? [apk.version, apk.mb ? `${apk.mb} MB` : null].filter(Boolean).join(' · ') : null

  return (
    <SiteShell
      close={{
        title: 'Rather not install anything?',
        body: 'The same wallet runs in your browser, and it opens with the same passkey.',
      }}
    >
      <section className="vh-hero vh-hero--short vh-dark">
        <div className="vh-wrap vh-hero__in vh-enter">
          <Shout lines={['Veil for Android']} />
          <p className="vh-lead">
            The whole wallet on your phone. Open it the way you unlock your phone, with your face, fingerprint or PIN, and spend in naira.
          </p>
          <div className="vh-btns">
            <a href={LATEST_APK} className="vh-btn">
              <Download size={18} strokeWidth={2} aria-hidden="true" />
              Download the APK
            </a>
          </div>
          {/* Stated, not implied. An App Store badge that opens nothing is a worse
              first impression than an honest line of text. */}
          <ul className="vh-facts">
            {label ? <li>{label}</li> : null}
            <li>iPhone app is in testing</li>
          </ul>
        </div>
      </section>

      <section className="vh-sec vh-light">
        <div className="vh-wrap vh-get">
          <div>
            <div className="vh-head">
              <h2>Three steps to install</h2>
            </div>
            <ol>
              {STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className="vh-step__n">{i + 1}</span>
                  <h3>{s.title}</h3>
                  <p>{s.body}</p>
                </li>
              ))}
            </ol>
            <p className="vh-note" style={{ marginTop: 24 }}>
              Every build is published at <a href={RELEASES}>github.com/Miracle656/veil/releases</a>, so you can check what you are installing
              and read what changed.
            </p>
          </div>
          <div className="vh-panel vh-gold">
            <h2>What you get</h2>
            <p>Your whole balance on one silver card. Airtime and cash-out to a Nigerian bank are under Services.</p>
            <div className="vh-panel__phone">
              <HomePhone />
            </div>
          </div>
        </div>
      </section>

      <DefiSection />
    </SiteShell>
  )
}
