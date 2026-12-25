const mockRegister = jest.fn()
const mockCreateInvisibleWallet = jest.fn((_config: unknown) => ({ register: mockRegister }))

jest.mock(
  'invisible-wallet-sdk/vanilla',
  () => ({ createInvisibleWallet: (config: unknown) => mockCreateInvisibleWallet(config) }),
  { virtual: true },
)

import '../veil-button'

const TESTNET = {
  networkPassphrase: 'Test SDF Network ; September 2015',
  rpcUrl: 'https://soroban-testnet.stellar.org',
}
const MAINNET = {
  networkPassphrase: 'Public Global Stellar Network ; September 2015',
  rpcUrl: 'https://mainnet.sorobanrpc.com',
}

type Detail = Record<string, unknown>

function mount(attributes: Record<string, string> = {}) {
  const el = document.createElement('veil-button')
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value)
  const success: Detail[] = []
  const errors: Detail[] = []
  // Listen on document: the events have to bubble out of the shadow root.
  const onSuccess = (e: Event) => success.push((e as CustomEvent).detail)
  const onError = (e: Event) => errors.push((e as CustomEvent).detail)
  document.addEventListener('veil:success', onSuccess)
  document.addEventListener('veil:error', onError)
  cleanups.push(() => {
    document.removeEventListener('veil:success', onSuccess)
    document.removeEventListener('veil:error', onError)
    el.remove()
  })
  document.body.append(el)
  const button = el.shadowRoot!.querySelector('button')!
  return { el, button, success, errors }
}

const cleanups: Array<() => void> = []

/** Let the click handler's promise chain finish. */
async function settle() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

async function click(button: HTMLButtonElement) {
  button.click()
  await settle()
}

beforeEach(() => {
  mockRegister.mockReset()
  mockCreateInvisibleWallet.mockClear()
  mockRegister.mockResolvedValue({
    walletAddress: 'CWALLET',
    publicKeyBytes: new Uint8Array([0x04, 0x0a, 0xff]),
  })
})

afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
})

describe('<veil-button> network attribute', () => {
  it('uses testnet when the attribute is missing', async () => {
    const { button, success, errors } = mount({ 'factory-address': 'CFACTORY' })
    await click(button)

    expect(mockCreateInvisibleWallet).toHaveBeenCalledTimes(1)
    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({
      factoryAddress: 'CFACTORY',
      ...TESTNET,
    })
    expect(success).toHaveLength(1)
    expect(errors).toHaveLength(0)
  })

  it.each(['', '   '])('uses testnet when the attribute is empty (%j)', async (value) => {
    const { button, errors } = mount({ network: value })
    await click(button)

    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({ factoryAddress: '', ...TESTNET })
    expect(mockRegister).toHaveBeenCalledTimes(1)
    expect(errors).toHaveLength(0)
  })

  it.each(['testnet', 'TESTNET', 'Testnet', '  testnet  '])('accepts %j as testnet', async (value) => {
    const { button, errors } = mount({ network: value })
    await click(button)

    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({ factoryAddress: '', ...TESTNET })
    expect(errors).toHaveLength(0)
  })

  it.each(['mainnet', 'Mainnet', 'MAINNET', ' mainnet\n'])('accepts %j as mainnet', async (value) => {
    const { button, success, errors } = mount({ network: value, 'factory-address': 'CFACTORY' })
    await click(button)

    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({
      factoryAddress: 'CFACTORY',
      ...MAINNET,
    })
    expect(success).toHaveLength(1)
    expect(errors).toHaveLength(0)
  })

  it('keeps a given rpc-url on either network', async () => {
    const { button } = mount({ network: 'mainnet', 'rpc-url': 'https://rpc.example' })
    await click(button)

    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({
      factoryAddress: '',
      networkPassphrase: MAINNET.networkPassphrase,
      rpcUrl: 'https://rpc.example',
    })
  })

  it('sends veil:error for network="public" and does not start registration', async () => {
    const { button, success, errors } = mount({ network: 'public' })
    await click(button)

    expect(mockCreateInvisibleWallet).not.toHaveBeenCalled()
    expect(mockRegister).not.toHaveBeenCalled()
    expect(success).toHaveLength(0)
    expect(errors).toEqual([{ error: 'Unknown network "public". Use "testnet" or "mainnet".' }])
  })

  it.each(['mainet', 'main net', 'test', 'futurenet', 'pubnet', 'mainnet2'])(
    'refuses the unknown value %j and names it with the two allowed values',
    async (value) => {
      const { button, success, errors } = mount({ network: value })
      await click(button)

      expect(mockRegister).not.toHaveBeenCalled()
      expect(success).toHaveLength(0)
      expect(errors).toHaveLength(1)
      const message = String(errors[0].error)
      expect(message).toContain(`"${value}"`)
      expect(message).toContain('"testnet"')
      expect(message).toContain('"mainnet"')
    },
  )

  it('does not fall back to testnet even when an rpc-url is given', async () => {
    const { button, errors } = mount({ network: 'public', 'rpc-url': 'https://rpc.example' })
    await click(button)

    expect(mockCreateInvisibleWallet).not.toHaveBeenCalled()
    expect(errors).toHaveLength(1)
  })

  it('leaves the button usable after an unknown value, and works once it is corrected', async () => {
    const { el, button, success, errors } = mount({ network: 'public' })
    await click(button)

    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('Create wallet with passkey')

    el.setAttribute('network', 'mainnet')
    await click(button)

    expect(errors).toHaveLength(1)
    expect(success).toHaveLength(1)
    expect(mockCreateInvisibleWallet).toHaveBeenCalledWith({ factoryAddress: '', ...MAINNET })
  })
})

