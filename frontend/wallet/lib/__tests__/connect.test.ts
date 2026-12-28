import {
  CONNECT_APPS,
  CONNECT_TEST_APPS,
  MAX_PAY_AMOUNT,
  decodePending,
  encodePending,
  getConnectApp,
  isAllowedContract,
  isAllowedSpender,
  isAllowedOrigin,
  parseConnectRequest,
  paymentMemo,
  referenceMemo,
  requestFromMessage,
  sendPathFor,
} from '../connect'

// Placeholders with the right shape. No real account belongs in a test file.
const G_ADDRESS = 'G' + 'A'.repeat(55)
const C_ADDRESS = 'C' + 'B'.repeat(55)
const ISSUER = 'G' + 'C'.repeat(55)
const ID = 'request-0001'

const pay = (over: Record<string, unknown> = {}) => ({
  type: 'pay',
  id: ID,
  to: G_ADDRESS,
  amount: '20',
  asset: 'USDC',
  reference: 'order-123',
  ...over,
})

describe('which apps may use Veil Connect', () => {
  it('knows a listed app and nothing else', () => {
    expect(getConnectApp('stakesync')?.name).toBe('Stake-Sync')
    expect(getConnectApp('nobody')).toBeNull()
    expect(getConnectApp(null)).toBeNull()
    // Object keys that are not apps.
    expect(getConnectApp('constructor')).toBeNull()
    expect(getConnectApp('__proto__')).toBeNull()
  })

  it('offers the demo app only when asked to', () => {
    expect(getConnectApp('demo')).toBeNull()
    expect(getConnectApp('demo', true)?.id).toBe('demo')
  })

  it('accepts an exact origin and refuses look-alikes', () => {
    const app = CONNECT_APPS.stakesync
    expect(isAllowedOrigin(app, 'https://usestakesync.xyz')).toBe(true)
    expect(isAllowedOrigin(app, 'http://usestakesync.xyz')).toBe(false)
    expect(isAllowedOrigin(app, 'https://usestakesync.xyz.evil.example')).toBe(false)
    expect(isAllowedOrigin(app, 'https://evil.example/https://usestakesync.xyz')).toBe(false)
    expect(isAllowedOrigin(app, 'null')).toBe(false)
  })

  it("keeps a partner's test entry apart from the real one", () => {
    const test = getConnectApp('stakesync-test')
    expect(test?.name).toBe('Stake-Sync (test)')
    expect(isAllowedOrigin(test!, 'http://localhost:3000')).toBe(true)
    expect(isAllowedOrigin(test!, 'http://localhost:3001')).toBe(false)
    expect(isAllowedOrigin(test!, 'https://usestakesync.xyz')).toBe(false)
    // The real app never answers to a developer's machine.
    expect(isAllowedOrigin(CONNECT_APPS.stakesync, 'http://localhost:3000')).toBe(false)
    for (const app of Object.values(CONNECT_TEST_APPS)) {
      expect(app.name).toMatch(/\(test\)$/)
      for (const origin of app.origins) expect(origin).toMatch(/^http:\/\/localhost:\d+$/)
    }
  })

  it('lists only https origins for real apps', () => {
    for (const app of Object.values(CONNECT_APPS)) {
      for (const origin of app.origins) expect(origin).toMatch(/^https:\/\/[a-z0-9.-]+$/)
    }
  })
})

