'use client'

import { PageHeader } from '@/components/ui/primitives'
import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Keypair } from '@stellar/stellar-sdk'
import { VeilMark } from '@/components/ui/VeilMark'
import { TRUSTLINE_RESERVE_COST_XLM } from '@/lib/reserves'
import { NetworkSwitcher } from '@/components/NetworkSwitcher'
import { ThemeToggle } from '@/components/ThemeToggle'
import { useInvisibleWallet, createKeypairSigner, type SignerInfo } from '@veil/sdk'
import { ensureWalletDeployed, getDeploymentState } from '@/lib/walletDeployment'
import { walletConfig } from '@/lib/network'
import { isMultisigAvailable } from '@/lib/multisigConfig'
import { ANOTHER_IN_THE_APP, SetUpElsewhere } from '@/components/SetUpElsewhere'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { onlyUsedElsewhere } from '@/lib/depositKind'
import { isNotFromHere } from '@/lib/walletSetup'
import { useWalletConnect } from '@/lib/walletConnect'
import {
  generateMnemonicPhrase,
  deriveP256KeyPair,
  encryptMnemonic,
  decryptMnemonic,
  getEncryptedMnemonic,
  readWordsOf,
  saveWordsOf,
  storeEncryptedMnemonic,
  type KeptWords,
} from '@/lib/recovery'
import { WORDS_BRING_BACK } from '@/lib/phraseSigner'
import { WholeAddress } from '@/components/ui/Job'
import { SignerName } from '@/components/SignerName'
import { bufferToHex } from '@veil/utils'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { isFeePayerPrfDowngrade, getFeePayerDiagnostics, peekFeePayerAddress } from '@/lib/feePayer'
import {
  GUARDIAN_CAN,
  GUARDIAN_CANNOT,
  GUARDIAN_DELAY_SECONDS,
  RECOVERY_SERVER_DELAY_SECONDS,
  cancelPendingRecovery,
  completeRecoveryPermissionless,
  initiateRecoveryAsGuardian,
  isGuardianRecoveryUnlocked,
  readGuardian,
  readPendingRecovery,
  type PendingGuardianRecovery,
} from '@/lib/guardian'

type Section = 'overview' | 'add-signer' | 'guardian' | 'recovery-backup'

// ── Globe fallback icon ───────────────────────────────────────────────────────
function GlobeIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" />
      <ellipse cx="12" cy="12" rx="4" ry="9" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" />
      <path d="M3 12h18" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" />
    </svg>
  )
}