describe('<veil-button> events and state', () => {
  it('sends veil:success with the wallet address and the public key in hex', async () => {
    const { button, success } = mount({ username: 'ada' })
    await click(button)

    expect(mockRegister).toHaveBeenCalledWith('ada')
    expect(success).toEqual([{ walletAddress: 'CWALLET', publicKeyHex: '040aff' }])
  })

  it('passes no username when the attribute is missing', async () => {
    const { button } = mount()
    await click(button)

    expect(mockRegister).toHaveBeenCalledWith(undefined)
  })

  it('sends veil:error with the message when registration fails', async () => {
    mockRegister.mockRejectedValue(new Error('The operation was cancelled'))
    const { button, success, errors } = mount()
    await click(button)

    expect(success).toHaveLength(0)
    expect(errors).toEqual([{ error: 'The operation was cancelled' }])
    expect(button.disabled).toBe(false)
  })

  it('shows a busy label and ignores a second click while registration runs', async () => {
    let finish: (value: unknown) => void = () => {}
    mockRegister.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { button, success } = mount({ label: 'Create wallet' })

    expect(button.textContent).toBe('Create wallet')
    button.click()
    await settle()
    expect(button.disabled).toBe(true)
    expect(button.textContent).toBe('Creating…')

    // A disabled button does not click; call the handler's guard through a real event too.
    button.dispatchEvent(new MouseEvent('click'))
    await settle()
    expect(mockRegister).toHaveBeenCalledTimes(1)

    finish({ walletAddress: 'CWALLET', publicKeyBytes: new Uint8Array([1]) })
    await settle()
    expect(success).toHaveLength(1)
    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('Create wallet')
  })

  it('does nothing when the button is disabled', async () => {
    const { el, button, success, errors } = mount({ disabled: '' })

    expect(button.disabled).toBe(true)
    await click(button)

    expect(mockCreateInvisibleWallet).not.toHaveBeenCalled()
    expect(mockRegister).not.toHaveBeenCalled()
    expect(success).toHaveLength(0)
    expect(errors).toHaveLength(0)

    el.removeAttribute('disabled')
    expect(button.disabled).toBe(false)
    await click(button)
    expect(success).toHaveLength(1)
  })

  it('follows the label attribute', () => {
    const { el, button } = mount()
    expect(button.textContent).toBe('Create wallet with passkey')
    el.setAttribute('label', 'Sign up')
    expect(button.textContent).toBe('Sign up')
  })
})
