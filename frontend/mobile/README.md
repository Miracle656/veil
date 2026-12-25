# Veil Mobile

Expo (expo-router + TypeScript) mobile app for Veil. The screens are still
placeholders — no wallet SDK is wired up yet — but the routes exist so deep
links have somewhere to land.

## Getting started

```bash
cd frontend/mobile
npm install
npx expo start
```

Then press `i` for the iOS simulator, `a` for the Android emulator, or `w` for web.

## Checks

```bash
npm run typecheck
npm test
```

`npm test` runs Jest through the `jest-expo` preset. Suites live next to the code
they cover, in `lib/__tests__/`.

## Theming

The app ships light and dark modes. `lib/theme.ts` holds the palette — a
`ThemeColors` record per theme — plus the active selection, persisted to
AsyncStorage under the same `veil_theme` key the web wallet uses.

Screens read colours through the `useTheme` hook and build their styles from
them:

```tsx
const { colors } = useTheme();
const styles = useMemo(() => createStyles(colors), [colors]);
```

Drop `<ThemeToggle />` anywhere to let the user switch; no provider is needed,
matching the web wallet's standalone `useTheme`. New screens should style from
`ThemeColors` roles rather than literal hex values, so light mode cannot be
forgotten.

## App lock

`/settings/security` controls the lock policy: how long the app may sit idle
before it locks (5 / 15 / 30 minutes, or never) and whether unlocking must
present a biometric factor. The timeout is stored under the same
`veil_idle_lock_minutes` key the web wallet uses, so the choice carries between
clients.

