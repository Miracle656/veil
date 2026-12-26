'use client'

/**
 * SEP-43 popup bridge — the page the Stellar Wallets Kit adapter opens.
 *
 * The adapter in `sdk/src/stellarWalletsKit.ts` calls `window.open` with this
 * page's URL when it cannot find `window.veil` (every regular desktop or
 * mobile browser). It then sends requests over `postMessage` using the
 * protocol defined in `lib/sep43Bridge.ts`.
 *
 * What this page does
 * ───────────────────
 * 1. On mount it sends `{ veil: 1, type: 'ready' }` to `window.opener` at every
 *    registered dApp origin (from CONNECT_APPS / CONNECT_TEST_APPS), telling the
 *    adapter we are listening.
 * 2. It waits for one `{ veil: 1, type: 'request', … }` message.
 * 3. It shows the user what they are approving (address share, transaction
 *    sign, auth-entry sign, or message sign) and blocks until they act.
 * 4. It replies with `{ veil: 1, id, type: 'result', result }` on approval or
 *    `{ veil: 1, id, type: 'error', … }` on rejection/cancellation.
 *
 * Security
 * ────────
 * - Only origins registered in CONNECT_APPS / CONNECT_TEST_APPS may send
 *   requests and receive replies. In development, localhost origins are also
 *   accepted.
 * - The request must come from `window.opener` (`event.source === opener`).
 * - Both checks happen before anything is parsed or shown.
 * - A request for a different network is refused with an error.
 * - For signAuthEntry, the entry's credential address must match this wallet.
 * - Nothing is signed without an explicit user tap — no auto-approve.
 */

import { Suspense, useCallback, useEffect, useRef, useState } from 'react'

import {
  getAllowedBridgeOrigins,
  VEIL_PROTOCOL,
  describeRequest,
  errorMessage,
  extractMessage,
  extractPayload,
  isBridgeMessage,
  isAllowedBridgeOrigin,
  parseBridgeMessage,
  readyMessage,
  resultMessage,
  type Sep43Request,
} from '@/lib/sep43Bridge'
import { buildSignAuthEntry, canSignAsWallet, getFeePayerKeypair } from '@/lib/passkeySigner'
import { walletSession } from '@/lib/walletStorage'
import { getNetwork, getNetworkName } from '@/lib/network'
import {
  Address,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc as SorobanRpc,
  xdr,
} from '@stellar/stellar-sdk'
import { getWalletNonce, TX_VALID_SECONDS } from '@/lib/walletInvoke'
import { inclusionFee } from '@/lib/fees'

/** How long to wait for the first request before giving up. */
const REQUEST_TIMEOUT_MS = 15_000

type Phase =
  | 'waiting'   // waiting for the opener's request
  | 'prompt'    // request received, showing approval dialog
  | 'signing'   // passkey prompt active
  | 'done'      // finished (success or error), closing
  | 'no-opener' // window.opener is null — opened directly, not via adapter
  | 'bad-origin'// request from a disallowed origin
  | 'error'     // unexpected error

/**
 * Details decoded from the transaction or auth entry XDR for display.
 * Any field may be null if the XDR cannot be decoded or the information is
 * not present.
 */
export type TxDetails = {
  contract: string | null
  fn: string | null
}

/**
 * Decode a transaction or auth entry XDR into display details.
 * Returns null for each field we cannot read rather than throwing.
 */
export function decodeTxDetails(xdrString: string, isAuthEntry: boolean): TxDetails {
  try {
    if (isAuthEntry) {
      const entry = xdr.SorobanAuthorizationEntry.fromXDR(xdrString, 'base64')
      const inv = entry.rootInvocation()
      const fn = inv.function()
      if (fn.switch().name === 'sorobanAuthorizedFunctionTypeContractFn') {
        const call = fn.contractFn()
        return {
          contract: Address.fromScAddress(call.contractAddress()).toString(),
          fn: call.functionName().toString(),
        }
      }
      return { contract: null, fn: null }
    }

    const network = getNetwork()
    const tx = TransactionBuilder.fromXDR(xdrString, network.networkPassphrase)
    const op = (tx as any).operations?.[0]
    if (!op || op.type !== 'invokeHostFunction') return { contract: null, fn: null }

    const ihf = op as Operation.InvokeHostFunction
    const func = ihf.func
    if (func.switch().name !== 'hostFunctionTypeInvokeContract') return { contract: null, fn: null }
    const call = func.invokeContract()
    return {
      contract: Address.fromScAddress(call.contractAddress()).toString(),
      fn: call.functionName().toString(),
    }
  } catch {
    return { contract: null, fn: null }
  }
}

