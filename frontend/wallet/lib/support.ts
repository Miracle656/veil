/** Veil's support: its one published address, and a mail to it with the reference filled in. */
export const SUPPORT_EMAIL = 'support@useveilapp.xyz'

/**
 * The mail as it opens. It holds the reference and nothing else that is known here: no
 * amount, no address, no NIN. What happened, the person writes.
 */
export const supportMail = (reference: string): string =>
  `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Veil, reference ${reference}`)}&body=${encodeURIComponent(`Reference: ${reference}\n\nWhat happened:\n`)}`