describe('a request from another app', () => {
  it('accepts connect and fund', () => {
    expect(parseConnectRequest({ type: 'connect', id: ID })).toEqual({ ok: true, request: { type: 'connect', id: ID } })
    expect(parseConnectRequest({ type: 'fund', id: ID })).toEqual({ ok: true, request: { type: 'fund', id: ID } })
  })

  it('accepts cash out, and carries nothing the app sent with it', () => {
    // An app opens the screen. The amount and the bank are the person's to
    // choose in Veil, so anything extra on the request is dropped.
    expect(
      parseConnectRequest({ type: 'cashout', id: ID, amount: '500', bank: '058', account: 'x' }),
    ).toEqual({ ok: true, request: { type: 'cashout', id: ID } })
  })

  it('accepts a payment to an account or a contract', () => {
    expect(parseConnectRequest(pay())).toEqual({
      ok: true,
      request: { type: 'pay', id: ID, to: G_ADDRESS, amount: '20', asset: 'USDC', reference: 'order-123' },
    })
    expect(parseConnectRequest(pay({ to: C_ADDRESS, asset: 'XLM', amount: '0.5' })).ok).toBe(true)
  })

  it('accepts a payment to an address with a number in it, which goes without a memo', () => {
    const to = 'M' + 'A'.repeat(68)
    expect(parseConnectRequest(pay({ to })).ok).toBe(true)
    // Breaks: Send refuses the payment, as such an address takes no memo.
    expect(paymentMemo({ to, reference: 'order-123' })).toBeNull()
    expect(paymentMemo({ to: G_ADDRESS, reference: 'order-123' })).toBe('order-123')
  })

  it('defaults the asset to USDC', () => {
    const parsed = parseConnectRequest(pay({ asset: undefined }))
    expect(parsed.ok && parsed.request.type === 'pay' && parsed.request.asset).toBe('USDC')
  })

  it('drops fields it does not know', () => {
    const parsed = parseConnectRequest(pay({ issuer: ISSUER, memo: 'x', returnUrl: 'https://evil.example' }))
    expect(parsed.ok && Object.keys(parsed.request).sort()).toEqual(['amount', 'asset', 'id', 'reference', 'to', 'type'])
  })

  it.each([
    ['not an object', 'pay'],
    ['no id', pay({ id: undefined })],
    ['a short id', pay({ id: 'abc' })],
    ['an unknown type', pay({ type: 'sign' })],
    ['a short address', pay({ to: 'GABC' })],
    ['an address with a space', pay({ to: G_ADDRESS.slice(0, 55) + ' ' })],
    ['a piece of an address with a number in it', pay({ to: 'M' + 'A'.repeat(67) })],
    ['another asset', pay({ asset: 'USDT0' })],
    ['an amount as a number', pay({ amount: 20 })],
    ['a negative amount', pay({ amount: '-1' })],
    ['a zero amount', pay({ amount: '0' })],
    ['an amount in exponent form', pay({ amount: '1e3' })],
    ['eight decimals', pay({ amount: '1.00000001' })],
    ['an amount over the limit', pay({ amount: String(MAX_PAY_AMOUNT + 1) })],
    ['no reference', pay({ reference: '' })],
    ['a reference with a space', pay({ reference: 'order 1' })],
    ['a reference that is too long', pay({ reference: 'a'.repeat(65) })],
  ])('refuses %s', (_name, raw) => {
    expect(parseConnectRequest(raw).ok).toBe(false)
  })

  it('accepts an amount exactly at the limit', () => {
    expect(parseConnectRequest(pay({ amount: String(MAX_PAY_AMOUNT) })).ok).toBe(true)
  })
})

describe('messages', () => {
  it('reads a request only from a message on our channel', () => {
    const request = pay()
    expect(requestFromMessage({ channel: 'veil-connect', kind: 'request', request })).toBe(request)
    expect(requestFromMessage({ channel: 'other', kind: 'request', request })).toBeNull()
    expect(requestFromMessage({ channel: 'veil-connect', kind: 'result', request })).toBeNull()
    expect(requestFromMessage('veil-connect')).toBeNull()
    expect(requestFromMessage(null)).toBeNull()
  })
})

