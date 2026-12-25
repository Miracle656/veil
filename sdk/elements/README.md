# Veil Elements — `<veil-button>`

A drop-in [custom element](https://developer.mozilla.org/en-US/docs/Web/API/Web_components)
that wraps the Invisible Wallet SDK. It works on any HTML page — including
no-build static sites — once the bundled script is loaded. No framework
required; it's a plain Web Component (vanilla, no Lit).

## Build

The element bundles the SDK into a single browser-loadable ESM file:

```bash
# from the repo root
cd sdk && npm install && npm run build   # build the SDK first
cd elements && npm install && npm run build
# → produces sdk/elements/dist/veil-button.js
```

## Usage

```html
<veil-button network="testnet" factory-address="C..." label="Create wallet"></veil-button>
<script type="module" src="./veil-button.js"></script>

<script>
  document.addEventListener('veil:success', (e) => {
    console.log('wallet address', e.detail.walletAddress)
  })
  document.addEventListener('veil:error', (e) => {
    console.error(e.detail.error)
  })
</script>
```

A complete page lives in [`examples/elements/index.html`](../../examples/elements/index.html).

## Attributes

| Attribute | Default | Description |
|---|---|---|
| `network` | `testnet` | `testnet` or `mainnet`; selects the network passphrase and the default RPC URL. Letter case and spaces around the value are ignored (`Mainnet` works). Missing or empty means `testnet`. Any other value is refused: see below. |
| `factory-address` | _(empty)_ | Veil factory contract id (`C…`). Required to compute a real wallet address; registration still runs without it. |
| `rpc-url` | network default | Soroban RPC URL. |
| `username` | _(none)_ | Optional passkey username / display name. |
| `label` | `Create wallet with passkey` | Button text. |
| `disabled` | _(absent)_ | Present to disable the button. |

### An unknown `network` value

Only `testnet` and `mainnet` are accepted. With any other value, such as
`network="public"` or a typing mistake like `network="mainet"`, a click does
not open the passkey prompt and no wallet is created. The button sends
`veil:error` with a message that names the value and the two that are allowed:

```text
Unknown network "public". Use "testnet" or "mainnet".
```

The button never falls back to testnet for a value it does not know. `public`
is not accepted as another name for mainnet.

## Events

Both events bubble and cross the shadow boundary, so you can listen on `document`.

| Event | `detail` | When |
|---|---|---|
| `veil:success` | `{ walletAddress: string, publicKeyHex: string }` | A passkey was created and the wallet address computed. |
| `veil:error` | `{ error: string }` | Registration failed or was cancelled, or the `network` attribute has an unknown value. |

## Notes

- WebAuthn requires a secure context — serve over `https://` or `http://localhost`.
- The button performs passkey **registration** (creates the credential and
  computes the address). Deploying the contract on-chain needs a funded
  fee-payer and is out of scope for a single drop-in button — see the
  framework examples (`examples/nextjs`, `examples/nuxt`, …) for the full flow.
