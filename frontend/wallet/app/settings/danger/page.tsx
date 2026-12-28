'use client'

import { Pending } from '@/components/ui/primitives'
import { inclusionFee } from '@/lib/fees'
import { useEffect, useState, useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  Keypair,
  TransactionBuilder,
  BASE_FEE,
  Operation,
  Horizon,
} from '@stellar/stellar-sdk'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import { errorInWords } from '@/lib/horizonError'
import { getNetwork, walletConfig } from '@/lib/network'
import { hasNoPasskeyHere, resetFeePayer } from '@/lib/feePayer'
import { VeilMark } from '@/components/ui/VeilMark'
import { ThemeToggle } from '@/components/ThemeToggle'
import { useInvisibleWallet } from '@veil/sdk'
import { walletLocal, walletSession, clearActiveNetworkWallet, otherOnThisPasskey } from '@/lib/walletStorage'
import { submitClassic } from '@/lib/submitClassic'
import { applyTxDeadline } from '@/lib/txValidity'
import { loadBlendPositions } from '@/lib/blend'
import { readVaultShares } from '@/lib/defindex'
import { depositAddresses } from '@/lib/depositAddresses'
import { onlyUsedElsewhere } from '@/lib/depositKind'
import { issuerOf } from '@/lib/depositToPay'
import { within } from '@/lib/timeLimit'
import { formatTxAmount } from '@/lib/formatTxAmount'
import { readContractAssetBalances, readContractXlm } from '@/lib/contractAssets'
import { useWalletSetup } from '@/hooks/useWalletSetup'
import { placesOn } from '@/lib/yield/places'

const Server = Horizon.Server
const network = getNetwork()

const LENT_OUT = 'You still have money lent out from this account. Take it out first, on Yield or on Earn. Then you can merge.'
const LENT_NO_PASSKEY =
  'You still have money lent out from this account, so it cannot be merged. This wallet was recovered from its 12 words and has no passkey here, so it cannot take that money out yet.'
const LENT_UNREAD = 'Could not read whether you have money lent out from this account, so it was not merged. Go back and try again in a moment.'

/**
 * Why `account` cannot be merged yet, or null. What it lent stays there under
 * it, and the merge clears its key from this browser. Every place Earn and Yield
 * use is asked, testnet's DeFindex vault too, and one that does not answer stops
 * the merge.
 */
async function lentProblem(account: string): Promise<string | null> {
  try {
    const { places } = placesOn(network.name)
    const idsOf = (kind: 'pool' | 'vault') => places.filter((place) => place.kind === kind).map((place) => place.id)
    const [positions, shares] = await Promise.all([
      loadBlendPositions(account, { strict: true, extraPools: idsOf('pool') }),
      Promise.all(idsOf('vault').map((vault) => readVaultShares(vault, account, network))),
    ])
    return positions.length > 0 || shares.some((held) => held > 0n) ? (hasNoPasskeyHere() ? LENT_NO_PASSKEY : LENT_OUT) : null
  } catch {
    return LENT_UNREAD
  }
}

/** After this long without an answer, it could not be read. */
const READ_LIMIT_MS = 15_000

/** What is in the wallet's own address, which a merge does not touch: "25 XLM", "" for nothing, and null when it could not be read. */
async function heldApart(wallet: string): Promise<string | null> {
  try {
    const eurc = { code: 'EURC', issuer: issuerOf('EURC'), balance: '0' }
    const read = await within(Promise.all([readContractXlm(wallet), readContractAssetBalances(wallet, [eurc], { strict: true })]), READ_LIMIT_MS)
    if (!read || read[0] === null) return null
    const [xlm, assets] = read
    return [{ code: 'XLM', balance: xlm.toFixed(7) }, ...assets]
      .filter(({ balance }) => Number(balance) > 0)
      .map(({ code, balance }) => `${formatTxAmount(balance)} ${code}`)
      .join(' and ')
  } catch {
    return null
  }
}

type Step = 'address' | 'preview' | 'confirm' | 'success'