describe('what the Veil window remembers', () => {
  const stored = () => {
    const parsed = parseConnectRequest(pay())
    if (!parsed.ok) throw new Error('fixture')
    return { appId: 'stakesync', origin: 'https://usestakesync.xyz', request: parsed.request }
  }

  it('reads back what it stored', () => {
    expect(decodePending(encodePending(stored()))).toEqual(stored())
  })

  it('keeps that it was sent, and drops one whose note of that cannot be read', () => {
    const sent = { ...stored(), sent: { hash: 'ab'.repeat(32), network: 'mainnet' as const } }
    expect(decodePending(encodePending(sent))).toEqual(sent)
    for (const bad of [null, {}, { hash: 'ab', network: 'mainnet' }, { hash: 7, network: 'mainnet' }, { hash: 'ab'.repeat(32) }, { hash: 'ab'.repeat(32), network: 'other' }]) {
      expect(decodePending(JSON.stringify({ ...stored(), sent: bad }))).toBeNull()
    }
  })

  it('drops a stored value that no longer passes the rules', () => {
    expect(decodePending(null)).toBeNull()
    expect(decodePending('not json')).toBeNull()
    expect(decodePending(JSON.stringify({ ...stored(), appId: 'nobody' }))).toBeNull()
    expect(decodePending(JSON.stringify({ ...stored(), origin: 'https://evil.example' }))).toBeNull()
    expect(decodePending(JSON.stringify({ ...stored(), request: pay({ amount: '-5' }) }))).toBeNull()
  })
})

describe('the hand-off to the Send screen', () => {
  const request = (over: Record<string, unknown> = {}) => {
    const parsed = parseConnectRequest(pay(over))
    if (!parsed.ok || parsed.request.type !== 'pay') throw new Error('fixture')
    return parsed.request
  }

  it('writes the reference on the payment as a text memo, unchanged', () => {
    const q = new URLSearchParams(sendPathFor(request({ reference: 'order_AB-123' }), ISSUER).split('?')[1])
    expect(q.get('memo')).toBe('order_AB-123')
    expect(q.get('memo_type')).toBe('text')
    // 28 characters is the most a text memo holds.
    const longest = 'a'.repeat(28)
    expect(referenceMemo(longest)).toBe(longest)
  })

  it('sends no memo rather than a shortened reference', () => {
    // A UUID is 36 characters. Cutting it would match nothing on the app's side.
    const uuid = '3f2b8c1e-9d4a-4b7c-8e21-5a6f0c9d1e2b'
    expect(referenceMemo(uuid)).toBeNull()
    const q = new URLSearchParams(sendPathFor(request({ reference: uuid }), ISSUER).split('?')[1])
    expect(q.get('memo')).toBeNull()
    expect(q.get('memo_type')).toBeNull()
  })

  // Breaks: Stellar refuses the payment, because a contract transaction carries no memo.
  it('sends no memo to a contract address', () => {
    const q = new URLSearchParams(sendPathFor(request({ to: C_ADDRESS, reference: 'order-7' }), ISSUER).split('?')[1])
    expect(q.get('to')).toBe(C_ADDRESS)
    expect(q.get('memo')).toBeNull()
  })

  it('names USDC by Veil\'s own issuer and locks the asset', () => {
    const q = new URLSearchParams(sendPathFor(request(), ISSUER).split('?')[1])
    expect(q.get('to')).toBe(G_ADDRESS)
    expect(q.get('amount')).toBe('20')
    expect(q.get('asset')).toBe('USDC')
    expect(q.get('issuer')).toBe(ISSUER)
    expect(q.get('lock')).toBe('asset')
  })

  // Breaks: Send takes the first asset on its list, and pays as many USDC as XLM were asked for.
  it('names XLM too, and locks it', () => {
    const q = new URLSearchParams(sendPathFor(request({ asset: 'XLM' }), ISSUER).split('?')[1])
    expect(q.get('asset')).toBe('XLM')
    expect(q.get('lock')).toBe('asset')
    expect(q.get('issuer')).toBeNull()
  })
})