/**
 * Check whether the auth entry's credential address matches the wallet.
 * Returns the mismatch address when the entry belongs to a different account.
 */
export function authEntryOwner(entryXdr: string): string | null {
  try {
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, 'base64')
    const creds = entry.credentials()
    if (creds.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) {
      return null
    }
    return Address.fromScAddress(creds.address().address()).toString()
  } catch {
    return null
  }
}

// ── Shell ──────────────────────────────────────────────────────────────────

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main
      style={{
        minHeight: '100dvh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem 1rem',
      }}
    >
      <div
        className="card"
        style={{ width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: '1.1rem' }}
      >
        <p style={{ fontSize: '0.8125rem', fontWeight: 600, opacity: 0.6 }}>Veil wallet</p>
        {children}
      </div>
    </main>
  )
}

function Title({ children }: { children: React.ReactNode }) {
  return (
    <h1 style={{ fontFamily: 'Lora, Georgia, serif', fontWeight: 600, fontSize: '1.3rem', lineHeight: 1.3 }}>
      {children}
    </h1>
  )
}

function Mono({ children }: { children: React.ReactNode }) {
  return (
    <p style={{ fontFamily: 'Inconsolata, monospace', fontSize: '0.8rem', wordBreak: 'break-all', opacity: 0.8 }}>
      {children}
    </p>
  )
}

// ── Signing helpers ─────────────────────────────────────────────────────────

/**
 * Sign an XDR transaction with the wallet's passkey (for auth entries) and the
 * fee-payer key (for the transaction envelope). Returns the signed XDR and
 * optionally submits it when `submit` is true.
 *
 * The flow mirrors walletInvoke.ts:
 *  1. Parse the transaction from XDR.
 *  2. Simulate in recording mode to get auth entries.
 *  3. Sign each auth entry's HashIdPreimage with the passkey.
 *  4. Re-simulate in enforce mode for the correct footprint.
 *  5. Assemble and sign with the fee-payer key.
 *  6. If submit is true, send and wait for confirmation.
 */
