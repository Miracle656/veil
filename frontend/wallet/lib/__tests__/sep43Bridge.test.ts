import {
  VEIL_PROTOCOL,
  describeRequest,
  errorMessage,
  extractMessage,
  extractPayload,
  getAllowedBridgeOrigins,
  isBridgeMessage,
  isAllowedBridgeOrigin,
  parseBridgeMessage,
  readyMessage,
  resultMessage,
  type Sep43Request,
} from '../sep43Bridge'

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeRequest(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    veil: VEIL_PROTOCOL,
    type: 'request',
    id: 'req-00000001',
    method: 'connect',
    chain: 'stellar',
    network: 'mainnet',
    params: {},
    ...over,
  }
}

// ── Message shape ────────────────────────────────────────────────────────────

describe('readyMessage', () => {
  it('carries the protocol marker', () => {
    const msg = readyMessage()
    expect(msg.veil).toBe(VEIL_PROTOCOL)
    expect(msg.type).toBe('ready')
  })
})

describe('resultMessage', () => {
  it('echoes the id and wraps the result', () => {
    const msg = resultMessage('abc-00000001', { address: 'G' + 'A'.repeat(55) })
    expect(msg.veil).toBe(VEIL_PROTOCOL)
    expect(msg.id).toBe('abc-00000001')
    expect(msg.type).toBe('result')
    expect((msg.result as any).address).toMatch(/^G/)
  })
})

describe('errorMessage', () => {
  it('carries the id, code and message', () => {
    const msg = errorMessage('abc-00000001', -4, 'User cancelled')
    expect(msg.veil).toBe(VEIL_PROTOCOL)
    expect(msg.id).toBe('abc-00000001')
    expect(msg.type).toBe('error')
    expect((msg.error as any).code).toBe(-4)
    expect((msg.error as any).message).toBe('User cancelled')
  })
})

// ── isBridgeMessage ──────────────────────────────────────────────────────────

describe('isBridgeMessage', () => {
  it('recognises a message with the right protocol marker', () => {
    expect(isBridgeMessage({ veil: VEIL_PROTOCOL, type: 'request' })).toBe(true)
  })

  it('rejects wrong version, missing key, or non-objects', () => {
    expect(isBridgeMessage({ veil: 2, type: 'request' })).toBe(false)
    expect(isBridgeMessage({ type: 'request' })).toBe(false)
    expect(isBridgeMessage(null)).toBe(false)
    expect(isBridgeMessage('string')).toBe(false)
    expect(isBridgeMessage(42)).toBe(false)
  })
})

// ── parseBridgeMessage ───────────────────────────────────────────────────────

describe('parseBridgeMessage', () => {
  it('accepts a valid connect request', () => {
    const result = parseBridgeMessage(makeRequest())
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.request.method).toBe('connect')
    expect(result.request.chain).toBe('stellar')
    expect(result.request.network).toBe('mainnet')
  })

  it('accepts all four methods', () => {
    for (const method of ['connect', 'sign', 'signAuthEntry', 'signMessage']) {
      const r = parseBridgeMessage(makeRequest({ method }))
      expect(r.ok).toBe(true)
    }
  })

  it('accepts testnet', () => {
    const r = parseBridgeMessage(makeRequest({ network: 'testnet' }))
    expect(r.ok).toBe(true)
  })

  it('rejects non-request types', () => {
    expect(parseBridgeMessage(makeRequest({ type: 'ready' })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ type: 'result' })).ok).toBe(false)
  })

  it('rejects missing or invalid id', () => {
    expect(parseBridgeMessage(makeRequest({ id: undefined })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ id: 'x' })).ok).toBe(false) // too short
    expect(parseBridgeMessage(makeRequest({ id: 'a'.repeat(65) })).ok).toBe(false) // too long
    expect(parseBridgeMessage(makeRequest({ id: 'valid-id-123!@#' })).ok).toBe(false) // bad chars
  })

  it('rejects unknown methods', () => {
    expect(parseBridgeMessage(makeRequest({ method: 'deployContract' })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ method: '' })).ok).toBe(false)
  })

  it('rejects non-stellar chains', () => {
    expect(parseBridgeMessage(makeRequest({ chain: 'ethereum' })).ok).toBe(false)
  })

  it('rejects unknown networks', () => {
    expect(parseBridgeMessage(makeRequest({ network: 'futurenet' })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ network: '' })).ok).toBe(false)
  })

  it('rejects missing or non-object params', () => {
    expect(parseBridgeMessage(makeRequest({ params: 'payload' })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ params: null })).ok).toBe(false)
    expect(parseBridgeMessage(makeRequest({ params: undefined })).ok).toBe(false)
  })

  it('rejects non-bridge messages', () => {
    expect(parseBridgeMessage({ channel: 'veil-connect', kind: 'request' }).ok).toBe(false)
    expect(parseBridgeMessage(null).ok).toBe(false)
  })
})

// ── isAllowedBridgeOrigin ────────────────────────────────────────────────────

