'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Keypair, TransactionBuilder, Operation,
  Contract, rpc as SorobanRpc, nativeToScVal, Horizon, Memo,
} from '@stellar/stellar-sdk'
import { Nav, PageHeader, Card } from '@/components/ui/primitives'
import { walletLocal, walletSession } from '@/lib/walletStorage'
import { getNativeAssetContractId, getNetwork } from '@/lib/network'
import { inclusionFee } from '@/lib/fees'
import { beginTx, endTx } from '@/lib/txState'
import { passkeyErrorMessage } from '@/lib/passkeyAuth'
import { PASSKEY_NO_CREDENTIAL_MESSAGE, PasskeyCeremonyError } from '@/lib/passkeyOutcome'
import { useInactivityLock } from '@/hooks/useInactivityLock'
import {
  parsePayoutCsv,
  resolveAsset,
  totalsByAsset,
  type WebPayoutRow,
  type RowError,
} from '@/lib/bulkPayoutWeb'
import { shortAddress } from '@/lib/about'
import {
  forgetPayout, keepPayout, payoutLines, readPayout, type PayoutRecord,
} from '@/lib/bulkPayoutRecord'
import { submitPayoutRows } from '@/lib/bulkPayoutSubmit'
import { networkClock } from '@/lib/networkClock'
import { applyTxDeadline } from '@/lib/txValidity'
import { verifiedAsset } from '@/lib/assets'
import { parseUnits } from '@/lib/yield/units'
import { assembleCall, signCall } from '@veil/testnet-fees'
import { submitClassic } from '@/lib/submitClassic'
import { notSent } from '@/lib/txFailed'
import { SEQUENCE_USED_POLLS, UnconfirmedTransactionError } from '@/lib/txUnconfirmed'
import { lookForTransaction, sendAndWait } from '@/lib/walletInvoke'
import { TxLink } from '@/components/ui/Job'
import { whenFree } from '@/lib/rpcAsk'

const Server = Horizon.Server

type Step = 'input' | 'review' | 'signing' | 'done'

const walletAddress = () => walletSession.getItem('invisible_wallet_address') ?? ''

/** Who issues a coin of the list ("USDC:G…"). Anybody can give a coin a known name, so one that Veil does not know is said to be that, with its whole issuer. */
function IssuedBy({ asset }: { asset: string }) {
  const [code, issuer] = asset.split(':')
  if (!issuer) return null
  const known = verifiedAsset(code, issuer, getNetwork().name)
  return (
    <p style={{ fontSize: '0.75rem', color: known ? 'var(--muted)' : 'rgba(220,38,38,0.9)', overflowWrap: 'anywhere' }}>
      {known ? `Issued by ${known.issuerName}, ${shortAddress(issuer)}` : `Veil does not know this coin. Its issuer is ${issuer}. Check it before you pay.`}
    </p>
  )
}

const PLACEHOLDER =
  'recipient,amount,asset,issuer,memo\nGCSWM5I2FRYFIDSVJDGLWDH4TMQZY6IVT4JDF2SCFW6PPJ56TSBH23NO,10,XLM,,\nGCSWM5I2FRYFIDSVJDGLWDH4TMQZY6IVT4JDF2SCFW6PPJ56TSBH23NO,25,USDC,GD2VUFNSFXBAVZEZIU6VRPFU2KMSU4VQKP65SCE4TR5C2MJPLJ6VEAIM,payroll'

