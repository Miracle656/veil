import { hasNoPasskeyHere } from '@/lib/feePayer'
import { walletLocal } from '@/lib/walletStorage'

/** What a signer of the wallet is to the person reading. Null: a passkey somewhere else, or words made in another browser. */
export type SignerKind = 'words' | 'this-device' | null

/** `words`: the public key of the 12 words kept in this browser for this wallet (readWordsOf in lib/recovery.ts). */
export function signerKind(publicKey: string, words?: string | null): SignerKind {
  if (publicKey === walletLocal.getItem('invisible_wallet_public_key')) return hasNoPasskeyHere() ? 'words' : 'this-device'
  return words && publicKey === words ? 'words' : null
}

/** The mark beside a signer that has a name: one that is taken off the wallet cannot be put back by accident. */
export function SignerName({ publicKey, words }: { publicKey: string; words?: string | null }) {
  const kind = signerKind(publicKey, words)
  return kind && (
    <span style={{ fontSize: '0.75rem', fontWeight: 600, background: 'color-mix(in srgb, var(--up) 12%, transparent)', color: 'var(--up)', padding: '0.125rem 0.5rem', borderRadius: '6px', flexShrink: 0 }}>
      {kind === 'words' ? 'Your 12 words' : 'This device'}
    </span>
  )
}