export default function DangerPage() {
  const router = useRouter()
  useInactivityLock()

  const wallet = useInvisibleWallet(walletConfig)

  const [step, setStep] = useState<Step>('address')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Account details
  const [feePayerAddress, setFeePayerAddress] = useState<string | null>(null)
  const [feePayerSecret, setFeePayerSecret] = useState<string | null>(null)
  const [currentBalance, setCurrentBalance] = useState<string>('0')
  /** The wallet's own address, and what stays behind in it. Undefined while that is read. */
  const [walletAddress, setWalletAddress] = useState<string | null>(null)
  const [apart, setApart] = useState<string | null | undefined>(undefined)
  const setup = useWalletSetup(apart && step !== 'success' ? walletAddress : null)

  // Inputs
  const [destinationAddress, setDestinationAddress] = useState('')
  const [confirmAddress, setConfirmAddress] = useState('')
  /** Whether deposit addresses go with the wallet: their names are in this browser and nowhere else. */
  const [hasAddresses, setHasAddresses] = useState(false)
  /** Whether the wallet on the other network opens with the same passkey. It stays, so the passkey has to. */
  const [sharesPasskey, setSharesPasskey] = useState(false)
  const [understandCheckbox, setUnderstandCheckbox] = useState(false)
  const [confirmText, setConfirmText] = useState('')

  // Transaction output
  const [txHash, setTxHash] = useState<string | null>(null)

  // ── Load current user info ──────────────────────────────────────────────────
  useEffect(() => {
    const addr = walletSession.getItem('invisible_wallet_address')
    if (!addr) {
      router.replace('/lock')
      return
    }
    setHasAddresses(depositAddresses(addr).length > 0)
    setSharesPasskey(otherOnThisPasskey())
    setWalletAddress(addr)
    void heldApart(addr).then(setApart)

    const secret =
      walletSession.getItem('veil_signer_secret') ||
      walletLocal.getItem('veil_signer_secret')
    
    if (!secret) {
      setError('No fee-payer signing key found. Please set up your wallet first.')
      return
    }

    try {
      const kp = Keypair.fromSecret(secret)
      setFeePayerAddress(kp.publicKey())
      setFeePayerSecret(secret)
    } catch (e) {
      setError('Invalid local signing credentials. Please log in again.')
    }
  }, [router])

  // ── Fetch balance for Preview step ──────────────────────────────────────────
  const fetchBalance = useCallback(async () => {
    if (!feePayerAddress) return
    setLoading(true)
    setError(null)
    try {
      const server = new Server(network.horizonUrl)
      const account = await server.loadAccount(feePayerAddress)
      const native = account.balances.find((b: any) => b.asset_type === 'native')
      const bal = native ? native.balance : '0'
      setCurrentBalance(bal)
      setError(await lentProblem(feePayerAddress))
    } catch (err: any) {
      console.error(err)
      setError(
        err.status === 404
          ? 'Fee-payer account not found on-chain. It may have no balance or already been merged.'
          : 'Could not fetch current account balance. Please check your network connection.'
      )
    } finally {
      setLoading(false)
    }
  }, [feePayerAddress])

  useEffect(() => {
    if (step === 'preview') {
      fetchBalance()
    }
  }, [step, fetchBalance])

  // ── Step 1 Validation & Navigation ──────────────────────────────────────────
  const handleAddressNext = () => {
    setError(null)

    if (!destinationAddress) {
      setError('Destination address is required.')
      return
    }

    if (destinationAddress !== confirmAddress) {
      setError('Destination addresses do not match.')
      return
    }

    try {
      const kp = Keypair.fromPublicKey(destinationAddress)
      if (!destinationAddress.startsWith('G')) {
        throw new Error()
      }
    } catch {
      setError('Destination address must be a valid Stellar public key (starting with G).')
      return
    }

    if (destinationAddress === feePayerAddress) {
      setError('Destination address cannot be the same as your current fee-payer address.')
      return
    }

    setStep('preview')
  }

  // ── Execution of the Merge transaction ─────────────────────────────────────
  const handleMergeSubmit = async () => {
    if (!understandCheckbox) {
      setError('You must check the box to confirm you understand this is irreversible.')
      return
    }

    if (confirmText !== 'MERGE') {
      setError('Please type MERGE to proceed.')
      return
    }

    if (!feePayerSecret || !feePayerAddress) {
      setError('Signing key is missing. Aborting.')
      return
    }

    setLoading(true)
    setError(null)

    try {
      // Again, just before it is signed: some may have been lent since.
      const lent = await lentProblem(feePayerAddress)
      if (lent) {
        setError(lent)
        return
      }
      const server = new Server(network.horizonUrl)
      const sourceKeypair = Keypair.fromSecret(feePayerSecret)
      const account = await server.loadAccount(feePayerAddress)

      const builder = new TransactionBuilder(account, {
        fee: inclusionFee(),
        networkPassphrase: network.networkPassphrase,
      })
        .addOperation(
          Operation.accountMerge({
            destination: destinationAddress,
          })
        )
      await applyTxDeadline(builder, server)
      const transaction = builder.build()

      transaction.sign(sourceKeypair)
      setTxHash(await submitClassic(server, transaction))
      setStep('success')

      // Clear local wallet data. resetFeePayer() drops the in-memory fee-payer
      // cache and the pinned derivation mode as well (ADR 0003).
      // clearActiveNetworkWallet() wipes only THIS network's slots, so a reset
      // on testnet can never destroy a mainnet wallet (and vice versa).
      resetFeePayer()
      clearActiveNetworkWallet()

    } catch (err: any) {
      console.error(err)
      if (err.response?.data?.extras?.result_codes?.operations?.[0]) {
        const opCode = err.response.data.extras.result_codes.operations[0]
        if (opCode === 'op_has_sub_entries') {
          setError(
            'Merge failed: This account still has trustlines, active liquidity pools, or open offers. You must remove them before merging.'
          )
          return
        }
      }
      setError(errorInWords(err))
    } finally {
      setLoading(false)
    }
  }

  /** Added where money may stay behind. A wallet that came back with its 12 words has no passkey here to keep. */
  const needsPasskey = hasNoPasskeyHere() ? '' : ' Your passkey opens it, so do not delete that.'

  const handleCancel = () => {
    router.push('/settings')
  }

  return (
    <div className="wallet-shell">
      {/* Navigation Bar */}
      <nav className="wallet-nav">
        <button
          onClick={handleCancel}
          style={{
            background: 'none',
            border: 'none',
            cursor: 'pointer',
            color: 'var(--fg)',
            display: 'flex',
            alignItems: 'center',
            gap: '0.375rem',
            fontSize: '0.875rem',
          }}
          disabled={loading}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path
              d="M10 3L5 8l5 5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Settings
        </button>
        <VeilMark size={22} />
        <ThemeToggle />
      </nav>

      {/* Main Area */}
      <main className="wallet-main" style={{ maxWidth: '480px', margin: '0 auto', padding: '2rem 1rem' }}>
        
        {/* Step Indicator Header (Hide on Success) */}
        {step !== 'success' && (
          <div style={{ marginBottom: '2rem', textAlign: 'center' }}>
            <h2
              style={{
                fontFamily: 'Lora, Georgia, serif',
                fontWeight: 600,
                fontSize: '1.75rem',
                color: 'rgba(220, 38, 38, 0.95)',
                marginBottom: '0.5rem',
              }}
            >
              Account merge
            </h2>
            <p style={{ fontSize: '0.8125rem', color: 'var(--muted)' }}>
              Step {step === 'address' ? '1' : step === 'preview' ? '2' : '3'} of 3
            </p>

            {/* Simple dot indicators */}
            <div style={{ display: 'flex', justifyContent: 'center', gap: '0.5rem', marginTop: '0.75rem' }}>
              <span
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: step === 'address' ? 'rgba(220,38,38,0.8)' : 'var(--line)',
                  transition: 'background-color 0.2s',
                }}
              />
              <span
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: step === 'preview' ? 'rgba(220,38,38,0.8)' : 'var(--line)',
                  transition: 'background-color 0.2s',
                }}
              />
              <span
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: step === 'confirm' ? 'rgba(220,38,38,0.8)' : 'var(--line)',
                  transition: 'background-color 0.2s',
                }}
              />
            </div>
          </div>
        )}

        {/* Global Error Display */}
        {error && (
          <div
            className="card-md"
            style={{
              borderColor: 'rgba(220, 38, 38, 0.4)',
              background: 'rgba(220, 38, 38, 0.05)',
              marginBottom: '1.5rem',
              padding: '1rem',
            }}
          >
            <p style={{ fontSize: '0.875rem', color: 'rgba(248, 113, 113, 0.9)', lineHeight: 1.5 }}>
              {error}
            </p>
            {error === LENT_OUT && (
              <p style={{ display: 'flex', gap: '1.25rem', marginTop: '0.75rem', fontSize: '0.875rem' }}>
                <Link href="/yield" className="veil-inline">Open Yield</Link>
                <Link href="/earn" className="veil-inline">Open Earn</Link>
              </p>
            )}
          </div>
        )}

        {hasAddresses && step !== 'success' && (
          <p style={{ marginBottom: '1.5rem', fontSize: '0.875rem', color: 'var(--fg)', lineHeight: 1.6 }}>
            This also removes your deposit addresses and their names from this browser. To keep them, first save the list on{' '}
            <Link href="/receive/addresses" className="veil-inline">Deposit addresses</Link>.
          </p>
        )}

        {sharesPasskey && (
          <p style={{ marginBottom: '1.5rem', fontSize: '0.875rem', color: 'var(--fg)', lineHeight: 1.6 }}>
            Your {network.name === 'mainnet' ? 'test' : 'mainnet'} wallet opens with the same passkey. It stays as it is, with
            what is in it. Keep the passkey: it is the key to that wallet.
          </p>
        )}

        {/* STEP 1: Address Input */}
        {step === 'address' && (
          <div className="card" style={{ border: '1px solid rgba(220, 38, 38, 0.2)', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <p style={{ fontSize: '0.875rem', color: 'var(--muted)', lineHeight: 1.6 }}>
              This closes your spending account and sends the XLM in it to another Stellar account. Which one?
            </p>

            <div>
              <label
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  display: 'block',
                  marginBottom: '0.5rem',
                  fontWeight: 500,
                }}
              >
                Destination address
              </label>
              <input
                className="input-field mono"
                type="text"
                placeholder="G..."
                value={destinationAddress}
                onChange={(e) => setDestinationAddress(e.target.value.trim())}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div>
              <label
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  display: 'block',
                  marginBottom: '0.5rem',
                  fontWeight: 500,
                }}
              >
                Re-enter destination address
              </label>
              <input
                className="input-field mono"
                type="text"
                placeholder="G..."
                value={confirmAddress}
                onChange={(e) => setConfirmAddress(e.target.value.trim())}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
              <button
                className="btn-gold"
                style={{ flex: 1, backgroundColor: 'rgba(220, 38, 38, 0.85)', color: 'var(--fg)' }}
                onClick={handleAddressNext}
              >
                Next step
              </button>
              <button
                className="btn-ghost"
                style={{ flex: 1 }}
                onClick={handleCancel}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: Balance Preview */}
        {step === 'preview' && (
          <div className="card" style={{ border: '1px solid rgba(220, 38, 38, 0.2)', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div style={{ borderBottom: '1px solid var(--line)', paddingBottom: '1rem' }}>
              <p
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  fontWeight: 500,
                  marginBottom: '0.25rem',
                }}
              >
                Account to merge
              </p>
              <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.8125rem', color: 'var(--fg)', wordBreak: 'break-all' }}>
                {feePayerAddress}
              </p>
            </div>

            <div style={{ borderBottom: '1px solid var(--line)', paddingBottom: '1rem' }}>
              <p
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  fontWeight: 500,
                  marginBottom: '0.25rem',
                }}
              >
                Transferring balance
              </p>
              <p style={{ fontSize: '1.5rem', fontWeight: 600, color: 'var(--accent)' }}>
                {loading ? <Pending label="Reading the balance" /> : `${currentBalance} XLM`}
              </p>
            </div>

            <div style={{ borderBottom: '1px solid var(--line)', paddingBottom: '1rem' }}>
              <p
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  fontWeight: 500,
                  marginBottom: '0.25rem',
                }}
              >
                Recipient address
              </p>
              <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.8125rem', color: 'var(--fg)', wordBreak: 'break-all' }}>
                {destinationAddress}
              </p>
            </div>

            {apart !== '' && (
              <div className="card-md" role="note" style={{ borderLeft: '3px solid rgba(220, 38, 38, 0.8)', paddingLeft: '1rem' }}>
                <p style={{ fontSize: '0.875rem', color: 'var(--fg)', lineHeight: 1.5 }}>
                  {apart === undefined ? 'Looking for money in your wallet’s own address…' : apart === null ? (
                    `Veil could not read whether there is money in your wallet’s own address (C…). If there is, it is not part of this and stays there.${needsPasskey}`
                  ) : (
                    <>
                      <strong>Not part of this: {apart} in your wallet’s own address.</strong> That stays there.{' '}
                      {onlyUsedElsewhere(setup) ?? ((setup === 'this-website' || setup === 'not-set-up') && <>Move it first, on <Link href="/dashboard" className="veil-inline">Home</Link>.{needsPasskey}</>)}
                    </>
                  )}
                </p>
              </div>
            )}

            <div className="card-md" style={{ borderLeft: '3px solid rgba(220, 38, 38, 0.8)', paddingLeft: '1rem' }}>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                Stellar native account merge transfers the remaining XLM and closes the account. Any trustlines, open offers, or remaining non-native balances will block the transaction on-chain.
              </p>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
              <button
                className="btn-gold"
                style={{
                  flex: 1,
                  backgroundColor: 'rgba(220, 38, 38, 0.85)',
                  color: 'var(--fg)',
                  whiteSpace: 'nowrap',
                  // Its colour is set here, over the one that shows a button is off.
                  opacity: loading || error || apart === undefined ? 0.45 : 1,
                }}
                onClick={() => setStep('confirm')}
                disabled={loading || !!error || apart === undefined}
              >
                Next step
              </button>
              <button
                className="btn-ghost"
                style={{ flex: 1 }}
                onClick={() => setStep('address')}
                disabled={loading}
              >
                Back
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Confirm & Irreversible Checkbox */}
        {step === 'confirm' && (
          <div className="card" style={{ border: '1px solid rgba(220, 38, 38, 0.3)', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div className="card-md" style={{ borderLeft: '3px solid rgb(220, 38, 38)', paddingLeft: '1rem', background: 'rgba(220,38,38,0.03)' }}>
              <p style={{ fontWeight: 600, fontSize: '0.875rem', color: 'rgb(248, 113, 113)', marginBottom: '0.25rem' }}>
                Irreversible Action
              </p>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                You are about to delete this account. You will lose access to its transaction history and address. Ensure the destination address is correct.
              </p>
            </div>

            {/* Checkbox */}
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', cursor: 'pointer', userSelect: 'none' }}>
              <input
                type="checkbox"
                checked={understandCheckbox}
                onChange={(e) => setUnderstandCheckbox(e.target.checked)}
                style={{ marginTop: '0.25rem', cursor: 'pointer' }}
              />
              <span style={{ fontSize: '0.875rem', color: 'var(--fg)', lineHeight: 1.5 }}>
                I understand that this action is irreversible and the account will be permanently deleted.
              </span>
            </label>

            {/* Text confirmation */}
            <div>
              <label
                style={{
                  fontSize: '0.8125rem',
                  color: 'var(--muted)',
                  display: 'block',
                  marginBottom: '0.5rem',
                  fontWeight: 500,
                }}
              >
                Type &quot;MERGE&quot; to confirm
              </label>
              <input
                className="input-field"
                type="text"
                placeholder="MERGE"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
              <button
                className="btn-gold"
                style={{
                  flex: 1,
                  backgroundColor: 'rgb(220, 38, 38)',
                  color: 'var(--fg)',
                  opacity: loading || !understandCheckbox || confirmText !== 'MERGE' ? 0.45 : 1,
                }}
                onClick={handleMergeSubmit}
                disabled={loading || !understandCheckbox || confirmText !== 'MERGE'}
              >
                {loading ? <span className="spinner spinner-light" /> : 'Merge Account'}
              </button>
              <button
                className="btn-ghost"
                style={{ flex: 1 }}
                onClick={() => setStep('preview')}
                disabled={loading}
              >
                Back
              </button>
            </div>
          </div>
        )}

        {/* SUCCESS STATE */}
        {step === 'success' && (
          <div className="card" style={{ border: '1px solid var(--up)', display: 'flex', flexDirection: 'column', gap: '1.25rem', textAlign: 'center' }}>
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '0.5rem' }}>
              <div
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  background: 'rgba(0, 167, 181, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--up)',
                }}
              >
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M20 6L9 17l-5-5"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>

            <h3 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.5rem', color: 'var(--up)' }}>
              Merge Successful
            </h3>

            <p style={{ fontSize: '0.875rem', color: 'var(--muted)', lineHeight: 1.6 }}>
              Your spending account is closed, and the XLM in it was sent to the destination address. This browser no longer has the wallet.
            </p>
            {apart && (
              <p role="note" style={{ fontSize: '0.875rem', color: 'var(--fg)', lineHeight: 1.6, overflowWrap: 'anywhere' }}>
                {apart} was not part of it and is still in your wallet’s own address: {walletAddress}
              </p>
            )}

            {txHash && (
              <div className="card-md" style={{ background: 'var(--card)', padding: '0.75rem', wordBreak: 'break-all' }}>
                <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginBottom: '0.25rem' }}>
                  Transaction hash
                </p>
                <a
                  href={`https://stellar.expert/explorer/${network.name === 'mainnet' ? 'public' : 'testnet'}/tx/${txHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    fontFamily: 'Inconsolata, monospace',
                    fontSize: '0.75rem',
                    color: 'var(--up)',
                    textDecoration: 'underline',
                  }}
                >
                  {txHash}
                </a>
              </div>
            )}

            <button
              className="btn-gold"
              style={{ marginTop: '0.5rem' }}
              onClick={() => router.push('/')}
            >
              Return Home
            </button>
          </div>
        )}
      </main>
    </div>
  )
}