describe('contract calls (invoke)', () => {
  const invoke = (over: Record<string, unknown> = {}) => ({
    type: 'invoke',
    id: ID,
    contract: C_ADDRESS,
    method: 'join_challenge',
    args: [
      { type: 'address', value: C_ADDRESS },
      { type: 'u32', value: '7' },
      { type: 'i128', value: '50000000' },
    ],
    ...over,
  })
  const reason = (raw: unknown) => {
    const r = parseConnectRequest(raw)
    return r.ok ? null : r.reason
  }

  it('accepts a well-formed call and keeps only the fields it knows', () => {
    const r = parseConnectRequest(invoke({ extra: 'dropped', xdr: 'AAAA' }))
    expect(r).toEqual({
      ok: true,
      request: {
        type: 'invoke',
        id: ID,
        contract: C_ADDRESS,
        method: 'join_challenge',
        args: [
          { type: 'address', value: C_ADDRESS },
          { type: 'u32', value: '7' },
          { type: 'i128', value: '50000000' },
        ],
      },
    })
  })

  it('accepts a call with no arguments', () => {
    const r = parseConnectRequest(invoke({ args: undefined }))
    expect(r.ok && r.request.type === 'invoke' && r.request.args).toEqual([])
  })

  it('refuses a contract that is an account, or not an address', () => {
    expect(reason(invoke({ contract: G_ADDRESS }))).toMatch(/contract/)
    expect(reason(invoke({ contract: 'C123' }))).toMatch(/contract/)
  })

  it('refuses a function name that is not a symbol', () => {
    for (const method of ['', 'has space', 'x'.repeat(33), '9lives', 'a-b', 42]) {
      expect(reason(invoke({ method }))).toMatch(/function name/)
    }
  })

  it('refuses arguments that are not what their type says', () => {
    const bad: [string, unknown][] = [
      ['u32', '-1'],
      ['u32', '4294967296'],
      ['i32', '2147483648'],
      ['u64', '18446744073709551616'],
      ['i128', '170141183460469231731687303715884105728'],
      ['u128', '1.5'],
      ['address', 'not-an-address'],
      ['bool', 'yes'],
      ['symbol', 'has space'],
      ['bytes', 'abc'],
      ['string', 'x'.repeat(257)],
      ['u32', 7],
      ['vec', '[]'],
    ]
    for (const [type, value] of bad) {
      expect(reason(invoke({ args: [{ type, value }] }))).toMatch(/Argument 1/)
    }
  })

  it('accepts the largest and smallest values each number type holds', () => {
    const edge: [string, string][] = [
      ['u32', '4294967295'],
      ['i32', '-2147483648'],
      ['u64', '18446744073709551615'],
      ['i128', '-170141183460469231731687303715884105728'],
      ['u128', '340282366920938463463374607431768211455'],
    ]
    for (const [type, value] of edge) {
      expect(reason(invoke({ args: [{ type, value }] }))).toBeNull()
    }
  })

  it('refuses too many arguments, or arguments that are not a list', () => {
    expect(reason(invoke({ args: Array(13).fill({ type: 'u32', value: '1' }) }))).toMatch(/at most 12/)
    expect(reason(invoke({ args: 'u32:1' }))).toMatch(/not a list/)
  })

  describe('struct arguments', () => {
    const field = (name: string, type: string, value: string) => ({ name, type, value })
    const struct = (fields: unknown) => ({ type: 'struct', fields })
    const withStruct = (fields: unknown) => invoke({ args: [struct(fields)] })

    it('accepts a struct and keeps only the fields it knows', () => {
      const r = parseConnectRequest(
        withStruct([{ ...field('amount', 'i128', '100000000'), extra: 'dropped' }, field('user', 'address', C_ADDRESS)]),
      )
      expect(r).toMatchObject({
        ok: true,
        request: {
          args: [
            {
              type: 'struct',
              fields: [
                { name: 'amount', type: 'i128', value: '100000000' },
                { name: 'user', type: 'address', value: C_ADDRESS },
              ],
            },
          ],
        },
      })
      if (r.ok && r.request.type === 'invoke') {
        expect(Object.keys(r.request.args[0]).sort()).toEqual(['fields', 'type'])
        expect(Object.keys((r.request.args[0] as { fields: object[] }).fields[0]).sort()).toEqual(['name', 'type', 'value'])
      }
    })

    it('checks every field the way a single argument is checked', () => {
      expect(reason(withStruct([field('n', 'u32', '4294967296')]))).toMatch(/Argument 1 field n does not fit in u32/)
      expect(reason(withStruct([field('a', 'address', 'GABC')]))).toMatch(/Argument 1 field a is not a Stellar address/)
      expect(reason(withStruct([field('b', 'bool', 'yes')]))).toMatch(/field b is not true or false/)
      expect(reason(withStruct([{ name: 'n', type: 'u32', value: 7 }]))).toMatch(/field n must be given as text/)
    })

    it('refuses a struct with no fields, too many, a bad name, a repeated name or an odd type', () => {
      expect(reason(withStruct([]))).toMatch(/needs a list of fields/)
      expect(reason(withStruct('user'))).toMatch(/needs a list of fields/)
      expect(reason(withStruct(Array.from({ length: 17 }, (_, i) => field(`f${i}`, 'u32', '1'))))).toMatch(/more than 16 fields/)
      expect(reason(withStruct(Array.from({ length: 16 }, (_, i) => field(`f${i}`, 'u32', '1'))))).toBeNull()
      expect(reason(withStruct([field('has space', 'u32', '1')]))).toMatch(/field 1 has a name that is not a symbol/)
      expect(reason(withStruct([field('', 'u32', '1')]))).toMatch(/field 1 has a name that is not a symbol/)
      expect(reason(withStruct([field('a', 'u32', '1'), field('a', 'u32', '2')]))).toMatch(/names the field a twice/)
      expect(reason(withStruct([field('a', 'vec', '1')]))).toMatch(/field a has a type Veil does not carry/)
    })

    it('refuses a struct inside a struct, which is not carried', () => {
      expect(reason(withStruct([{ name: 'inner', type: 'struct', value: '' }]))).toMatch(/field inner has a type Veil does not carry/)
    })

    it('counts a struct as one argument', () => {
      const args = [struct([field('a', 'u32', '1')]), ...Array(11).fill({ type: 'u32', value: '1' })]
      expect(reason(invoke({ args }))).toBeNull()
      expect(reason(invoke({ args: [...args, { type: 'u32', value: '1' }] }))).toMatch(/at most 12/)
    })

    it('survives being stored and read back', () => {
      const parsed = parseConnectRequest(withStruct([field('amount', 'i128', '5'), field('user', 'address', C_ADDRESS)]))
      if (!parsed.ok) throw new Error(parsed.reason)
      const origin = CONNECT_APPS.stakesync.origins[0]
      const back = decodePending(encodePending({ appId: 'stakesync', origin, request: parsed.request }))
      expect(back?.request).toEqual(parsed.request)
    })
  })

  it('survives being stored and read back', () => {
    const parsed = parseConnectRequest(invoke())
    if (!parsed.ok) throw new Error(parsed.reason)
    const origin = CONNECT_APPS.stakesync.origins[0]
    const back = decodePending(encodePending({ appId: 'stakesync', origin, request: parsed.request }))
    expect(back?.request).toEqual(parsed.request)
  })

  describe('which contracts an app may ask for', () => {
    const app = { id: 'fit', name: 'Fit', origins: ['https://fit.example'], contracts: { testnet: [C_ADDRESS] } }

    it('allows only a listed contract, on the network it is listed for', () => {
      expect(isAllowedContract(app, 'testnet', C_ADDRESS)).toBe(true)
      expect(isAllowedContract(app, 'mainnet', C_ADDRESS)).toBe(false)
      expect(isAllowedContract(app, 'testnet', 'C' + 'D'.repeat(55))).toBe(false)
    })

    it('allows nothing for an app with no list', () => {
      expect(isAllowedContract({ id: 'x', name: 'X', origins: [] }, 'mainnet', C_ADDRESS)).toBe(false)
    })

    it('allows an allowance only to a listed spender, on the network it is listed for', () => {
      const withSpender = { ...app, spenders: { mainnet: [C_ADDRESS] } }
      expect(isAllowedSpender(withSpender, 'mainnet', C_ADDRESS)).toBe(true)
      expect(isAllowedSpender(withSpender, 'testnet', C_ADDRESS)).toBe(false)
      expect(isAllowedSpender(withSpender, 'mainnet', 'C' + 'D'.repeat(55))).toBe(false)
      expect(isAllowedSpender(app, 'testnet', C_ADDRESS)).toBe(false)
    })

    it('the local demo app has no spender either: an allowance is never open-ended', () => {
      const demo = getConnectApp('demo', true)
      expect(demo && isAllowedSpender(demo, 'mainnet', C_ADDRESS)).toBe(false)
    })

    it('no live or partner-test app may call any contract it likes', () => {
      for (const listed of [...Object.values(CONNECT_APPS), ...Object.values(CONNECT_TEST_APPS)]) {
        expect(listed.anyContract).toBeUndefined()
      }
    })

    it('the local demo app may, and only exists when demo is allowed', () => {
      expect(getConnectApp('demo')).toBeNull()
      const demo = getConnectApp('demo', true)
      expect(demo && isAllowedContract(demo, 'mainnet', C_ADDRESS)).toBe(true)
    })
  })
})