export default function BulkPayoutPage() {
  const router = useRouter()
  useInactivityLock()

  const [step, setStep] = useState<Step>('input')
  const [csvText, setCsvText] = useState('')
  const [rows, setRows] = useState<WebPayoutRow[]>([])
  const [parseErrors, setParseErrors] = useState<RowError[]>([])
  /** The payout that is running, or the last one, until the person has seen what came of it. */
  const [payout, setPayout] = useState<PayoutRecord | null>(null)
  const [signing, setSigning] = useState(false)
  const left = useRef(false)

  useEffect(() => {
    left.current = false
    const wallet = walletAddress()
    // What is kept, and what is paid, belongs to a wallet.
    if (!wallet) { router.replace('/lock'); return }
    const kept = readPayout(wallet)
    if (kept) {
      setPayout(kept)
      setStep('done')
    }
    // Leaving the page stops it before the next row.
    return () => { left.current = true }
  }, [router])

  // A reload stops it too, so the browser asks first.
  useEffect(() => {
    if (!signing) return
    const ask = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [signing])

  const network = getNetwork()

  function handleParse() {
    const { rows: parsedRows, errors } = parsePayoutCsv(csvText)
    setParseErrors(errors)
    setRows(errors.length === 0 ? parsedRows : [])
    setStep(errors.length === 0 && parsedRows.length > 0 ? 'review' : 'input')
  }

  /**
   * A row that got no answer is looked up for a few seconds. It says what came
   * of it, and the next row can only be sent once this one is in a ledger.
   */
  async function lookItUp(err: unknown): Promise<string> {
    if (!(err instanceof UnconfirmedTransactionError)) throw err
    const rpcServer = new SorobanRpc.Server(network.rpcUrl)
    if (await lookForTransaction(rpcServer, err.hash, 'bulk-payout', SEQUENCE_USED_POLLS) === 'went through') return err.hash
    throw err
  }

  /** `sending` is given the hash just before the row is sent. */
  async function submitOneRow(row: WebPayoutRow, sending: (hash: string) => void): Promise<string> {
    const signerSecret = walletSession.getItem('veil_signer_secret')
      || walletLocal.getItem('veil_signer_secret')
    if (!signerSecret) throw new Error('Signing key not found. Set up a fee-payer first.')
    const feePayerKp = Keypair.fromSecret(signerSecret)
    const asset = resolveAsset(row)

    if (row.recipient.startsWith('G')) {
      const horizonServer = new Server(network.horizonUrl)
      const account = await horizonServer.loadAccount(feePayerKp.publicKey())
      const builder = new TransactionBuilder(account, {
        fee: inclusionFee(),
        networkPassphrase: network.networkPassphrase,
      }).addOperation(Operation.payment({
        destination: row.recipient,
        asset,
        amount: row.amount,
      }))
      if (row.memo) builder.addMemo(Memo.text(row.memo))
      await applyTxDeadline(builder, horizonServer)
      const tx = builder.build()
      tx.sign(feePayerKp)
      return submitClassic(horizonServer, tx, sending).catch(lookItUp)
    }

    // A contract recipient is paid with the asset's own contract, exactly as
    // single-send does. Such a payment cannot carry a memo (validateRow).
    const rpcServer = new SorobanRpc.Server(network.rpcUrl)
    const feePayerAcct = await rpcServer.getAccount(feePayerKp.publicKey())
    const sacId = asset.isNative() ? getNativeAssetContractId() : asset.contractId(network.networkPassphrase)
    const sacContract = new Contract(sacId)
    const units = parseUnits(row.amount)
    if (units === null) throw new Error('This amount cannot be paid.')

    const sacBuilder = new TransactionBuilder(feePayerAcct, {
      fee: inclusionFee(),
      networkPassphrase: network.networkPassphrase,
    })
      .addOperation(sacContract.call(
        'transfer',
        nativeToScVal(feePayerKp.publicKey(), { type: 'address' }),
        nativeToScVal(row.recipient, { type: 'address' }),
        nativeToScVal(units, { type: 'i128' }),
      ))
    await applyTxDeadline(sacBuilder, networkClock())
    const tx = sacBuilder.build()

    const sim = await whenFree(() => rpcServer.simulateTransaction(tx))
    if (SorobanRpc.Api.isSimulationError(sim)) throw notSent(sim.error)
    const signed = signCall(assembleCall(tx, sim), feePayerKp)
    return sendAndWait(rpcServer, signed, 'bulk-payout', sending).catch(lookItUp)
  }

  async function handleSignAndSubmit() {
    beginTx()
    setSigning(true)
    setPayout(null)
    setStep('signing')
    try {
      const wallet = walletAddress()
      if (!wallet) { router.replace('/lock'); return }
      const keyId = walletLocal.getItem('invisible_wallet_key_id')
      if (!keyId) throw new PasskeyCeremonyError('refused', PASSKEY_NO_CREDENTIAL_MESSAGE)
      if (keyId !== 'recovery') {
        const normalized = keyId.replace(/-/g, '+').replace(/_/g, '/')
        const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4)
        const credIdBin = atob(padded)
        const credId = Uint8Array.from(credIdBin, c => c.charCodeAt(0))
        const challenge = crypto.getRandomValues(new Uint8Array(32))
        const assertion = await navigator.credentials.get({
          publicKey: {
            challenge,
            allowCredentials: [{ id: credId, type: 'public-key' }],
            userVerification: 'required',
          },
        })
        if (!assertion) throw new Error('Passkey verification was cancelled.')
      }

      // Another window may have paid this list, or be paying it now.
      const kept = readPayout(wallet)
      if (kept) {
        setPayout(kept)
        setStep('done')
        return
      }
      let record: PayoutRecord = { rows, outcomes: [], sending: null }
      const change = (next: Partial<PayoutRecord>) => {
        record = { ...record, ...next }
        setPayout(record)
        keepPayout(wallet, record)
      }
      change({})
      await submitPayoutRows(
        rows,
        (row, number) => submitOneRow(row, (hash) => {
          if (left.current) throw new Error('This page was left before the row was sent, so it was not paid.')
          change({ sending: { row: number, hash } })
        }),
        (outcome) => {
          // Left: the record is this row's only while it says that it is being sent.
          const hash = record.sending?.hash
          if (left.current && (!hash || readPayout(wallet)?.sending?.hash !== hash)) return
          // The payment is over, so a full store must not stop the rows after it: they are kept before they are sent.
          try { change({ outcomes: [...record.outcomes, outcome], sending: null }) } catch { /* still on the screen */ }
        },
        () => left.current,
      )
      setStep('done')
    } catch (err: unknown) {
      setParseErrors([{ row: 0, field: 'recipient', message: passkeyErrorMessage(err) }])
      setStep('review')
    } finally {
      setSigning(false)
      endTx()
    }
  }

  const lines = payout ? payoutLines(payout) : []
  const unsent = lines.filter((line) => line.outcome === null).length
  const unconfirmed = lines.filter((line) => line.outcome?.status === 'unconfirmed').length
  const totals = totalsByAsset(rows)
  const feeXlm = ((Number(inclusionFee()) * rows.length) / 10_000_000).toFixed(7)

  return (
    <div className="wallet-shell" style={{ padding: '1.5rem 1.25rem 4rem' }}>
      <Nav title="Bulk payout" onBack={signing ? undefined : () => router.push('/dashboard')} />
      <div style={{ maxWidth: 560, width: '100%', margin: '0 auto' }}>
        <div style={{ marginBottom: '1.5rem' }}>
          <PageHeader title="Bulk payout" />
        </div>

        {step === 'input' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <p style={{ fontSize: '0.875rem', color: 'var(--muted)' }}>
              Paste a CSV with columns: recipient, amount, asset, issuer (optional for XLM), memo (optional).
            </p>
            <textarea
              className="input-field mono"
              rows={10}
              placeholder={PLACEHOLDER}
              value={csvText}
              onChange={e => setCsvText(e.target.value)}
              spellCheck={false}
              style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.8125rem', resize: 'vertical' }}
            />
            {parseErrors.length > 0 && (
              <Card>
                <p style={{ fontSize: '0.8125rem', color: 'rgba(220,38,38,0.9)', marginBottom: '0.5rem', fontWeight: 600 }}>
                  {parseErrors.length} row{parseErrors.length === 1 ? '' : 's'} need fixing
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.375rem' }}>
                  {parseErrors.map((e, i) => (
                    <p key={i} style={{ fontSize: '0.8125rem', color: 'var(--muted)' }}>
                      {e.row > 0 ? `Row ${e.row}: ` : ''}{e.message}
                    </p>
                  ))}
                </div>
              </Card>
            )}
            <button className="btn-gold" onClick={handleParse} disabled={!csvText.trim()}>
              Validate rows
            </button>
          </div>
        )}

        {step === 'review' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <Card>
              <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', fontWeight: 500, marginBottom: '0.625rem' }}>
                {rows.length} recipient{rows.length === 1 ? '' : 's'}
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {Object.entries(totals).map(([key, amt]) => (
                  <div key={key}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                      <span style={{ color: 'var(--muted)' }}>{key.split(':')[0]}</span>
                      <span style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--accent)' }}>{amt}</span>
                    </div>
                    <IssuedBy asset={key} />
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8125rem', marginTop: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--line)' }}>
                  <span style={{ color: 'var(--muted)' }}>Network fee ({rows.length} tx)</span>
                  <span style={{ fontFamily: 'Inconsolata, monospace', color: 'var(--muted)' }}>{feeXlm} XLM</span>
                </div>
              </div>
            </Card>

            {parseErrors.length > 0 && (
              <Card>
                <p style={{ fontSize: '0.8125rem', color: 'rgba(220,38,38,0.9)' }}>{parseErrors[0].message}</p>
              </Card>
            )}

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button className="btn" style={{ flex: 1, border: '1px solid var(--line)' }} onClick={() => setStep('input')}>
                Back
              </button>
              <button className="btn-gold" style={{ flex: 2 }} onClick={handleSignAndSubmit} disabled={signing}>
                Sign &amp; send {rows.length} payment{rows.length === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        )}

        {step === 'signing' && (
          <Card>
            <p style={{ fontSize: '0.875rem', marginBottom: '0.75rem' }}>
              Sending {payout?.outcomes.length ?? 0} of {rows.length}…
            </p>
            <span className="spinner" />
            <p style={{ fontSize: '0.8125rem', color: 'var(--muted)', marginTop: '0.75rem' }}>
              Keep this page open. Rows that are not sent yet are not paid if you leave.
            </p>
          </Card>
        )}

        {step === 'done' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <Card>
              <p style={{ fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem' }}>
                {lines.filter(({ outcome }) => outcome?.status === 'success').length} of {lines.length} sent{unconfirmed > 0 && `, ${unconfirmed} not confirmed`}
              </p>
              {unsent > 0 && (
                <p role="status" style={{ fontSize: '0.8125rem', color: 'var(--muted)' }}>
                  This payout stopped before it was finished. {unsent} row{unsent === 1 ? ' was' : 's were'} not sent. If it
                  is still running in another window, wait for it there.
                </p>
              )}
            </Card>
            {lines.map(({ row, recipient, amount, assetCode, outcome: o }) => (
              <Card key={row} padded={false}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', padding: '0.75rem 1rem' }}>
                  <span style={{ fontSize: '0.8125rem' }}>
                    Row {row}: {amount} {assetCode} to {shortAddress(recipient)}
                  </span>
                  <span
                    style={{
                      fontSize: '0.8125rem',
                      fontFamily: 'Inconsolata, monospace',
                      whiteSpace: 'nowrap',
                      color: !o ? 'var(--muted)' : { success: 'var(--up)', unconfirmed: 'var(--accent)', failed: 'rgba(220,38,38,0.9)' }[o.status],
                    }}
                  >
                    {!o ? 'Not sent' : o.status === 'success' ? `✓ ${o.txHash?.slice(0, 10)}…` : o.status === 'failed' ? '✗ Failed' : 'Not confirmed yet'}
                  </span>
                </div>
                {o && o.status !== 'success' && (
                  <div style={{ padding: '0 1rem 0.75rem', fontSize: '0.8125rem', color: 'var(--muted)', overflowWrap: 'anywhere' }}>
                    <p>{o.status === 'failed' ? o.error : 'It may have gone through. Look at it before you pay this row again.'}</p>
                    {o.status === 'unconfirmed' && o.txHash && <p><TxLink hash={o.txHash} /></p>}
                  </div>
                )}
              </Card>
            ))}
            <button
              className="btn-gold"
              onClick={() => {
                forgetPayout(walletAddress())
                router.push('/dashboard')
              }}
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
