import { SUPPORT_EMAIL, supportMail } from '../support'

it('opens a mail to Veil’s published address, with the reference and nothing else', () => {
  const mail = new URL(supportMail('veil-1&2'))
  expect(mail.protocol + mail.pathname).toBe(`mailto:${SUPPORT_EMAIL}`)
  expect(SUPPORT_EMAIL).toBe('support@useveilapp.xyz')
  expect([...mail.searchParams]).toEqual([['subject', 'Veil, reference veil-1&2'], ['body', 'Reference: veil-1&2\n\nWhat happened:\n']])
})