describe('StepVault registration', () => {
  it('has a test entry for the developer machine only, and no live one yet', () => {
    const test = getConnectApp('stepvault-test')!
    expect(test.name).toBe('StepVault (test)')
    expect(isAllowedOrigin(test, 'http://localhost:3000')).toBe(true)
    expect(isAllowedOrigin(test, 'https://stepvault.vercel.app')).toBe(false)
    expect(getConnectApp('stepvault')).toBeNull()
  })

  it('cannot ask for a contract call or an allowance on either network', () => {
    const usdc = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
    const app = getConnectApp('stepvault-test')!
    for (const net of ['mainnet', 'testnet'] as const) {
      expect(isAllowedContract(app, net, usdc)).toBe(false)
      expect(isAllowedSpender(app, net, usdc)).toBe(false)
    }
  })
})

describe('Santa registration', () => {
  it('answers only to its own two addresses, and its test entry only to the developer machine', () => {
    const live = getConnectApp('santa')!
    const test = getConnectApp('santa-test')!
    expect(live.name).toBe('Santa')
    expect(test.name).toBe('Santa (test)')
    expect(isAllowedOrigin(live, 'https://santadrop.xyz')).toBe(true)
    expect(isAllowedOrigin(live, 'https://www.santadrop.xyz')).toBe(true)
    expect(isAllowedOrigin(live, 'http://santadrop.xyz')).toBe(false)
    expect(isAllowedOrigin(live, 'https://santa-rouge.vercel.app')).toBe(false)
    expect(isAllowedOrigin(live, 'http://localhost:8791')).toBe(false)
    expect(isAllowedOrigin(test, 'http://localhost:8791')).toBe(true)
    expect(isAllowedOrigin(test, 'https://santadrop.xyz')).toBe(false)
  })

  it('cannot ask for a contract call or an allowance on either network', () => {
    const usdc = 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75'
    for (const id of ['santa', 'santa-test']) {
      const app = getConnectApp(id)!
      expect(app.anyContract).toBeUndefined()
      for (const net of ['mainnet', 'testnet'] as const) {
        expect(isAllowedContract(app, net, usdc)).toBe(false)
        expect(isAllowedSpender(app, net, usdc)).toBe(false)
      }
    }
  })
})