// ── Connected Apps section ────────────────────────────────────────────────────
function ConnectedApps() {
  const { sessions, disconnect, disconnectAll, isLoaded } = useWalletConnect()

  if (!isLoaded) return null

  return (
    <div style={{ marginTop: '2rem' }}>
      {/* Section header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.625rem' }}>
        <p style={{
          fontSize: '0.8125rem',
          color: 'color-mix(in srgb, var(--fg) 60%, transparent)',
          fontWeight: 500,
        }}>
          Connected apps
        </p>
        {sessions.length > 1 && (
          <button
            onClick={disconnectAll}
            style={{
              background: 'none',
              border: 'none',
              fontSize: '0.75rem',
              color: 'color-mix(in srgb, var(--fg) 40%, transparent)',
              cursor: 'pointer',
              textDecoration: 'underline',
              padding: 0,
            }}
          >
            Disconnect all
          </button>
        )}
      </div>

      {/* Empty state */}
      {sessions.length === 0 && (
        <div className="card-md" style={{ textAlign: 'center', padding: '1.5rem' }}>
          <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 30%, transparent)' }}>
            No apps connected
          </p>
        </div>
      )}

      {/* Session cards */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
        {sessions.map((session) => {
          const meta = session.peer
          const iconSrc = meta?.icons && meta.icons.length > 0 ? meta.icons[0] : null
          const url = meta?.url ?? ''
          const truncatedUrl = url.length > 40 ? url.slice(0, 37) + '…' : url

          return (
            <div
              key={session.topic}
              className="card-md"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem' }}
            >
              {/* Icon + text */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', minWidth: 0 }}>
                {iconSrc ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={iconSrc}
                    alt={meta?.name ?? 'dApp'}
                    width={24}
                    height={24}
                    style={{ borderRadius: '6px', flexShrink: 0, objectFit: 'cover' }}
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none' }}
                  />
                ) : (
                  <GlobeIcon />
                )}
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--fg)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {meta?.name ?? 'Unknown app'}
                  </p>
                  <p style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 35%, transparent)', fontFamily: 'Inconsolata, monospace', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {truncatedUrl}
                  </p>
                </div>
              </div>

              {/* Disconnect button */}
              <button
                onClick={() => disconnect(session.topic)}
                style={{
                  background: 'none',
                  border: 'none',
                  fontSize: '0.75rem',
                  color: 'var(--up)',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  flexShrink: 0,
                  padding: 0,
                }}
              >
                Disconnect
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** Under a row whose page needs an approval of the wallet's contract, when it gives none here. */
const NOT_HERE = 'Not on this website for your wallet'
/** While it is not known whether the wallet takes a change from this website. */
const NOT_KNOWN = {
  reading: 'Checking your wallet on Stellar…',
  unknown: 'Stellar did not answer, so Veil cannot say yet whether this works for your wallet. It asks again by itself.',
} as const

const ANOTHER_WALLET_HERE =
  'Another wallet was opened in this browser since this tab was opened. Close this tab, open Veil again, and make the words there. Nothing was sent.'

// ── Main page ─────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const router = useRouter()
  const [address, setAddress] = useState<string | null>(null)
  /** The spending account, as far as this browser knows it. */
  const [spending, setSpending] = useState<string | null>(null)
  const [section, setSection] = useState<Section>('overview')
  const setup = useWalletSetup(address)
  /** The contract takes no change from this website, so none is offered. */
  const elsewhere = isNotFromHere(setup) ? setup : null
  /** It does, or will once this website sets it up. No words and no form before that is known. */
  const fromHere = setup === 'this-website' || setup === 'not-set-up'
  const [status, setStatus] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [prfDowngraded, setPrfDowngraded] = useState(false)

  const [signers, setSigners] = useState<SignerInfo[]>([])
  /** Whether `signers` is what the wallet's contract said, and not only the empty list this page starts with. Null while it is asked. */
  const [signersRead, setSignersRead] = useState<boolean | null>(null)

  // Guardian section: the on-chain state plus the two forms (nominate /
  // act-as-guardian). `undefined` = still loading, null = none set.
  const [guardianAddress, setGuardianAddress] = useState('')
  const [currentGuardian, setCurrentGuardian] = useState<string | null | undefined>(undefined)
  const [pendingRecovery, setPendingRecovery] = useState<PendingGuardianRecovery | null>(null)
  const [recoverWallet, setRecoverWallet] = useState('')
  const [recoverNewKeyHex, setRecoverNewKeyHex] = useState('')

  // Paper Backup state
  const [keptWords, setKeptWords] = useState<KeptWords | null>(null)
  const [backupMnemonic, setBackupMnemonic] = useState('')
  const [backupPassphrase, setBackupPassphrase] = useState('')
  const [revealPassphrase, setRevealPassphrase] = useState('')
  const [backupStep, setBackupStep] = useState<'initial' | 'generated' | 'configured'>('initial')

  const wallet = useInvisibleWallet(walletConfig)

  const checkBackup = useCallback(async () => {
    if (!address) return
    try {
      const words = await readWordsOf(address)
      setKeptWords(words)
      setBackupStep(words ? 'configured' : 'initial')
    } catch (e) {
      console.error(e)
    }
  }, [address])

  useEffect(() => {
    checkBackup()
  }, [checkBackup])

  /** Whether the words kept here open THIS wallet: only its contract can say. Null when that is not known. */
  const wordsWork = !keptWords?.publicKey || !signersRead ? null : signers.some((s) => s.publicKey === keptWords.publicKey)

  const reading = keptWords?.publicKey != null && signersRead === null

  async function handleGenerateBackup() {
    const mnemonic = generateMnemonicPhrase()
    setBackupMnemonic(mnemonic)
    setBackupStep('generated')
    setStatus(null)
  }

  async function handleSaveBackup() {
    if (!backupPassphrase) {
      setStatus('Please enter a passphrase to encrypt your recovery phrase.')
      return
    }
    setLoading(true)
    setStatus(null)
    try {
      // The SDK adds to the wallet this browser keeps, and the paper gets the address of the one open in this tab.
      if (walletLocal.getItem('invisible_wallet_address') !== address) throw new Error(ANOTHER_WALLET_HERE)
      // 1. Derive key pair
      const { publicKey } = deriveP256KeyPair(backupMnemonic)
      
      // 2. Register derived key as a signer on-chain
      const signer = createKeypairSigner(getSignerKeypair())
      // Adding a signer is a call the contract answers, so it has to exist.
      await ensureWalletDeployed(wallet.deploy, address)
      const res = await wallet.addSigner(signer, publicKey)
      
      // 3. Encrypt and store in IndexedDB
      const encrypted = await encryptMnemonic(backupMnemonic, backupPassphrase)
      const kept = { encrypted, publicKey: bufferToHex(publicKey) }
      await saveWordsOf(address!, kept)

      // The contract said where it put them. Asked again now, a node that is one ledger behind would say that they are not there.
      setSigners((list) => [...list.filter((s) => s.publicKey !== kept.publicKey), { index: res.signerIndex, publicKey: kept.publicKey }])
      setSignersRead(true)
      setKeptWords(kept)
      setBackupStep('configured')
      setBackupMnemonic('')
      setBackupPassphrase('')
      setStatus(`Paper backup configured successfully! Signer added at index ${res.signerIndex}`)
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleRevealBackup() {
    if (!revealPassphrase) {
      setStatus('Please enter your passphrase to reveal.')
      return
    }
    setLoading(true)
    setStatus(null)
    try {
      if (!keptWords) throw new Error('No backup found')
      const mnemonic = await decryptMnemonic(keptWords.encrypted, revealPassphrase)
      setBackupMnemonic(mnemonic)
      setRevealPassphrase('')
      setStatus('Decryption successful!')
      // Kept before there was a place per wallet: now it can be told whether they are this one's.
      if (!keptWords.publicKey) {
        const words = { encrypted: keptWords.encrypted, publicKey: bufferToHex(deriveP256KeyPair(mnemonic).publicKey) }
        setKeptWords(words)
        if (signers.some((s) => s.publicKey === words.publicKey)) await saveWordsOf(address!, words)
      }
    } catch (err: unknown) {
      setStatus('Invalid passphrase. Could not decrypt.')
    } finally {
      setLoading(false)
    }
  }

  async function handleDisableBackup() {
    setLoading(true)
    setStatus(null)
    try {
      // The copy that is shown, and no other: the one all wallets shared may be another wallet's only copy.
      const own = await getEncryptedMnemonic(address!)
      if (own) await saveWordsOf(address!, null)
      // Also when it is the same copy, which typing the passphrase put in this wallet's own place.
      if (!own || (await getEncryptedMnemonic()) === keptWords?.encrypted) await storeEncryptedMnemonic('')
      setBackupMnemonic('')
      setStatus('Paper backup removed from this device storage.')
      await checkBackup()
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const [multisigAvailable, setMultisigAvailable] = useState(false)

  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) { router.replace('/lock'); return }
    setAddress(addr)
    setSpending(peekFeePayerAddress())
    // Active network is read from localStorage, so this waits for mount (#672).
    setMultisigAvailable(isMultisigAvailable())
    // Check fee-payer downgrade state so the card can show a warning dot
    // without importing the full diagnostics into every render.
    setPrfDowngraded(isFeePayerPrfDowngrade(getFeePayerDiagnostics()))
  }, [router])

  const fetchSigners = useCallback(async () => {
    try {
      // The list would be of the wallet this browser keeps, and not of the one open in this tab.
      if (walletLocal.getItem('invisible_wallet_address') !== address) throw new Error(ANOTHER_WALLET_HERE)
      // An undeployed wallet has no signer list on chain to read yet. That is
      // a normal state now (deploy-on-first-use), not a failure to report.
      if ((await getDeploymentState(address)) === 'undeployed') {
        setSigners([])
        setSignersRead(true)
        return
      }
      const list = await wallet.getSigners();
      setSigners(list)
      setSignersRead(true)
    } catch (e) {
      setSignersRead(false)
      console.error('Failed to fetch signers', e)
    }
  }, [wallet.getSigners, address]);

  useEffect(() => {
    if (address && (section === 'overview' || section === 'recovery-backup')) {
      fetchSigners()
    }
  }, [address, section, fetchSigners])

  function getSignerKeypair(): Keypair {
    const secret = walletSession.getItem('veil_signer_secret')
    if (!secret) throw new Error('No signer key in session')
    return Keypair.fromSecret(secret)
  }

  async function handleAddSigner() {
    setLoading(true)
    setStatus(null)
    try {
      const signer = createKeypairSigner(getSignerKeypair())
      await ensureWalletDeployed(wallet.deploy, address)
      // Not register(): that would rebind this browser to a new, empty wallet.
      const res = await wallet.registerAdditionalSigner(signer)
      setStatus(
        res.status === 'active'
          ? `New signer added at index ${res.signerIndex}`
          : 'Submitted. The wallet has not listed the new signer yet — refresh in a moment.',
      )
      await fetchSigners()
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const loadGuardianState = useCallback(async () => {
    if (!address) return
    const [guardian, pending] = await Promise.all([
      readGuardian(address, walletConfig.rpcUrl),
      readPendingRecovery(address, walletConfig.rpcUrl, walletConfig.networkPassphrase),
    ])
    setCurrentGuardian(guardian)
    setPendingRecovery(pending)
  }, [address])

  useEffect(() => {
    if (section === 'guardian') {
      setCurrentGuardian(undefined)
      void loadGuardianState()
    }
  }, [section, loadGuardianState])

  async function handleSetGuardian() {
    if (!guardianAddress.startsWith('G') || guardianAddress.length !== 56) {
      setStatus('Enter a valid Stellar G... address')
      return
    }
    setLoading(true)
    setStatus(null)
    try {
      const signer = createKeypairSigner(getSignerKeypair())
      // Setting a guardian is stored by the contract, so it has to be on chain.
      await ensureWalletDeployed(wallet.deploy, address)
      await wallet.setGuardian(signer, guardianAddress)
      setStatus(currentGuardian ? 'Guardian changed successfully' : 'Guardian set successfully')
      setGuardianAddress('')
      await loadGuardianState()
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleCancelRecovery() {
    if (!address) return
    setLoading(true)
    setStatus(null)
    try {
      await cancelPendingRecovery({
        walletAddress: address,
        feePayer: getSignerKeypair(),
        signAuthEntry: wallet.signAuthEntry,
        rpcUrl: walletConfig.rpcUrl,
        networkPassphrase: walletConfig.networkPassphrase,
      })
      setStatus('Recovery cancelled successfully — your current keys stay in control.')
      await loadGuardianState()
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleCompleteRecovery() {
    if (!address) return
    setLoading(true)
    setStatus(null)
    try {
      await completeRecoveryPermissionless({
        walletAddress: address,
        payer: getSignerKeypair(),
        rpcUrl: walletConfig.rpcUrl,
        networkPassphrase: walletConfig.networkPassphrase,
      })
      setStatus('Recovery completed successfully — the wallet now answers to the new key only.')
      await loadGuardianState()
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleInitiateAsGuardian() {
    const target = recoverWallet.trim()
    const keyHex = recoverNewKeyHex.trim().toLowerCase()
    if (!target.startsWith('C') || target.length !== 56) {
      setStatus('Enter the wallet to recover as a C... contract address')
      return
    }
    if (!/^04[0-9a-f]{128}$/.test(keyHex)) {
      setStatus('The new key must be 130 hex characters starting with 04 (an uncompressed P-256 public key)')
      return
    }
    setLoading(true)
    setStatus(null)
    try {
      const guardianKeypair = getSignerKeypair()
      await initiateRecoveryAsGuardian({
        walletAddress: target,
        guardian: guardianKeypair,
        newPublicKey: new Uint8Array((keyHex.match(/.{2}/g) ?? []).map((b) => parseInt(b, 16))),
        rpcUrl: walletConfig.rpcUrl,
        networkPassphrase: walletConfig.networkPassphrase,
      })
      setStatus(
        'Recovery initiated successfully. It can be completed after the 3-day waiting period — '
        + 'during which the wallet owner can still cancel it.',
      )
      setRecoverWallet('')
      setRecoverNewKeyHex('')
    } catch (err: unknown) {
      setStatus(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  /** The words alone open nothing: whoever comes back with them is asked for this too, and may have no other device to read it on. */
  const addressForPaper = address && (
    <div className="card-md">
      <p style={{ fontWeight: 600, fontSize: '0.875rem', marginBottom: '0.5rem' }}>Write down this address too</p>
      <WholeAddress value={address} />
      <p style={{ fontSize: '0.875rem', color: 'var(--muted)', marginTop: '0.5rem', lineHeight: 1.5 }}>
        You need both to get your wallet back: the 12 words, and this address of your wallet. It is not a secret.
      </p>
    </div>
  )


  return (
    <div className="wallet-shell">
      {/* Nav */}
      <nav className="wallet-nav">
        <button
          onClick={() => section === 'overview' ? router.push('/dashboard') : setSection('overview')}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--fg)', display: 'flex', alignItems: 'center', gap: '0.375rem', fontSize: '0.875rem' }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 3L5 8l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
          {section === 'overview' ? 'Dashboard' : 'Settings'}
        </button>
        <VeilMark size={22} />
        <ThemeToggle />
      </nav>

      <main className="wallet-main">
        {/* Overview */}
        {section === 'overview' && (
          <>
            <div style={{ marginBottom: '1.75rem' }}>
          <PageHeader title="Settings" />
        </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {/* The address of the side menu and of Receive first, and the contract's by its own name. */}
              <div className="card">
                {([['Spending address', spending], ['Your wallet’s own address', address]] as const).map(([name, value]) => value && (
                  <div key={name} style={{ marginBottom: '0.75rem' }}>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, marginBottom: '0.25rem' }}>
                      {name}
                    </p>
                    <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.875rem', wordBreak: 'break-all', color: 'var(--fg)' }}>
                      {`${value.slice(0, 8)}...${value.slice(-8)}`}
                    </p>
                  </div>
                ))}
                {elsewhere && <p className="veil-small">{onlyUsedElsewhere(elsewhere)} Receive with your spending address.</p>}
              </div>

              {/* The network: in the computer's side menu too, and here for a phone. */}
              <section className="card" aria-labelledby="settings-network">
                <h2 id="settings-network" style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Network</h2>
                <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', margin: '0.25rem 0 0.75rem' }}>
                  Mainnet is real money. Testnet is test money, with no value. Each has its own wallet, and switching changes neither.
                </p>
                <NetworkSwitcher className="max-w-[280px]" />
              </section>

              {/* Passkeys card */}
              <button
                className="card"
                onClick={() => router.push('/settings/passkeys')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Passkeys</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      View and manage passkeys registered on this wallet
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Spending permissions card */}
              <button
                className="card"
                onClick={() => router.push('/settings/allowances')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Spending permissions</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Apps and contracts allowed to move your tokens without asking
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Trustlines & Reserves card */}
              <button
                className="card"
                onClick={() => router.push('/assets')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Assets and reserves</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Turn assets on or off, see the {TRUSTLINE_RESERVE_COST_XLM} XLM held for each, and get it back from empty ones
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Fee Payer card */}
              <button
                id="settings-fee-payer"
                className="card"
                onClick={() => router.push('/settings/fee-payer')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: prfDowngraded ? '1px solid rgba(220,38,38,0.35)' : '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Spending account</p>
                      {prfDowngraded && (
                        <span
                          title="PRF was requested but is unavailable on this device — fee payer may differ on other clients"
                          style={{
                            display: 'inline-block',
                            width: '7px', height: '7px',
                            borderRadius: '50%',
                            background: 'rgba(220,38,38,0.85)',
                            flexShrink: 0,
                          }}
                        />
                      )}
                    </div>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      {prfDowngraded
                        ? 'Made the older way on this device, so it may differ on your other devices'
                        : 'Holds what you send and swap, and pays the network fees'}
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke={prfDowngraded ? 'rgba(220,38,38,0.5)' : 'color-mix(in srgb, var(--fg) 30%, transparent)'} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Guardian card */}
              <button
                className="card"
                onClick={() => { setSection('guardian'); setStatus(null) }}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Guardian recovery</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      {elsewhere ? NOT_HERE : 'Set a trusted account to recover access if you lose your device'}
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Paper Backup card */}
              <button
                className="card"
                onClick={() => { setSection('recovery-backup'); setStatus(null); checkBackup() }}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Paper backup</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      {elsewhere ? NOT_HERE : 'Generate an offline 12-word recovery phrase for emergencies'}
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Profile & AI */}
              <button
                className="card"
                onClick={() => router.push('/settings/profile')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Profile</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Name, language, and agent personality
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Agent Settings */}
              <button
                className="card"
                onClick={() => router.push('/settings/agent')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Agent</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Spending limits and allowed services
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Security & Lock */}
              <button
                className="card"
                onClick={() => router.push('/settings/security')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Security and lock</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Auto-lock the wallet after inactivity
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Privacy */}
              <button
                className="card"
                onClick={() => router.push('/settings/privacy')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Privacy</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Error reporting and data preferences
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Address Book card */}
              <button
                className="card"
                onClick={() => router.push('/contacts')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Contacts</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Save and manage frequently used Stellar addresses
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* DAO Multisig Wallet Card — only where the contract exists (#672);
                  /multisig redirects away on networks without it. */}
              {multisigAvailable ? (
                <button
                  className="card"
                  onClick={() => router.push('/multisig')}
                  style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Multisig wallet</p>
                      <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                        Configure M-of-N signers, deploy wallet contract, and track pending tx approvals
                      </p>
                    </div>
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                      <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </svg>
                  </div>
                </button>
              ) : null}

              {/* Bulk Payout */}
              <button
                className="card"
                onClick={() => router.push('/bulk-payout')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Bulk payout</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Pay many recipients from one CSV
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              <button
                className="card"
                onClick={() => router.push('/vault')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>Time-locked vault</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Protect long-term XLM with queued, cancellable withdrawals
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* About */}
              <button
                className="card"
                onClick={() => router.push('/settings/about')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid var(--line)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem' }}>About</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Build, network, and contract addresses
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="color-mix(in srgb, var(--fg) 30%, transparent)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              <button
                className="card"
                onClick={() => router.push('/settings/danger')}
                style={{ textAlign: 'left', cursor: 'pointer', width: '100%', border: '1px solid rgba(220, 38, 38, 0.3)', background: 'var(--card)' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontWeight: 500, fontSize: '0.9375rem', color: 'rgba(220, 38, 38, 0.9)' }}>Danger zone</p>
                    <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                      Irreversible actions: account merge and permanent wallet deletion
                    </p>
                  </div>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <path d="M6 3l5 5-5 5" stroke="rgba(220, 38, 38, 0.6)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                </div>
              </button>

              {/* Signers list */}
              <div style={{ marginTop: '2rem' }}>
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, marginBottom: '0.5rem' }}>
                  Registered signers
                </p>
                {signers.length > 0 && (
                  <button className="veil-link" style={{ marginBottom: '0.625rem' }} onClick={() => router.push('/settings/passkeys')}>
                    {elsewhere ? 'See them' : 'Replace or remove one'}
                  </button>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.625rem' }}>
                  {signers.map(s => {
                    const truncated = `0x${s.publicKey.slice(0, 12)}...${s.publicKey.slice(-8)}`
                    return (
                      <div key={s.index} className="card-md" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <p style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--fg)' }}>
                              #{s.index}
                            </p>
                            <SignerName publicKey={s.publicKey} words={keptWords?.publicKey} />
                          </div>
                          <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginTop: '0.25rem' }}>
                            {truncated}
                          </p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* ── Connected Apps ── */}
              <ConnectedApps />
            </div>
          </>
        )}

        {/* Add signer */}
        {section === 'add-signer' && (
          <>
            <h2 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.75rem', marginBottom: '0.75rem' }}>
              Add signer
            </h2>
            <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginBottom: '2rem', lineHeight: 1.6 }}>
              This will prompt a passkey registration on this device. Once confirmed, the new passkey will be added to your wallet on-chain.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {status && (
                <div className="card-md">
                  <p style={{ fontSize: '0.875rem', color: status.includes('index') ? 'var(--up)' : 'var(--muted)' }}>
                    {status}
                  </p>
                </div>
              )}
              <button className="btn-gold" onClick={handleAddSigner} disabled={loading}>
                {loading ? <span className="spinner" /> : 'Register new passkey'}
              </button>
            </div>
          </>
        )}

        {/* Guardian */}
        {section === 'guardian' && (
          <>
            <h2 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.75rem', marginBottom: '0.75rem' }}>
              Guardian recovery
            </h2>
            <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginBottom: '1.5rem', lineHeight: 1.6 }}>
              A guardian is a Stellar account you trust to get you back in after you lose every
              device. Recovery replaces your wallet&apos;s keys after a {Math.round(GUARDIAN_DELAY_SECONDS / 86_400)}-day
              waiting period — a window in which you can cancel it from any signed-in device.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              {/* Pending recovery — shown before anything else, because nothing
                  on this screen matters more than a countdown that ends in a
                  key replacement. */}
              {pendingRecovery && (
                <div
                  data-testid="pending-recovery"
                  className="card-md"
                  style={{ border: '1px solid rgba(220,38,38,0.5)' }}
                >
                  <p style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'rgb(248,113,113)' }}>
                    Recovery in progress
                  </p>
                  <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginTop: '0.375rem', lineHeight: 1.6 }}>
                    {pendingRecovery.source === 'guardian'
                      ? 'Started by your guardian.'
                      : 'Started through your recovery servers (the separate 7-day mechanism).'}{' '}
                    {isGuardianRecoveryUnlocked(pendingRecovery)
                      ? 'The waiting period has elapsed: it can be completed at any moment.'
                      : `It can be completed after ${new Date(pendingRecovery.unlockTime * 1000).toLocaleString()}.`}{' '}
                    If you did not expect this, cancel it now — completion hands the wallet to the
                    key below.
                  </p>
                  <p className="mono" style={{ fontSize: '0.6875rem', color: 'color-mix(in srgb, var(--fg) 45%, transparent)', marginTop: '0.5rem', wordBreak: 'break-all', userSelect: 'all' }}>
                    {pendingRecovery.newPublicKeyHex}
                  </p>
                  <div style={{ display: 'flex', gap: '0.625rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
                    <button className="btn-gold" onClick={handleCancelRecovery} disabled={loading}>
                      {loading ? <span className="spinner" /> : 'Cancel this recovery'}
                    </button>
                    {isGuardianRecoveryUnlocked(pendingRecovery) && (
                      <button className="btn-gold" onClick={handleCompleteRecovery} disabled={loading}>
                        {loading ? <span className="spinner" /> : 'Complete recovery'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Current guardian */}
              <div className="card-md" data-testid="current-guardian">
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, marginBottom: '0.375rem' }}>
                  Current guardian
                </p>
                {currentGuardian === undefined ? (
                  <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)' }}>Checking on-chain…</p>
                ) : currentGuardian ? (
                  <p className="mono" style={{ fontSize: '0.75rem', color: 'var(--fg)', wordBreak: 'break-all', userSelect: 'all' }}>
                    {currentGuardian}
                  </p>
                ) : (
                  <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)' }}>
                    No guardian set. Without one (or a recovery server, or a backup), losing every
                    device means losing the wallet.
                  </p>
                )}
              </div>

              {/* What the trust means — consequences, not mechanism. */}
              <div className="card-md" data-testid="guardian-powers">
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, marginBottom: '0.375rem' }}>
                  What a guardian can do
                </p>
                {GUARDIAN_CAN.map((line) => (
                  <p key={line} style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6, marginTop: '0.25rem' }}>
                    • {line}
                  </p>
                ))}
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, margin: '0.75rem 0 0.375rem' }}>
                  What a guardian cannot do
                </p>
                {GUARDIAN_CANNOT.map((line) => (
                  <p key={line} style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6, marginTop: '0.25rem' }}>
                    • {line}
                  </p>
                ))}
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 45%, transparent)', lineHeight: 1.6, marginTop: '0.75rem' }}>
                  Pick someone who would refuse a stranger&apos;s request — anyone who can convince your
                  guardian can start a takeover, and your only defence is cancelling within the{' '}
                  {Math.round(GUARDIAN_DELAY_SECONDS / 86_400)} days. This is separate from recovery
                  servers, which drive the same key replacement through their own{' '}
                  {Math.round(RECOVERY_SERVER_DELAY_SECONDS / 86_400)}-day waiting period; the two share
                  one recovery slot, and a pending recovery from either shows above.
                </p>
              </div>

              {/* Nominate / change */}
              {elsewhere ? (
                <SetUpElsewhere setup={elsewhere} cannot="a guardian cannot be set on this website" />
              ) : !fromHere ? (
                <p role="status" className="veil-small">{setup === 'reading' ? NOT_KNOWN.reading : NOT_KNOWN.unknown}</p>
              ) : <>
              <div>
                <label style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                  {currentGuardian ? 'Change guardian to' : 'Guardian Stellar address'}
                </label>
                <input
                  className="input-field mono"
                  type="text"
                  placeholder="G..."
                  value={guardianAddress}
                  onChange={e => setGuardianAddress(e.target.value.trim())}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>

              {status && (
                <div className="card-md">
                  <p style={{ fontSize: '0.875rem', color: status.includes('success') ? 'var(--up)' : 'var(--muted)' }}>
                    {status}
                  </p>
                </div>
              )}

              <button className="btn-gold" onClick={handleSetGuardian} disabled={loading}>
                {loading ? <span className="spinner" /> : currentGuardian ? 'Change guardian' : 'Set guardian'}
              </button>
              </>}

              {/* Acting as someone else's guardian */}
              <div className="card-md" data-testid="act-as-guardian" style={{ marginTop: '1rem' }}>
                <p style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', fontWeight: 500, marginBottom: '0.375rem' }}>
                  Someone nominated you?
                </p>
                <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.6, marginBottom: '0.75rem' }}>
                  Start a recovery for a wallet that nominated this account
                  {' '}(<span className="mono" style={{ fontSize: '0.6875rem', userSelect: 'all', overflowWrap: 'anywhere' }}>{(() => { try { return getSignerKeypair().publicKey() } catch { return 'no session key' } })()}</span>)
                  {' '}as its guardian. The owner sends you their wallet address and the new public
                  key from their fresh device; the replacement only takes effect after the{' '}
                  {Math.round(GUARDIAN_DELAY_SECONDS / 86_400)}-day waiting period, and they can
                  cancel it until then.
                </p>
                <input
                  className="input-field mono"
                  type="text"
                  placeholder="Wallet to recover (C...)"
                  value={recoverWallet}
                  onChange={e => setRecoverWallet(e.target.value.trim())}
                  autoComplete="off"
                  spellCheck={false}
                  style={{ marginBottom: '0.625rem' }}
                />
                <input
                  className="input-field mono"
                  type="text"
                  placeholder="New public key (130 hex chars, starts 04…)"
                  value={recoverNewKeyHex}
                  onChange={e => setRecoverNewKeyHex(e.target.value.trim())}
                  autoComplete="off"
                  spellCheck={false}
                  style={{ marginBottom: '0.75rem' }}
                />
                <button className="btn-gold" onClick={handleInitiateAsGuardian} disabled={loading}>
                  {loading ? <span className="spinner" /> : 'Initiate recovery'}
                </button>
              </div>
            </div>
          </>
        )}

        {/* Paper Backup */}
        {section === 'recovery-backup' && (
          <>
            <h2 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.75rem', marginBottom: '0.75rem' }}>
              Paper Backup (Recovery Phrase)
            </h2>
            {elsewhere ? (
              <SetUpElsewhere setup={elsewhere} cannot="12 words cannot be put on it on this website, and words made here would never open it">
                {elsewhere === 'android-app' && <p>{ANOTHER_IN_THE_APP}</p>}
              </SetUpElsewhere>
            ) : <>
            <p style={{ fontSize: '0.875rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', marginBottom: '2rem', lineHeight: 1.6 }}>
              Configure a paper backup using a standard BIP-39 12-word recovery phrase.
              This provides a secondary signer to recover your wallet if you lose your device.
            </p>
            <p style={{ fontSize: '0.875rem', color: 'var(--fg)', marginTop: '-1rem', marginBottom: '2rem', lineHeight: 1.6 }}>
              {WORDS_BRING_BACK}
            </p>
            </>}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: elsewhere ? '1rem' : undefined }}>
              {status && (
                <div className="card-md">
                  <p style={{ fontSize: '0.875rem', color: status.includes('success') || status.includes('successful') ? 'var(--up)' : 'var(--muted)' }}>
                    {status}
                  </p>
                </div>
              )}

              {backupStep === 'initial' && !elsewhere && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                  <div className="card-md" style={{ borderLeft: '3px solid var(--accent)', paddingLeft: '1rem' }}>
                    <p style={{ fontWeight: 600, fontSize: '0.875rem', color: 'var(--accent)', marginBottom: '0.5rem' }}>
                      Threat Model & Security Info
                    </p>
                    <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                      Anyone who has access to your 12-word phrase and your wallet contract address can sign transactions and drain funds.
                      Store the phrase securely offline (e.g., written on paper in a safe).
                    </p>
                  </div>
                  <button className="btn-gold" onClick={handleGenerateBackup} disabled={loading || !fromHere}>
                    Generate Recovery Phrase
                  </button>
                  {!fromHere && <p role="status" className="veil-small">{setup === 'reading' ? NOT_KNOWN.reading : NOT_KNOWN.unknown}</p>}
                </div>
              )}

              {backupStep === 'generated' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  <div>
                    <label style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                      Your 12-word recovery phrase
                    </label>
                    <div className="card-md" style={{ background: 'var(--card)', border: '1px dashed var(--accent)', padding: '1rem', textAlign: 'center' }}>
                      <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '1.05rem', wordSpacing: '0.5em', letterSpacing: '0.03em', color: 'var(--fg)', lineHeight: 1.8 }}>
                        {backupMnemonic}
                      </p>
                    </div>
                    <p style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 35%, transparent)', marginTop: '0.5rem' }}>
                      Write down these 12 words in order and keep them offline. They do not work yet: they start to work
                      when you press the button below and this page says Backup Configured.
                    </p>
                  </div>

                  {addressForPaper}

                  <div>
                    <label style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 40%, transparent)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                      Encryption passphrase
                    </label>
                    <input
                      className="input-field"
                      type="password"
                      placeholder="Enter a secure password to encrypt phrase"
                      value={backupPassphrase}
                      onChange={e => setBackupPassphrase(e.target.value)}
                    />
                    <p style={{ fontSize: '0.75rem', color: 'color-mix(in srgb, var(--fg) 35%, transparent)', marginTop: '0.5rem' }}>
                      Used to encrypt and store the mnemonic in IndexedDB for easy access on this device.
                    </p>
                  </div>

                  <div style={{ display: 'flex', gap: '0.75rem' }}>
                    <button className="btn-gold" style={{ flex: 1 }} onClick={handleSaveBackup} disabled={loading || !backupPassphrase}>
                      {loading ? <span className="spinner" /> : 'Confirm & Register Signer'}
                    </button>
                    <button
                      className="btn"
                      style={{ border: '1px solid var(--line)', color: 'var(--muted)' }}
                      onClick={() => { setBackupMnemonic(''); setBackupPassphrase(''); void checkBackup() }}
                      disabled={loading}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {backupStep === 'configured' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                  {wordsWork ? (
                    <div className="card-md" style={{ borderLeft: '3px solid var(--up)' }}>
                      <p style={{ fontWeight: 600, fontSize: '0.875rem', color: 'var(--up)', marginBottom: '0.25rem' }}>
                        Backup Configured
                      </p>
                      <p style={{ fontSize: '0.875rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                        Your 12 words are saved on this wallet, so they open it. An encrypted copy is kept in this browser.
                      </p>
                    </div>
                  ) : (
                    <div className="card-md" role="status" style={{ borderLeft: '3px solid var(--accent)' }}>
                      <p style={{ fontWeight: 600, fontSize: '0.875rem', marginBottom: '0.25rem' }}>
                        {wordsWork === false ? 'These words do not open this wallet' : reading ? 'Checking your 12 words' : 'Not known yet if these words open this wallet'}
                      </p>
                      <p style={{ fontSize: '0.875rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                        {wordsWork === false
                          ? 'This browser keeps 12 words, but they are not saved on this wallet. They may belong to another wallet of yours, so keep them.' + (elsewhere ? '' : ' Make new ones for this wallet.')
                          : keptWords?.publicKey
                            ? reading ? 'Veil is reading this wallet on Stellar.' : 'Veil could not read this wallet on Stellar. Open this page again in a moment.'
                            : 'This browser keeps 12 words, and they may belong to another wallet of yours. Type your passphrase below, and Veil checks them with this wallet.'}
                      </p>
                      {!elsewhere && (wordsWork === false || !keptWords?.publicKey) && (
                        <button className="veil-btn veil-btn--sm" style={{ marginTop: '0.875rem' }} onClick={handleGenerateBackup} disabled={loading || !fromHere}>
                          Make 12 words for this wallet
                        </button>
                      )}
                    </div>
                  )}

                  {wordsWork && addressForPaper}

                  {backupMnemonic ? (
                    <div>
                      <label style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                        Your recovery phrase
                      </label>
                      <div className="card-md" style={{ background: 'var(--card)', border: '1px dashed var(--up)', padding: '1rem', textAlign: 'center' }}>
                        <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '1.05rem', wordSpacing: '0.5em', letterSpacing: '0.03em', color: 'var(--fg)', lineHeight: 1.8 }}>
                          {backupMnemonic}
                        </p>
                      </div>
                      <button
                        className="btn"
                        style={{ marginTop: '0.75rem', border: '1px solid var(--line)' }}
                        onClick={() => setBackupMnemonic('')}
                      >
                        Hide Phrase
                      </button>
                    </div>
                  ) : (
                    <div>
                      <label style={{ fontSize: '0.8125rem', color: 'color-mix(in srgb, var(--fg) 60%, transparent)', display: 'block', marginBottom: '0.5rem', fontWeight: 500 }}>
                        Reveal recovery phrase
                      </label>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        <input
                          className="input-field"
                          type="password"
                          placeholder="Enter your encryption passphrase"
                          value={revealPassphrase}
                          onChange={e => setRevealPassphrase(e.target.value)}
                        />
                        <button className="btn-gold" onClick={handleRevealBackup} disabled={loading || !revealPassphrase}>
                          Reveal
                        </button>
                      </div>
                    </div>
                  )}

                  <hr style={{ border: 'none', borderTop: '1px solid var(--line)', margin: '1rem 0' }} />

                  <button
                    className="btn"
                    style={{ border: '1px solid rgba(220, 38, 38, 0.3)', color: 'rgba(220, 38, 38, 0.8)' }}
                    onClick={handleDisableBackup}
                    disabled={loading}
                  >
                    Delete Local Backup
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  )
}