describe('isAllowedBridgeOrigin', () => {
  it('allows every registered app origin', () => {
    for (const origin of getAllowedBridgeOrigins()) {
      expect(isAllowedBridgeOrigin(origin)).toBe(true)
    }
  })

  it('allows the stakesync and xebra production origins', () => {
    expect(isAllowedBridgeOrigin('https://usestakesync.xyz')).toBe(true)
    expect(isAllowedBridgeOrigin('https://xebra.exchange')).toBe(true)
  })

  it('rejects Veil\'s own domain (not a dApp)', () => {
    expect(isAllowedBridgeOrigin('https://app.useveilapp.xyz')).toBe(false)
    expect(isAllowedBridgeOrigin('https://useveilapp.xyz')).toBe(false)
  })

  it('rejects look-alikes and variations', () => {
    expect(isAllowedBridgeOrigin('https://usestakesync.xyz.evil.com')).toBe(false)
    expect(isAllowedBridgeOrigin('http://usestakesync.xyz')).toBe(false)
    expect(isAllowedBridgeOrigin('https://usestakesync.xyz:8443')).toBe(false)
    expect(isAllowedBridgeOrigin('')).toBe(false)
    expect(isAllowedBridgeOrigin('null')).toBe(false)
  })

  it('allows localhost in dev mode only', () => {
    expect(isAllowedBridgeOrigin('http://localhost:3000', true)).toBe(true)
    // localhost:3000 is also registered as a test app origin, so it is
    // allowed even without dev mode.
    expect(isAllowedBridgeOrigin('http://localhost:3000', false)).toBe(true)
    // A port not registered in any app is dev-only.
    expect(isAllowedBridgeOrigin('http://localhost:9999', false)).toBe(false)
    expect(isAllowedBridgeOrigin('http://localhost:9999', true)).toBe(true)
    expect(isAllowedBridgeOrigin('https://localhost:3000', true)).toBe(true)
  })

  it('does not allow arbitrary hosts even in dev mode', () => {
    expect(isAllowedBridgeOrigin('http://example.com', true)).toBe(false)
    expect(isAllowedBridgeOrigin('http://127.0.0.1:3000', true)).toBe(false)
  })
})

// ── getAllowedBridgeOrigins ───────────────────────────────────────────────────

describe('getAllowedBridgeOrigins', () => {
  it('contains only https origins or registered localhost test origins', () => {
    for (const o of getAllowedBridgeOrigins()) {
      // Registered test apps may use localhost http origins.
      const isHttps = o.startsWith('https://')
      const isLocalhost = /^https?:\/\/localhost(:\d+)?$/.test(o)
      expect(isHttps || isLocalhost).toBe(true)
    }
  })

  it('does not include Veil\'s own domain', () => {
    expect(getAllowedBridgeOrigins()).not.toContain('https://app.useveilapp.xyz')
    expect(getAllowedBridgeOrigins()).not.toContain('https://useveilapp.xyz')
  })

  it('includes at least one registered app origin', () => {
    expect(getAllowedBridgeOrigins().length).toBeGreaterThan(0)
    expect(getAllowedBridgeOrigins()).toContain('https://usestakesync.xyz')
  })
})

// ── describeRequest ──────────────────────────────────────────────────────────

describe('describeRequest', () => {
  const base: Sep43Request = { id: 'req-00000001', method: 'connect', chain: 'stellar', network: 'mainnet', params: {} }

  it('describes connect', () => {
    expect(describeRequest(base)).toContain('address')
  })

  it('describes sign (no submit)', () => {
    const r = describeRequest({ ...base, method: 'sign', params: { payload: 'abc', submit: false } })
    expect(r).toContain('Sign a transaction')
    expect(r).toContain('not be submitted')
  })

  it('describes sign (with submit)', () => {
    const r = describeRequest({ ...base, method: 'sign', params: { payload: 'abc', submit: true } })
    expect(r).toContain('Sign and submit')
  })

  it('describes signAuthEntry', () => {
    expect(describeRequest({ ...base, method: 'signAuthEntry' })).toContain('contract')
  })

  it('describes signMessage', () => {
    expect(describeRequest({ ...base, method: 'signMessage' })).toContain('message')
  })
})

// ── extractPayload / extractMessage ─────────────────────────────────────────

describe('extractPayload', () => {
  it('returns the payload string when present', () => {
    expect(extractPayload({ payload: 'AAAA/base64==' })).toBe('AAAA/base64==')
  })

  it('returns null for missing, empty or non-string values', () => {
    expect(extractPayload({})).toBeNull()
    expect(extractPayload({ payload: '' })).toBeNull()
    expect(extractPayload({ payload: 42 })).toBeNull()
  })
})

describe('extractMessage', () => {
  it('returns the message string when present', () => {
    expect(extractMessage({ message: 'Hello Veil' })).toBe('Hello Veil')
  })

  it('returns null for missing, empty or non-string values', () => {
    expect(extractMessage({})).toBeNull()
    expect(extractMessage({ message: '' })).toBeNull()
    expect(extractMessage({ message: 0 })).toBeNull()
  })
})
