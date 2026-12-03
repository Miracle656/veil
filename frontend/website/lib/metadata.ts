import type { Metadata } from 'next'

/**
 * The link-preview image, declared explicitly on every page.
 *
 * Relying on the app/opengraph-image file convention left /es and several
 * product pages with no og:image: a page that sets its own `openGraph` replaces
 * the inherited object, image included. Rendered from scripts/og-image.html,
 * which repeats the home page's first screen. The file name changes when the
 * picture does: chat apps cache a preview by its address and would otherwise
 * keep showing the old one.
 */
const OG_IMAGE = {
  url: '/og-home.png',
  width: 1200,
  height: 630,
  alt: 'Veil: the passkey wallet for everyday money on Stellar. No seed phrase. Your fingerprint is the key.',
}

/**
 * Open Graph and Twitter card metadata for one page, from one title and one
 * description, so the three never drift apart and no page ships without an image.
 * Relative `path` resolves against `metadataBase` (lib/site.ts).
 */
/**
 * A page's own banner: its first line, drawn the same way as the site's.
 * The pictures are public/og-<name>.png, rendered from scripts/og-image.html.
 */
export function banner(name: 'es' | 'products' | 'wallet' | 'agent' | 'lens' | 'wraith' | 'android', alt: string): typeof OG_IMAGE {
  return { url: `/og-${name}.png`, width: 1200, height: 630, alt }
}

export function socialMetadata({
  title,
  description,
  path,
  locale = 'en_US',
  image = OG_IMAGE,
}: {
  title: string
  description: string
  path: string
  locale?: string
  /** A page with its own preview picture passes it here; everything else gets the site's. */
  image?: typeof OG_IMAGE
}): Pick<Metadata, 'openGraph' | 'twitter'> {
  return {
    openGraph: {
      title,
      description,
      url: path,
      siteName: 'Veil',
      type: 'website',
      locale,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [image.url],
    },
  }
}