describe('Xebra registration', () => {
  it('answers only to its own site, exactly', () => {
    const app = getConnectApp('xebra')!
    expect(app.name).toBe('Xebra')
    expect(isAllowedOrigin(app, 'https://xebra.exchange')).toBe(true)
    for (const other of [
      'http://xebra.exchange',
      'https://www.xebra.exchange',
      'https://xebra.exchange.evil.example',
      'https://evil.example/https://xebra.exchange',
      'http://localhost:3000',
    ]) {
      expect(isAllowedOrigin(app, other)).toBe(false)
    }
  })

  it('may call only its own wrapper, on mainnet', () => {
    const app = getConnectApp('xebra')!
    const bridge = 'CCPVTWII2TW6VVSVA4JQ2KFHICGBG4QVAHPIGUPSIW3E4VNPUI4Y2WQR'
    expect(app.anyContract).toBeUndefined()
    expect(isAllowedContract(app, 'mainnet', bridge)).toBe(true)
    expect(isAllowedContract(app, 'testnet', bridge)).toBe(false)
    // The USDC contract and Circle's messenger are not Xebra's to call.
    expect(isAllowedContract(app, 'mainnet', 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75')).toBe(false)
    expect(isAllowedContract(app, 'mainnet', 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL')).toBe(false)
  })

  it('has a test entry for the developer’s own machine, kept apart from the real one', () => {
    const test = getConnectApp('xebra-test')!
    expect(test.name).toBe('Xebra (test)')
    expect(isAllowedOrigin(test, 'http://localhost:3000')).toBe(true)
    expect(isAllowedOrigin(test, 'https://xebra.exchange')).toBe(false)
  })
})

describe('Xebra test entry: testnet only', () => {
  const WRAPPER = 'CBFPNKGW74AVIC6JKUABIRWI2B4ZJWPSJTVGQD2VTMGCK3BSRR2AW7JC'
  const CIRCLE_TESTNET = 'CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP'
  const MAINNET_WRAPPER = 'CCPVTWII2TW6VVSVA4JQ2KFHICGBG4QVAHPIGUPSIW3E4VNPUI4Y2WQR'
  const CIRCLE_MAINNET = 'CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL'
  const test = getConnectApp('xebra-test')!
  const live = getConnectApp('xebra')!

  it('may call its wrapper and give Circle’s messenger an allowance, on testnet', () => {
    expect(isAllowedContract(test, 'testnet', WRAPPER)).toBe(true)
    expect(isAllowedSpender(test, 'testnet', CIRCLE_TESTNET)).toBe(true)
  })

  it('has nothing on mainnet', () => {
    for (const c of [WRAPPER, MAINNET_WRAPPER]) expect(isAllowedContract(test, 'mainnet', c)).toBe(false)
    for (const sp of [CIRCLE_TESTNET, CIRCLE_MAINNET]) expect(isAllowedSpender(test, 'mainnet', sp)).toBe(false)
  })

  it('lists the real Xebra entry on mainnet only: its wrapper, and Circle’s messenger as the one spender', () => {
    expect(isAllowedContract(live, 'mainnet', MAINNET_WRAPPER)).toBe(true)
    expect(isAllowedSpender(live, 'mainnet', CIRCLE_MAINNET)).toBe(true)
    for (const c of [WRAPPER, MAINNET_WRAPPER]) expect(isAllowedContract(live, 'testnet', c)).toBe(false)
    for (const sp of [CIRCLE_TESTNET, CIRCLE_MAINNET]) expect(isAllowedSpender(live, 'testnet', sp)).toBe(false)
    expect(isAllowedContract(live, 'mainnet', WRAPPER)).toBe(false)
    expect(isAllowedSpender(live, 'mainnet', CIRCLE_TESTNET)).toBe(false)
    expect(isAllowedSpender(live, 'mainnet', MAINNET_WRAPPER)).toBe(false)
  })

  it('does not let the wrapper itself, or anything else, be the spender', () => {
    expect(isAllowedSpender(test, 'testnet', WRAPPER)).toBe(false)
    expect(isAllowedSpender(test, 'testnet', CIRCLE_MAINNET)).toBe(false)
  })
})