`lib/appLock.ts` holds both the policy and `createIdleWatcher`, the countdown the
lock screen (backlog #28) wires to. Changing the timeout applies immediately —
watchers subscribe to the settings store and reschedule, including shortening a
countdown that is already past its new deadline.

Two things differ from the web wallet's `lib/idle-lock.ts`. Activity is reported
explicitly through `noteActivity()`, since React Native has no global
mouse/keyboard stream. And backgrounding is not treated as activity: JS timers
do not run reliably while the app is away, so the watcher records when it left
the foreground and locks on return if the idle period already elapsed.

## Notifications

A notification never shows an amount, an asset, an address, a name or a bank
detail. This holds for everybody, on a locked and on an unlocked phone. It says
what kind of event happened, for example "A payment arrived.". A tap opens the
transaction inside the app, or the list when the transaction is not among the
rows that screen loads. While the wallet is locked, that happens after the
unlock.

| Event | Title | Text |
| --- | --- | --- |
| Payment received | Payment received | A payment arrived. |
| Payment sent | Payment sent | A payment was sent. |
| Transaction confirmed | Transaction confirmed | A transaction was confirmed. |

`lib/notifications.ts` posts them. Earlier versions also scheduled greetings for
Christmas Day and New Year's Day; `lib/oldGreetings.ts` takes back any that are
still waiting on the phone, at the first start. The data of a transfer
notification holds a route, the event type and the activity record id.
`__tests__/notificationTexts.test.ts` goes over every text and lists the files
that may post one, so a new notification is added there too.

## Encrypted backups

`/settings/backup` exports the wallet's non-secret state — address, signer public
keys, settings — as an AES-256-GCM envelope sealed with a user passphrase, then
hands the file to the system share sheet.

The same screen restores from a backup file: pick it, enter the passphrase, and
the decrypted wallet state is written back to device storage.

The envelope format is byte-compatible with `sdk/src/backup.ts`, so a file
exported on mobile restores in the web wallet and vice versa. Private key
material never enters a backup: `assertNoSecretMaterial` in `lib/backup.ts`
rejects the metadata before encryption if it finds a secret-looking field.

Every field of the envelope is authenticated. A backup opened with the wrong
passphrase, or altered by so much as a bit, fails with `BackupTamperError` and
changes nothing on the device — there is no partial restore.
## Agent chat

`/agent` is the mobile client for the Claude-powered assistant in
`packages/agent`. It speaks the same protocol as the web wallet's
`/agent` page — `chat` and `clear_history` out, `thinking` / `response` /
`error` / `history_cleared` back — and shares its storage keys, so the profile
you set up in the browser carries over.

Point it at a server with `EXPO_PUBLIC_AGENT_URL` (defaults to
`https://app.useveilapp.xyz/api/agent`).

The transport lives in `lib/agentClient.ts`, separated from the screen because a
phone's network connection drops constantly — backgrounding the app is enough. It
sends one HTTPS POST per message, carrying the recent conversation, and waits for
the reply. There is no retry and no queue: the agent server keeps no outbox, so a
request interrupted by a drop has failed, and the screen says so instead of
spinning forever, leaving the user to send it again. The external dependencies
are injectable, which is how the failure paths are tested.

## Recovery (SEP-30)

`/recover` is the way back in after losing the device that held the wallet's
passkey. There is no seed phrase, so nothing on a new device can authorize a
signer change on its own — the SEP-30 recovery servers registered while the wallet
was healthy do it instead:

```bash
# frontend/mobile/.env.local
EXPO_PUBLIC_RECOVERY_SERVERS=https://recovery.example.com,https://recovery2.example.com
EXPO_PUBLIC_RECOVERY_KEY_ADDRESS=G...   # only for the multi-server case, see below
```

The screen walks four steps: confirm the wallet address (read on-chain, so a wrong
address fails immediately), contact each recovery server, create a fresh passkey on
this device, and finalize once the contract's timelock expires.

On-chain this is the wallet contract's two-step rotation. `request_recovery` is
authorized by the wallet's recovery-key address and starts a 7-day timelock;
`finalize_recovery` is permissionless afterwards and installs the new signer. Both
transactions are sourced from the recovery-key address, so the servers' envelope
signatures are what satisfy the contract's `require_auth`. With one server that
address is simply the signer it contributes, discovered from the server itself;
with several it is the multisig account they are all signers on, which
`EXPO_PUBLIC_RECOVERY_KEY_ADDRESS` names.

The wait is the safety property, not an inconvenience: it is the window in which an
owner who still holds their key can cancel a recovery they did not start. The
pending recovery — including the new credential — is persisted to `AsyncStorage`
so the user can close the app and come back, and the new passkey is only written to
the keychain as this device's wallet credential after the contract confirms the
rotation.

SEP-10 authentication is out of scope here, as it is in `sdk/src/recovery`: each
server's session token is pasted into the screen and kept in memory only.
## Agent

`/agent` is the chat surface for the Claude-powered agent in `packages/agent`. Point
it at the service before running:

```bash
# frontend/mobile/.env.local
EXPO_PUBLIC_AGENT_URL=https://app.useveilapp.xyz/api/agent
```

The agent can read, explain, and propose — it cannot move funds. Each message type
renders differently: prose from the agent (with `**bold**` and `` `code` `` shown as
styled text, never as interpreted markup), the user's own messages, service errors,
app notices, and transaction proposals.

A proposal is decoded from its XDR here, so the amounts and destinations on screen
come from the transaction itself; the agent's own summary is shown beneath them,
labelled as the agent's words. An operation the app cannot describe is called out
rather than passed over, and a proposal whose XDR will not decode cannot be
approved at all.

Approving requires the device passkey. The prompt is over the transaction's own
hash, so the biometric is bound to the transaction being approved; only after it
clears is the fee-payer key read from the keychain and the transaction signed and
submitted. Dismissing the prompt is a decline, not an error. A transaction sourced
from any account other than this wallet's fee payer is refused before the prompt
is ever raised.

## SPP native module

`modules/spp-native/` is the native boundary to Nethermind/SDF's
`stellar-private-payments` SDK: SPP's note model, transaction graph and sync
state, exposed to JS through uniffi and an Expo Android module. **Proving is
not wired through it yet** — `prove`/`verify` fail closed until callers send
the SDK's own `TransactParams` witness and the pool's published circuit
artifacts reach its `CircuitStore` on the device. Veil owns no SPP circuit,
setup or verifier, so that is a prerequisite, not a TODO. The module's own
[README](modules/spp-native/README.md) has the build wiring and the full
blocker list.

The app treats the module as optional everywhere. `lib/sppProver.ts` loads
it with `requireOptionalNativeModule` and returns typed `E_UNAVAILABLE`
errors when the binary does not carry it, so a build without the module
still launches — the same contract the background task follows with
`expo-background-task`. Screens that need a proof still use the WASM path,
and `lib/privacy.ts` keeps refusing to shield, send or unshield with
`ENGINE_PENDING_MESSAGE`.

`/privacy/benchmark` (from Settings → Privacy) calls the real module and times
whatever it returns, which today is the `prover` refusal. That is the input
the native-vs-WASM decision record still needs; the fixture lives in
`lib/sppBenchmark.ts` alone, since the Rust-side twin left with the deleted
local circuit.

## Size of the Android download

People get Veil as one APK from GitHub, many of them on paid mobile data, so the
file carries only what a phone needs. `node scripts/apk-size.mjs app.apk` (from
the root of the repository) lists what is inside; the community build runs it and
stops above 40 MB.

- `plugins/withAndroidSmallApk.js`: R8, packed libraries, and in builds for people
  (`APP_ENV` is `production` or `preview`) only the processors of phones and no
  development launcher.
- `plugins/veil-proguard-rules.pro`: what R8 must not remove. **A new native
  package that is called by name needs a line here.** R8 gives no error; the
  feature fails on the phone. Try it in a release build.
- `metro.slim.js`: packages of which the app uses one function, or none, and
  packages npm installed several times in the same version.
- `assets/fonts/`: Latin letters only, made by `scripts/subset-fonts.sh`. Import a
  font from its own folder, never from the index of the package: that one brings
  every cut.

To see on a computer what people will get:

```bash
APP_ENV=production npx expo prebuild --platform android   # also edits package.json: do not commit that
cd android && ./gradlew assembleRelease
```

That file carries a public key and is for emulators. Passkeys work only in a build
with Veil's own key, which the workflow `Mobile APK (community)` makes:

```bash
gh workflow run mobile-apk.yml --ref <branch> -f audience=test      # a draft release, only for people who can write here
gh workflow run mobile-apk.yml --ref main -f audience=everyone      # public: the app and the website offer it at once
```

A test build installs over the published app. The way back is to remove it, and
with it goes every key that lives only on that phone.

### Reading a crash report

A report names our classes, but its line numbers belong to the finished file. The
community build keeps the two maps of that build for 90 days, under **Artifacts**
of the run, as `veil-crash-maps-<run>`. They fit only the build they came with.

```bash
# Java and Kotlin; the command is in the Android SDK (cmdline-tools)
retrace mapping.txt report.txt
# JavaScript; `node_modules/.bin/metro-symbolicate` came with React Native
metro-symbolicate index.android.bundle.map < report.txt
```

## Branded assets

`assets/images/` holds the app icon, the Android adaptive icon layers
(foreground, background, monochrome), the splash picture, the notification icon
and the web favicon: the gold (`#FDDA24`) mark of three bars on near-black
(`#0F0F0F`). `scripts/generate-icons.mjs` draws them, and `app.config.ts` wires
them in. The splash takes its width and its colour from `lib/splash.json`, for
the native splash and for `components/BrandSplash.tsx` alike.

## Structure

- `app/_layout.tsx` — root Stack navigator (expo-router) wrapped in the connectivity provider.
- `app/index.tsx` — placeholder home route.
- `app/offline.tsx` — offline screen, shown automatically when connectivity drops.
- `lib/connectivity.tsx` — NetInfo-backed provider, `useConnectivity()` hook.
- `lib/outbox.ts` — durable queue of actions taken while offline.
- `hooks/useTheme.ts`, `components/ThemeToggle.tsx`, `lib/theme.ts` — theming.
- `app/_layout.tsx` — root Stack navigator (expo-router).
- `app/index.tsx` — placeholder home route, with the Connect dApp entry point.
- `components/ConnectDAppModal.tsx` — scan or paste a WalletConnect URI.
- `hooks/useWalletConnect.ts` — React binding over the WalletConnect store.
- `lib/walletConnect.ts` — WalletConnect client, pairing, sessions and signing.
- `lib/walletConnectHelpers.ts` — pure parsing/validation helpers (unit-tested).
- `app/_layout.tsx` — root Stack navigator (expo-router), with the approval modal.
- `app/index.tsx` — placeholder home route, with the Connect dApp entry point.
- `components/ConnectDAppModal.tsx` — scan or paste a WalletConnect URI.
- `components/WalletConnectApprovalModal.tsx` — approve or reject dApp requests.
- `hooks/useWalletConnect.ts` — React binding over the WalletConnect store.
- `lib/walletConnect.ts` — WalletConnect client, pairing, sessions and signing.
- `lib/walletConnectHelpers.ts` — pure parsing/validation helpers (unit-tested).
- `app/recover.tsx` — SEP-30 recovery screen.
- `lib/recovery.ts` — SEP-30 client, recovery transactions, pending-recovery state (unit-tested).
- `app/agent.tsx` — agent chat, with passkey-gated transaction proposals.
- `lib/agentMessages.ts` — agent frame parsing and transaction review (unit-tested).
- `lib/passkey.ts` — device passkey signer for dApp requests.
- `lib/webauthn.ts` — WebAuthn encoding and DER signature conversion (unit-tested).
- `lib/polyfills.ts` — React Native shims WalletConnect and the Stellar SDK need.
- `app/dapps.tsx` — the dApp directory; the only way into the in-app browser.
- `app/dapp.tsx` — the browser shell: allow-list gate, origin chrome, injected provider, approval queue.
- `lib/dappAllowlist.ts` — the origins Veil will load, with their display names.
- `lib/dappNavigation.ts` — pure navigation/popup decisions for that shell (unit-tested).
- `lib/dappProvider.ts` — the SEP-43 script injected into the page, plus the request envelope it speaks (unit-tested).
- `lib/dappProviderBridge.ts` — the app side of that envelope: origin checks, approval, signing, replies (unit-tested).
- `lib/transactionRequestDetails.ts` — decodes a transaction or auth entry far enough to show it honestly (unit-tested).
- `components/DappApprovalModal.tsx` — the sheet that answers a provider request.

Native `ios/` and `android/` folders are generated on demand (via prebuild/EAS) and
are gitignored, along with `node_modules/` and `.expo/`.

## Tests

```bash
npm test        # jest-expo
npm run typecheck
```

## Connectivity and the offline outbox

`<ConnectivityProvider>` subscribes to `@react-native-community/netinfo` and exposes
the current network state through `useConnectivity()`. When NetInfo positively
reports no usable connection, the root layout pushes `/offline`; when connectivity
returns it pops back to the screen the user was on, so navigation state survives
the interruption. An unknown state (`isInternetReachable: null`, common while
NetInfo is still probing) is treated as online, so the offline screen never
flashes on a healthy connection.

Rather than letting a network call fail while offline, a screen queues the action:

```ts
import { useConnectivity } from '../lib/connectivity';

const { isOnline, enqueue } = useConnectivity();

if (!isOnline) {
  await enqueue('payment.send', { destination, amount });
  return;
}
```

Feature code registers the handler that actually performs the action. Registering
at module scope (or in a provider effect) means the handler is present whenever a
flush runs:

```ts
import { registerOutboxHandler } from '../lib/outbox';

registerOutboxHandler('payment.send', async (payload) => {
  await sendPayment(payload as SendPaymentInput);
});
```

The queue is persisted to `AsyncStorage`, so it survives an app restart. It is
flushed automatically on the offline → online transition, one action at a time in
the order it was queued. An action that throws stays queued with its attempt count
bumped and is retried on the next flush; after `MAX_ATTEMPTS` (5) it is dropped so
one permanently broken action cannot wedge everything behind it. Actions whose
`type` has no registered handler are dropped for the same reason.
## WalletConnect

The app pairs with external dApps over WalletConnect v2 so a user can approve web
app transactions from their phone. Set the project id from
[WalletConnect Cloud](https://cloud.walletconnect.com) before running:

```bash
# frontend/mobile/.env.local
EXPO_PUBLIC_WC_PROJECT_ID=your_project_id
EXPO_PUBLIC_NETWORK=testnet                   # or mainnet
EXPO_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
EXPO_PUBLIC_PASSKEY_RP_ID=veil.app            # domain the passkey is registered against
```

Tap **Connect dApp** on the home screen, then either scan the dApp's QR code or
paste its `wc:` URI. A pasted or scanned deep link that wraps the pairing URI in a
query parameter is unwrapped automatically. Once the dApp sends its session
proposal the sheet shows who is asking and what they get, and the session is only
established after an explicit approve.

Sessions are namespaced to `stellar:testnet` or `stellar:pubnet` depending on
`EXPO_PUBLIC_NETWORK`, and advertise `stellar_signXDR` and
`stellar_signAndSubmitXDR`.

### React Native specifics

WalletConnect and the Stellar SDK both assume browser or Node globals that Hermes
does not provide, so `lib/polyfills.ts` is imported first by `lib/walletConnect.ts`:

- `@walletconnect/react-native-compat` — must be evaluated before the
  WalletConnect core, which reads `TextEncoder`, `URL` and async storage at import
  time.
- `react-native-get-random-values` — `crypto.getRandomValues` for key material.
- `react-native-url-polyfill/auto` and `buffer` — URL parsing and XDR encoding.

Hashing uses `expo-crypto` rather than `crypto.subtle`, which Hermes lacks. The
fee-payer secret and wallet address live in the OS keychain via
`expo-secure-store` (`lib/walletStore.ts`) instead of web storage.

### Signing

`lib/walletConnect.ts` does not implement passkey signing itself. Feature code
registers a signer, which is called once per Soroban authorization entry and
returns null when the user declines:

```ts
import { registerAuthEntrySigner } from '../lib/walletConnect';

registerAuthEntrySigner(async (payloadHash) => signWithPasskey(payloadHash));
```

Incoming `session_request` events are held in a subscribable queue
(`subscribeWalletConnectRequests`) rather than fired as one-shot events, so an
approval UI that mounts after the request still sees it. Every request is answered
exactly once — with a result, a `USER_REJECTED` error when the user declines, or a
generic error otherwise — so a dApp never hangs waiting on a reply.

## dApp approval

`<WalletConnectApprovalModal />` is mounted once in `app/_layout.tsx`, so a
request from a connected dApp is presented wherever the user happens to be. It
reads the pending-request queue from `lib/walletConnect` and shows requests one
at a time, oldest first.

Each request is decoded far enough to judge it — payments show the amount and
destination, contract calls show the contract address and function name — and
anything that cannot be decoded is labelled an unknown contract interaction to
review carefully, never presented as safe. Nothing is signed until the user taps
**Approve**; **Reject** answers the dApp with a `USER_REJECTED` error so it fails
cleanly rather than hanging.

Approving runs the signing pipeline in `lib/walletConnect.ts`, which asks
`lib/passkey.ts` to sign each Soroban authorization entry. The
authorization-entry hash is passed as the WebAuthn challenge, so the assertion
the authenticator produces covers exactly the payload the wallet contract will
verify — there is no separate, decorative biometric prompt. Dismissing the
passkey sheet is treated as a rejection, not an error.

`lib/webauthn.ts` converts the assertion into what the contract expects: the DER
ECDSA signature becomes a raw 64-byte `r ‖ s` pair, with `s` normalised to low
form because Soroban's `secp256r1_verify` rejects the malleable high-S variant
that authenticators sometimes return.

Passkeys need platform association before they resolve on a device: an
`associatedDomains` entry (`webcredentials:<rp-id>`) for iOS and a matching
`assetlinks.json` on the domain for Android. `EXPO_PUBLIC_PASSKEY_RP_ID` must be
the same relying-party id the wallet's passkey was registered against.

## The dApp browser provider

`app/dapp.tsx` loads one allow-listed origin at a time, and a dApp in that page
finds a wallet the way it does anywhere else: `window.freighterApi`, plus
`window.veil` as the same object. The script in `lib/dappProvider.ts` is injected
before the page's own scripts run, and it installs itself only when the document's
origin is exactly the origin the user granted — a page the WebView lands on that
is not the approved one gets no provider at all, and an iframe never gets one.

The surface follows SEP-0043 rather than a private shape, because that is the
standard the wallet contract already speaks through WalletConnect: `getAddress`,
`getNetwork`, `signTransaction(xdr, opts)` and `signAuthEntry(authEntry, opts)`
map onto the same signing code paths `lib/walletConnect.ts` uses today.
`isApproved`, `connect()` and `request({ method: … })` answer the Freighter-style
discovery every dApp tries first, and `getAddresses` is the plural form of the
same disclosure. A call that fails rejects its promise with the SEP-43 error
object rather than resolving it, because every dApp around it reads a resolved
value as a signature it got.
`signMessage` deliberately returns the SEP-43 "invalid request" error: Veil's
signed-message format embeds the passkey credential id, and nothing about the
credential may be reachable from the page.

Every call becomes one `postMessage` envelope, answered by
`lib/dappProviderBridge.ts`, and the bridge checks the origin again per message
using the frame URL the WebView reports — the page's own claim about who it is
counts for nothing. Address disclosure needs the `address_disclosure` grant and
asks for it once per site. Signing needs `transaction_signing` and asks **every
single time**, even for a site that already holds the grant: a remembered grant
means the site may ask, never that it may sign. What the sheet shows is the dApp's
directory name and its real origin, and the request decoded by
`lib/transactionRequestDetails.ts` — contract address in full, function name,
amount and destination for a payment. A request that cannot be decoded is labelled
as such and never presented as safe. Closing the browser, navigating away, or
having a navigation blocked all decline whatever is still queued, so no page keeps
a promise hanging.

Two things the provider will not do, on purpose:

- It signs a transaction but never submits one. `opts.submit` is refused, as are a
  `networkPassphrase` that is not the network this wallet is on, an `opts.address`
  naming a wallet other than the one on this device, a fee-bump envelope, a
  multi-operation envelope, and any operation that is not a single
  `invokeHostFunction` call. A transaction whose source is a contract wallet other
  than this device's is refused outright rather than merely labelled. A dApp that
  needs any of that can still have the wallet sign the authorization entry and
  assemble the result itself.
- Nothing secret ever enters the message. The page sees an address, a network
  name, and signed XDR. The fee-payer seed, the passkey credential id, and the
  DER-to-raw signature work all stay on the app side of the bridge, and the reply
  is injected as one escaped JSON string.

`signAuthEntry` accepts both shapes in the wild: SEP-43's single base64 entry and
Freighter's array. Each entry is validated on its own (it must carry a
`sorobanCredentialsAddress` credential for this device's wallet address), one
sheet is shown per call, and every entry in an accepted batch is signed with the
same ceremony `signXdrPayload` uses, because the contract's `__check_auth` cannot
tell the two doors apart.

## Deep linking

Three URL families open the app, and all three resolve to the same in-app routes:

| Incoming URL | Resolves to |
| --- | --- |
| `veil://pay?to=G…&amount=10` | `/pay` → `/send`, prefilled |
| `https://app.useveilapp.xyz/receive` | `/receive` |
| `web+stellar:pay?destination=G…&amount=10` | `/pay`, raw URI preserved as `uri` |
| anything else | `/` |

`app/+native-intent.ts` is called by expo-router for every inbound link, on a
cold start (`initial: true`) and on a warm resume (`initial: false`) alike, which
is what makes the two behave identically. It delegates to `resolveDeepLink()` in
`lib/deepLinks.ts`.

Inbound links are untrusted — any app, web page, or QR code can send one — so the
resolver matches a fixed allowlist of routes and copies only the query parameters
each route declares. Foreign hosts, unknown schemes, unknown paths, and
over-long URLs all fall back to `/` instead of navigating.

Full SEP-7 validation (address checksums, amount ranges, hostile callbacks) is
the job of the handler in backlog #38. `sdk/src/sep7.ts` already implements it
for the web wallet; the raw URI is forwarded to `/pay` as `uri` so that handler
can parse the original request unmodified.

### Testing links locally

The schemes are only registered in a dev-client or standalone build — deep links
do not reach the app through Expo Go.

```bash
# Android (emulator or device)
adb shell am start -W -a android.intent.action.VIEW \
  -d "veil://pay?to=GABC&amount=10" xyz.veil.wallet
adb shell am start -W -a android.intent.action.VIEW \
  -d "https://app.useveilapp.xyz/receive" xyz.veil.wallet

# iOS simulator
xcrun simctl openurl booted "veil://pay?to=GABC&amount=10"
xcrun simctl openurl booted "https://app.useveilapp.xyz/receive"
```

Run each command twice: once with the app force-quit (cold start) and once with
it backgrounded (warm resume). Both must land on the same screen.

### Universal / app link setup

Two verification files are served by the wallet web app from
`frontend/wallet/public/.well-known/`. Both currently carry placeholders that
must be replaced before a store build, or the platforms will silently keep
opening links in the browser:

- `apple-app-site-association` — replace `APPLE_TEAM_ID` with the Apple Developer
  Team ID that signs `xyz.veil.wallet`. The file must be served over HTTPS as
  `application/json`, with no redirect and no `.json` extension.
- `assetlinks.json` — replace `ANDROID_RELEASE_CERT_SHA256_FINGERPRINT` with the
  SHA-256 fingerprint of the release signing certificate
  (`keytool -list -v -keystore <keystore> -alias <alias>`). Add the Play App
  Signing fingerprint too if the app is distributed through Google Play.

`frontend/wallet/next.config.js` pins the `Content-Type` on both files. After
deploying, verify with Apple's CDN
(`https://app-site-association.cdn-apple.com/a/v1/app.useveilapp.xyz`) and Google's
[Digital Asset Links API](https://developers.google.com/digital-asset-links/tools/generator).
## Multisig

`/multisig` connects to a deployed M-of-N wallet
(`contracts/multisig-wallet`) and runs the full lifecycle: an owner raises a
transfer, owners approve it, and the approval that reaches the threshold
executes it.

There is no Execute button, because the contract has no `execute` entry point —
`sign_transaction` performs the transfer in the same invocation that reaches the
threshold. The screen names that approval for what it is ("Approve and execute")
rather than implying a separate step that does not exist.

Deployment stays on the desktop wizard; the contract address is stored under the
same `veil_multisig_contract` key the web wallet uses. Point the screen at a
network with `EXPO_PUBLIC_SOROBAN_RPC_URL` and `EXPO_PUBLIC_NETWORK_PASSPHRASE`
(defaults to Soroban testnet).

`lib/multisig.ts` holds the rules the screen applies before touching the chain —
amount conversion, owner and duplicate-approval checks, and whether the next
approval is the deciding one — so a rejection arrives immediately instead of as
a contract panic after a fee.

## DeFi: the website's code, and the services

- `shared/lib` and `shared/hooks` are copies of the website's `frontend/wallet/lib` and `hooks`.
  Change the website, then run `node scripts/copy-shared.mjs`. A test fails while the two differ.
  The files that the app has of its own (network, storage, passkey, key, server) are listed in
  the script as `OURS`.
- `services/` is what screens call: one file for each feature. Wrap a DeFi screen in
  `services/OnNetwork.tsx`, read with `useRead`, and act with `useDoing`.
- `node scripts/live-testnet.mjs` tries all of it on testnet with keys made for the run.
  `--record` writes the answers down for the tests.