async function signTransactionXdr(
  xdrString: string,
  submit: boolean,
): Promise<{ signedTxXdr: string; signerAddress: string; submitted?: { ok: boolean; kind?: string }; hash?: string }> {
  const network = getNetwork()
  const feePayer = getFeePayerKeypair()
  const rpc = new SorobanRpc.Server(network.rpcUrl)
  const walletAddress = walletSession.getItem('invisible_wallet_address') ?? ''

  const built = TransactionBuilder.fromXDR(xdrString, network.networkPassphrase)

  // Recording-mode simulation discovers auth entries.
  const sim = await rpc.simulateTransaction(built)
  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation failed: ${sim.error}`)
  }

  const latestLedger = await rpc.getLatestLedger()
  const validUntilLedger = latestLedger.sequence + 100

  const successSim = sim as SorobanRpc.Api.SimulateTransactionSuccessResponse
  const authEntries = successSim.result?.auth ?? []

  const currentNonce = walletAddress ? await getWalletNonce(rpc, walletAddress, network.networkPassphrase) : null
  const networkIdBytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(network.networkPassphrase)),
  )
  const signFn = buildSignAuthEntry()

  for (const entry of authEntries) {
    const cred = entry.credentials()
    if (cred.switch().value !== xdr.SorobanCredentialsType.sorobanCredentialsAddress().value) continue

    const addrCred = cred.address()
    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: Buffer.from(networkIdBytes),
        nonce: addrCred.nonce(),
        invocation: entry.rootInvocation(),
        signatureExpirationLedger: validUntilLedger,
      }),
    )
    const payloadHash = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new Uint8Array(preimage.toXDR())),
    )

    const webAuthnSig = (await signFn(payloadHash)) as any
    if (!webAuthnSig) throw new Error('Signing cancelled')

    const sigElements = [
      nativeToScVal(webAuthnSig.publicKey, { type: 'bytes' }),
      nativeToScVal(webAuthnSig.authData, { type: 'bytes' }),
      nativeToScVal(webAuthnSig.clientDataJSON, { type: 'bytes' }),
      nativeToScVal(webAuthnSig.signature, { type: 'bytes' }),
    ]
    if (currentNonce !== null) {
      sigElements.push(nativeToScVal(currentNonce, { type: 'u64' }))
    }

    entry.credentials(
      xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: addrCred.address(),
          nonce: addrCred.nonce(),
          signatureExpirationLedger: validUntilLedger,
          signature: xdr.ScVal.scvVec(sigElements),
        }),
      ),
    )
  }

  // Enforce-mode re-simulation for accurate footprint.
  const ihfOp = (built as any).operations[0] as Operation.InvokeHostFunction
  const feePayerAcct = await rpc.getAccount(feePayer.publicKey())
  const signedTxBuilder = new TransactionBuilder(feePayerAcct, {
    fee: inclusionFee(),
    networkPassphrase: network.networkPassphrase,
  })
    .addOperation(
      Operation.invokeHostFunction({ func: ihfOp.func, auth: authEntries }),
    )
    .setTimeout(TX_VALID_SECONDS)
    .build()

  const sim2 = await rpc.simulateTransaction(signedTxBuilder)
  if (SorobanRpc.Api.isSimulationError(sim2)) {
    throw new Error(`Re-simulation failed: ${sim2.error}`)
  }

  const assembled = SorobanRpc.assembleTransaction(signedTxBuilder, sim2).build()
  assembled.sign(feePayer)

  if (!submit) {
    return { signedTxXdr: assembled.toXDR(), signerAddress: walletAddress }
  }

  // Submit and wait for confirmation.
  const sendResult = await rpc.sendTransaction(assembled)
  if (sendResult.status === 'ERROR') {
    return {
      signedTxXdr: assembled.toXDR(),
      signerAddress: walletAddress,
      submitted: { ok: false, kind: 'error' },
      hash: sendResult.hash,
    }
  }

  for (let i = 0; i < 30; i++) {
    let txResult: SorobanRpc.Api.GetTransactionResponse | null
    try {
      txResult = await rpc.getTransaction(sendResult.hash)
    } catch {
      txResult = null
    }
    if (txResult !== null && txResult.status !== SorobanRpc.Api.GetTransactionStatus.NOT_FOUND) {
      return {
        signedTxXdr: assembled.toXDR(),
        signerAddress: walletAddress,
        submitted: { ok: txResult.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS },
        hash: sendResult.hash,
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }

  return {
    signedTxXdr: assembled.toXDR(),
    signerAddress: walletAddress,
    submitted: { ok: false, kind: 'offline' },
    hash: sendResult.hash,
  }
}

/**
 * Sign a Soroban auth entry XDR. The entry's credential address must match
 * the current wallet; throws when it belongs to a different account.
 * Returns the signed auth entry as base64.
 */
async function signAuthEntryXdr(entryXdr: string): Promise<{ signedAuthEntry: string; signerAddress: string }> {
  const network = getNetwork()
  const rpc = new SorobanRpc.Server(network.rpcUrl)
  const walletAddress = walletSession.getItem('invisible_wallet_address') ?? ''

  const entry = xdr.SorobanAuthorizationEntry.fromXDR(entryXdr, 'base64')
  const latestLedger = await rpc.getLatestLedger()
  const validUntilLedger = latestLedger.sequence + 100

  // Verify the entry belongs to this wallet before signing.
  const entryAddress = authEntryOwner(entryXdr)
  if (entryAddress && walletAddress && entryAddress !== walletAddress) {
    throw new Error(`This auth entry is for ${entryAddress}, not for this wallet (${walletAddress}).`)
  }

  const networkIdBytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(network.networkPassphrase)),
  )

  const addrCred = entry.credentials().address()
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: Buffer.from(networkIdBytes),
      nonce: addrCred.nonce(),
      invocation: entry.rootInvocation(),
      signatureExpirationLedger: validUntilLedger,
    }),
  )
  const payloadHash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new Uint8Array(preimage.toXDR())),
  )

  const signFn = buildSignAuthEntry()
  const webAuthnSig = (await signFn(payloadHash)) as any
  if (!webAuthnSig) throw new Error('Signing cancelled')

  // Update the entry with the signed credentials and return as base64.
  const currentNonce = walletAddress ? await getWalletNonce(rpc, walletAddress, network.networkPassphrase) : null
  const sigElements = [
    nativeToScVal(webAuthnSig.publicKey, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.authData, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.clientDataJSON, { type: 'bytes' }),
    nativeToScVal(webAuthnSig.signature, { type: 'bytes' }),
  ]
  if (currentNonce !== null) sigElements.push(nativeToScVal(currentNonce, { type: 'u64' }))

  entry.credentials(
    xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: addrCred.address(),
        nonce: addrCred.nonce(),
        signatureExpirationLedger: validUntilLedger,
        signature: xdr.ScVal.scvVec(sigElements),
      }),
    ),
  )

  return { signedAuthEntry: entry.toXDR('base64'), signerAddress: walletAddress }
}

/**
 * Sign a free-form message with the wallet passkey. The message is hashed with
 * SHA-256 and that hash is used as the WebAuthn challenge.
 * Returns `signature` (the field the adapter reads) as base64.
 */
async function signMessageWithPasskey(message: string): Promise<{ signature: string; signerAddress: string }> {
  const walletAddress = walletSession.getItem('invisible_wallet_address') ?? ''
  const msgBytes = new TextEncoder().encode(message)
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', msgBytes))

  const signFn = buildSignAuthEntry()
  const webAuthnSig = (await signFn(hash)) as any
  if (!webAuthnSig) throw new Error('Signing cancelled')

  // Encode the full WebAuthn response as JSON → base64 so the caller can
  // reconstruct and verify it.
  const sigObj = {
    publicKey: Buffer.from(webAuthnSig.publicKey).toString('base64'),
    authData: Buffer.from(webAuthnSig.authData).toString('base64'),
    clientDataJSON: Buffer.from(webAuthnSig.clientDataJSON).toString('base64'),
    signature: Buffer.from(webAuthnSig.signature).toString('base64'),
  }

  return {
    signature: Buffer.from(JSON.stringify(sigObj)).toString('base64'),
    signerAddress: walletAddress,
  }
}

// ── Main component ──────────────────────────────────────────────────────────

function Sep43Bridge() {
  const [phase, setPhase] = useState<Phase>('waiting')
  const [request, setRequest] = useState<Sep43Request | null>(null)
  const [origin, setOrigin] = useState<string>('')
  const [sourceRef, setSourceRef] = useState<Window | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [finishText, setFinishText] = useState<string | null>(null)
  const [txDetails, setTxDetails] = useState<TxDetails | null>(null)
  const isDev = process.env.NODE_ENV !== 'production'

  // Reply helper — sends a message back to the opener at the recorded origin.
  const reply = useCallback(
    (msg: Record<string, unknown>) => {
      const target = sourceRef
      if (!target || (target as any).closed) return
      try {
        target.postMessage(msg, origin)
      } catch {
        /* opener gone */
      }
    },
    [sourceRef, origin],
  )

  const closeWindow = useCallback((msg: string) => {
    setFinishText(msg)
    setPhase('done')
    setTimeout(() => { try { window.close() } catch { /* stays open */ } }, 800)
  }, [])

  const deny = useCallback(
    (req: Sep43Request | null) => {
      if (req) reply(errorMessage(req.id, -4, 'User cancelled'))
      closeWindow('Cancelled. You can close this window.')
    },
    [reply, closeWindow],
  )

  // Set up listener on mount.
  useEffect(() => {
    const opener = window.opener as Window | null
    if (!opener) {
      setPhase('no-opener')
      return
    }

    let accepted = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const onMessage = (event: MessageEvent) => {
      if (event.source !== opener) return
      if (!isBridgeMessage(event.data)) return
      const data = event.data as Record<string, unknown>

      // If the adapter sent 'ready' back (it shouldn't, but guard it).
      if (data.type === 'ready') return

      if (!isAllowedBridgeOrigin(event.origin, isDev)) {
        setPhase('bad-origin')
        return
      }

      const parsed = parseBridgeMessage(event.data)
      if (!parsed.ok) {
        // Malformed request — tell the caller so it doesn't wait 60 s.
        try {
          opener.postMessage(
            errorMessage((data.id as string) ?? 'unknown', -3, parsed.reason),
            event.origin,
          )
        } catch { /* ignore */ }
        return
      }

      if (accepted) return // only handle one request per popup
      accepted = true
      clearTimeout(timer)

      // Refuse a request for a different network immediately.
      const walletNetwork = getNetworkName()
      if (parsed.request.network !== walletNetwork) {
        try {
          opener.postMessage(
            errorMessage(
              parsed.request.id,
              -5,
              `This wallet is on ${walletNetwork}, not ${parsed.request.network}.`,
            ),
            event.origin,
          )
        } catch { /* ignore */ }
        setErrorText(`This wallet is on ${walletNetwork}. The request was for ${parsed.request.network}.`)
        setPhase('error')
        return
      }

      setOrigin(event.origin)
      setSourceRef(opener)
      setRequest(parsed.request)

      // Decode transaction/auth-entry details for display.
      const method = parsed.request.method
      if (method === 'sign' || method === 'signAuthEntry') {
        const payload = extractPayload(parsed.request.params)
        if (payload) {
          setTxDetails(decodeTxDetails(payload, method === 'signAuthEntry'))
        }
      }

      setPhase('prompt')
    }

    window.addEventListener('message', onMessage)

    // Send 'ready' to every registered dApp origin so the adapter knows we are
    // listening. The adapter verifies event.source and event.origin before
    // trusting the reply.
    const origins = isDev
      ? [...getAllowedBridgeOrigins(), 'http://localhost:3000']
      : [...getAllowedBridgeOrigins()]
    for (const o of origins) {
      try { opener.postMessage(readyMessage(), o) } catch { /* not that origin */ }
    }

    timer = setTimeout(() => {
      if (!accepted) setPhase('error')
    }, REQUEST_TIMEOUT_MS)

    return () => {
      window.removeEventListener('message', onMessage)
      clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const approve = useCallback(async () => {
    if (!request) return
    setPhase('signing')
    try {
      let result: unknown
      const address = walletSession.getItem('invisible_wallet_address') ?? ''

      switch (request.method) {
        case 'connect':
          result = { address }
          break

        case 'sign': {
          const payload = extractPayload(request.params)
          if (!payload) throw new Error('Missing transaction XDR in request')
          const submit = request.params.submit === true
          const signed = await signTransactionXdr(payload, submit)
          result = {
            blob: signed.signedTxXdr,
            address: signed.signerAddress,
            ...(signed.hash !== undefined ? { hash: signed.hash } : {}),
            ...(signed.submitted !== undefined ? { submitted: signed.submitted } : {}),
          }
          break
        }

        case 'signAuthEntry': {
          const payload = extractPayload(request.params)
          if (!payload) throw new Error('Missing auth entry XDR in request')
          const signed = await signAuthEntryXdr(payload)
          result = { signature: signed.signedAuthEntry, address: signed.signerAddress }
          break
        }

        case 'signMessage': {
          const message = extractMessage(request.params)
          if (!message) throw new Error('Missing message in request')
          const signed = await signMessageWithPasskey(message)
          // The adapter reads `result.signature` for signMessage.
          result = { signature: signed.signature, address: signed.signerAddress }
          break
        }

        default:
          throw new Error('Unknown method')
      }

      reply(resultMessage(request.id, result))
      closeWindow('Done. You can close this window.')
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      const isCancelled = msg.includes('cancelled') || msg.includes('Cancel')
      if (isCancelled) {
        deny(request)
      } else {
        reply(errorMessage(request.id, -1, msg))
        setErrorText(msg)
        setPhase('error')
      }
    }
  }, [request, reply, closeWindow, deny])

  // ── Render ────────────────────────────────────────────────────────────────

  if (phase === 'done' && finishText) {
    return (
      <Shell>
        <Title>{finishText}</Title>
      </Shell>
    )
  }

  if (phase === 'no-opener') {
    return (
      <Shell>
        <Title>Open this from a dApp.</Title>
        <p style={{ opacity: 0.7 }}>
          This page only works when a dApp opens it. Close this window and use Veil from an app that
          supports the Stellar Wallets Kit.
        </p>
      </Shell>
    )
  }

  if (phase === 'bad-origin') {
    return (
      <Shell>
        <Title>This request cannot be used.</Title>
        <p style={{ opacity: 0.8 }}>
          The page that opened this window is not allowed to use Veil here. Close this window.
        </p>
      </Shell>
    )
  }

  if (phase === 'error') {
    return (
      <Shell>
        <Title>Something went wrong.</Title>
        {errorText && <p style={{ opacity: 0.8 }}>{errorText}</p>}
        <button className="btn-ghost" onClick={() => { try { window.close() } catch { /* */ } }}>
          Close
        </button>
      </Shell>
    )
  }

  if (phase === 'waiting' || !request) {
    return (
      <Shell>
        <Title>Waiting for the dApp…</Title>
        <p style={{ opacity: 0.6, fontSize: '0.85rem' }}>
          If nothing happens within a few seconds, go back to the dApp and try again.
        </p>
      </Shell>
    )
  }

  if (!canSignAsWallet()) {
    return (
      <Shell>
        <Title>Unlock your wallet to continue.</Title>
        <p style={{ opacity: 0.8 }}>
          Your Veil wallet is not unlocked in this browser. Open{' '}
          <a href="/" target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline' }}>
            app.useveilapp.xyz
          </a>{' '}
          in a tab, sign in, then come back here and try the dApp again.
        </p>
        <button
          className="btn-ghost"
          onClick={() => deny(request)}
        >
          Cancel
        </button>
      </Shell>
    )
  }

  if (phase === 'signing') {
    return (
      <Shell>
        <Title>Waiting for your passkey…</Title>
        <p style={{ opacity: 0.6, fontSize: '0.85rem' }}>
          Use Face ID, fingerprint or PIN to approve.
        </p>
      </Shell>
    )
  }

  // phase === 'prompt'
  const walletAddress = walletSession.getItem('invisible_wallet_address') ?? ''
  const networkName = getNetworkName()

  return (
    <Shell>
      <Title>
        {request.method === 'connect'
          ? 'Share your wallet address?'
          : request.method === 'sign'
          ? 'Sign this transaction?'
          : request.method === 'signAuthEntry'
          ? 'Authorise a contract entry?'
          : 'Sign this message?'}
      </Title>

      <p style={{ opacity: 0.8 }}>
        {describeRequest(request)}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
        <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Requesting origin</p>
        <Mono>{origin}</Mono>
      </div>

      {request.method === 'connect' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Your wallet address</p>
          <Mono>{walletAddress}</Mono>
        </div>
      )}

      {(request.method === 'sign' || request.method === 'signAuthEntry') && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Network</p>
            <Mono>{networkName} ({request.network})</Mono>
          </div>
          {txDetails?.contract && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Contract</p>
              <Mono>{txDetails.contract}</Mono>
            </div>
          )}
          {txDetails?.fn && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
              <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Function</p>
              <Mono>{txDetails.fn}</Mono>
            </div>
          )}
        </>
      )}

      {request.method === 'signMessage' && extractMessage(request.params) && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>Message</p>
          <Mono>{extractMessage(request.params)}</Mono>
        </div>
      )}

      <p style={{ fontSize: '0.8rem', opacity: 0.6 }}>
        {request.method === 'connect'
          ? 'The dApp will see your address. It cannot move your funds — every payment still needs you.'
          : 'Your passkey (Face ID / fingerprint / PIN) will be asked next.'}
      </p>

      <button className="btn-gold" onClick={approve}>
        {request.method === 'connect'
          ? 'Share address'
          : request.method === 'sign'
          ? 'Sign transaction'
          : request.method === 'signAuthEntry'
          ? 'Authorise'
          : 'Sign message'}
      </button>
      <button className="btn-ghost" onClick={() => deny(request)}>
        Cancel
      </button>
    </Shell>
  )
}

export default function Sep43BridgePage() {
  return (
    <Suspense fallback={null}>
      <Sep43Bridge />
    </Suspense>
  )
}
