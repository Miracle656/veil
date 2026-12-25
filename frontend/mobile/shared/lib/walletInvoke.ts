/**
 * How the app says why a call failed on the network, for the copied
 * lib/sorobanTx.ts. The website's file of this name signs for the wallet's contract
 * with the browser's own crypto; the app has lib/contractInvoke.ts for that. So
 * this is one function of it, as it stands there
 * (shared/__tests__/copyShared.test.ts checks that).
 */
export function describeFailure(result: any, label = 'soroban'): string {
  const status: string = result.status
  const debugInfo: Record<string, unknown> = { status }

  try {
    if (result.resultXdr?.toXDR) debugInfo.resultXdr = result.resultXdr.toXDR('base64')
  } catch { /* ignore */ }
  try {
    if (result.resultMetaXdr?.toXDR) debugInfo.resultMetaXdr = result.resultMetaXdr.toXDR('base64')
  } catch { /* ignore */ }

  const errs: string[] = []
  try {
    const meta = result.resultMetaXdr
    let sorobanMeta: any = null
    try {
      const sw = meta?.switch?.()?.name
      if (sw === 'transactionMetaV3') sorobanMeta = meta.v3?.()?.sorobanMeta?.()
      else if (sw === 'transactionMetaV4') sorobanMeta = meta.v4?.()?.sorobanMeta?.()
      else sorobanMeta = meta?.v3?.()?.sorobanMeta?.() ?? meta?.v4?.()?.sorobanMeta?.()
    } catch { /* fall through */ }

    const events = sorobanMeta?.diagnosticEvents?.() ?? []
    for (const diag of events) {
      try {
        const body = diag.event().body().v0?.()
        if (!body) continue
        const topics = body.topics() ?? []
        if (topics.length === 0) continue
        const first = topics[0]
        if (first.switch().name !== 'scvSymbol' || first.sym().toString() !== 'error') continue
        const errVal = topics[1]
        if (!errVal || errVal.switch().name !== 'scvError') continue
        const scErr = errVal.error()
        const t = scErr.switch().name
        let code: string | number = '?'
        if (t === 'sceContract') code = scErr.contractCode()
        else { try { code = scErr.code()?.name ?? '?' } catch { /* */ } }
        errs.push(`${t}=${code}`)
      } catch { /* skip event */ }
    }
  } catch { /* ignore */ }

  // eslint-disable-next-line no-console
  console.error(`[${label}] tx failed`, debugInfo, 'parsed errors:', errs)

  if (errs.length > 0) return `${status} | ${errs.join(' / ')}`
  if (typeof debugInfo.resultXdr === 'string') {
    return `${status} (resultXdr: ${(debugInfo.resultXdr as string).slice(0, 120)}…)`
  }
  return status
}
