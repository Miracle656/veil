'use client'

import { useEffect } from 'react'
import { defaultLocale, type Locale } from '@/lib/i18n'

/**
 * Keeps `<html lang>` in sync with the page locale.
 *
 * The App Router only allows the `<html>` element in the root layout, which is
 * shared by every route, so the document-level language has to be set from the
 * page. The rendered content is additionally wrapped in an element carrying the
 * same `lang`, which keeps the server-rendered markup correct for crawlers.
 *
 * Only the home page renders this. When it closes, the effect puts `lang` back
 * to the value in `app/layout.tsx`. Without that, a click from `/es` to an
 * English page such as `/privacy` changes the page without a full load and
 * leaves `lang="es"`, so a screen reader reads English with a Spanish voice.
 */
export default function HtmlLang({ locale }: { locale: Locale }) {
  useEffect(() => {
    document.documentElement.lang = locale
    return () => {
      document.documentElement.lang = defaultLocale
    }
  }, [locale])

  return null
}
