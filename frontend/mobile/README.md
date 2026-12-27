# Veil Mobile

The Veil app for Android, built with Expo (expo-router and TypeScript). It opens a
wallet with a passkey, sends and receives, swaps, makes money links, holds a Veil name,
buys airtime, cashes out to a Nigerian bank, and has Pools, Yield, Perps, agent limits
and dollars from other chains on its DeFi side. People get it as one file from this
repository's releases. There is no iOS release.

## Getting started

```bash
cd frontend/mobile
npm install
npx expo run:android     # builds the app and puts it on the emulator or the phone
npx expo start           # from then on, while that build is installed
```

Passkeys and links from outside need such a build; Expo Go has neither. The build also
compiles `modules/spp-native`, for which it needs Rust: see its
[README](modules/spp-native/README.md).

An emulator has no passkey. On the test network a wallet can be made without one: "Make
a wallet", then "Try it without a passkey". `EXPO_PUBLIC_NETWORK` (`testnet` or
`mainnet`) says which network a new installation starts on.

## Checks

```bash
npm run typecheck
npm run lint
npm test
node scripts/copy-shared.mjs --check    # the code that comes from the website is the same there
```

`npm test` runs Jest through the `jest-expo` preset. Suites live in `__tests__` folders
next to the code they cover, and those of whole pages in `__tests__/`. The
[walks on an emulator](.maestro/README.md) run on GitHub.

## Structure

| Folder | What is in it |
| --- | --- |
| `app/` | The pages. `app/(tabs)/` has the four places of the bottom bar: Home (`dashboard.tsx`), Services, Activity and Agent. |
| `components/kit/` | The parts that every page is built from. |
| `components/<name>/` | What belongs to one page or one card. `components/home/tools.tsx` lists the DeFi cards on Home. |
| `services/` | What pages call to read and to pay, one file for each thing: `send.ts`, `swap.ts`, `moneyLink.ts`, `pools.ts`. |
| `lib/` | What lies under that: the network, keys and storage, links from outside, notifications, sums. |
| `shared/` | Copies of the website's code. Change the website, never these: see [DeFi](#defi-the-websites-code-and-the-services). |
| `theme/` | Colours, measures and type. |
| `modules/` | Our own native code: `spp-native`, and `veil-cover`, which covers the money in the list of recent apps. |
| `plugins/` | What is changed in the Android project when it is made. |
| `scripts/` | The copy of the shared code, the icons and fonts, a run on the test network. |
| `.maestro/` | Walks through the app on an emulator. |

Native `ios/` and `android/` folders are generated on demand (via prebuild/EAS) and
are gitignored, along with `node_modules/` and `.expo/`.

## DeFi: the website's code, and the services

- `shared/lib` and `shared/hooks` are copies of the website's `frontend/wallet/lib` and `hooks`.
  Change the website, then run `node scripts/copy-shared.mjs`. A test fails while the two differ.
  The files that the app has of its own (network, storage, passkey, key, server) are listed in
  the script as `OURS`.
- `services/` is what screens call: one file for each feature. Wrap a DeFi screen in
  `services/OnNetwork.tsx`, read with `useRead`, and act with `useDoing`.
- `node scripts/live-testnet.mjs` tries all of it on testnet with keys made for the run.
  `--record` writes the answers down for the tests.

## Look

Pages are built from the parts in `components/kit`. A part takes its colours from what
it stands on: `On` names the ground (the page, or a block of one colour), and
`useGround()` gives the colours that belong on it. `theme/` holds the grounds, the
measures and the type. Take colours from there, never as literal hex values, so that
light mode cannot be forgotten.

The app is light, dark, or as the phone is (Settings, Look). `lib/theme.ts` keeps the
choice in AsyncStorage, under the name that the web wallet uses for its own
(`veil_theme`). `useTheme()` reads it anywhere; no provider is needed.

## App lock

Veil asks for the phone's lock every time it is opened (`components/StartGate.tsx`), and
again after more than a minute in the background or an idle time without a touch
(`hooks/useInactivityLock.ts`, which leads to `app/lock.tsx`). The money is covered the
moment the app is left (`lib/cover.ts`). A phone without a lock is never asked, and
neither is somebody who has no wallet yet.

`/settings/security` sets the idle time: 5, 15 or 30 minutes, or never. `lib/appLock.ts`
holds the choice and `createIdleWatcher`, the countdown. A change applies at once:
watchers subscribe to the settings store and reschedule, including shortening a
countdown that is already past its new deadline.

Two things differ from the web wallet's `lib/idle-lock.ts`. Touches are reported through
`noteTouch()` from the root layout, since React Native has no global mouse/keyboard
stream. And backgrounding is not treated as activity: JS timers do not run reliably
while the app is away, so the watcher records when it left the foreground and locks on
return if the idle period already elapsed.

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
| A cash-out went on | Your cash-out | For example "The naira are in the account." |
| Airtime went on | Your airtime | For example "It is sent to the phone." |

`lib/notifications.ts` posts them. Earlier versions also scheduled greetings for
Christmas Day and New Year's Day; `lib/oldGreetings.ts` takes back any that are
still waiting on the phone, at the first start. The data of a transfer
notification holds a route, the event type and the activity record id.
`__tests__/notificationTexts.test.ts` goes over every text and lists the files
that may post one, so a new notification is added there too.

## Without a connection

`<ConnectivityProvider>` subscribes to `@react-native-community/netinfo` and exposes
the current network state through `useConnectivity()`. When NetInfo positively
reports no usable connection, `components/ConnectivityGate.tsx` pushes `/offline`; when
connectivity returns it pops back to the screen the user was on. "Go on anyway" leaves
the offline screen for good, because a check can be wrong. An unknown state
(`isInternetReachable: null`, common while NetInfo is still probing) is treated as
online, so the screen never flashes on a healthy connection.

`lib/outbox.ts` can keep an action and do it when the connection is back:
`registerOutboxHandler(type, handler)` says how it is done, and `enqueue(type, payload)`
from `useConnectivity()` puts one in. The queue is persisted to `AsyncStorage` and
flushed on the offline → online transition, one action at a time in the order it was
queued. An action that throws stays queued and is retried on the next flush; after
`MAX_ATTEMPTS` (5) it is dropped so one permanently broken action cannot wedge
everything behind it. Actions whose `type` has no registered handler are dropped for
the same reason. No page puts anything into it today.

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

## Multisig

`/multisig` (Settings, Passkeys, "Several people approve") connects to a deployed
M-of-N wallet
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

## The assistant

The Agent tab, `app/(tabs)/agent.tsx`, is the app's side of the Claude-powered assistant
in `packages/agent`, which runs inside the web wallet's deployment.
`EXPO_PUBLIC_AGENT_URL` points it somewhere else (the default is
`https://app.useveilapp.xyz/api/agent`).

The transport lives in `lib/agentClient.ts`, separated from the screen because a phone's
network connection drops constantly. It sends one HTTPS POST per message, carrying the
recent conversation, and waits for the reply. There is no retry and no queue: the agent
server keeps no outbox, so a request interrupted by a drop has failed, and the screen
says so, leaving the user to send it again. The external dependencies are injectable,
which is how the failure paths are tested.

The assistant can read, explain and prepare. It cannot move money. Its prose is shown as
words (`**bold**` and `` `code` `` as letters of another kind, never as markup that does
something). What it prepares either opens the page it is for, filled in, or is a
transaction to approve on the spot.

Such a transaction is decoded from its XDR here (`lib/agentMessages.ts`), so what the
screen says comes from the transaction itself, never from the assistant's words. One
that cannot be read, that holds an operation the app cannot show, that uses a coin Veil
does not know, or that is not from this wallet's own spending account cannot be approved
at all (`services/proposal.ts`).

Approving asks for the passkey over the transaction's own hash, so the approval holds
for what was on the screen and nothing else. Only then is the spending account's key
read, and the transaction signed and sent. Closing the prompt is a no, not an error.

## Deep linking

Three URL families open the app, and all three resolve to the same in-app routes:

| Incoming URL | Resolves to |
| --- | --- |
| `veil://pay?to=G…&amount=10` | `/pay` → `/send`, prefilled |
| `https://app.useveilapp.xyz/pay/M…?asset=XLM&amount=10` | `/send`, with the whole pay link of a deposit address |
| `https://app.useveilapp.xyz/m#<code>` and `/mt#<code>` | `/claim`, a [money link](../../docs/MONEY_LINKS.md) |
| `https://app.useveilapp.xyz/receive` | `/receive` |
| `web+stellar:pay?destination=G…&amount=10` | `/pay`, raw URI preserved as `uri` |
| `veil://pools`, `/yield`, `/perps`, `/agent-limits` | Home, with that card open |
| `veil://create-wallet`, `/link-discord?code=…`, `/token/XLM` | the page of that name |
| a page that only the website has, such as `/vault` | `/not-here`, which says so |
| anything else | `/` |

`app/+native-intent.ts` is called by expo-router for every inbound link, on a
cold start (`initial: true`) and on a warm resume (`initial: false`) alike, which
is what makes the two behave identically. It delegates to `resolveDeepLink()` in
`lib/deepLinks.ts`.

Inbound links are untrusted — any app, web page, or QR code can send one — so the
resolver matches a fixed allowlist of routes and copies only the query parameters
each route declares. Foreign hosts, unknown schemes, unknown paths, and
over-long URLs all fall back to `/` instead of navigating.

A SEP-7 request goes to Send as it came. `services/send.ts` reads it with `lib/sep7.ts`,
the way it reads a scanned one, and takes all of it or none.

The key in a money link is kept in memory only, never in a route and never on the disk.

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
`frontend/wallet/public/.well-known/`:

- `assetlinks.json` holds the SHA-256 fingerprint of the certificate that signs the
  published Android app. A build signed with another key, which every local build is,
  gets neither the `https://` links nor the wallet's passkeys. If the app is ever
  distributed through Google Play, the Play App Signing fingerprint goes in beside it.
- `apple-app-site-association` still has the placeholder `APPLE_TEAM_ID`. Before an iOS
  build it needs the Apple Developer Team ID that signs `xyz.veil.wallet`, or iOS will
  silently keep opening links in the browser. The file must be served over HTTPS as
  `application/json`, with no redirect and no `.json` extension.

`frontend/wallet/next.config.js` pins the `Content-Type` on both files. After
deploying, verify with Apple's CDN
(`https://app-site-association.cdn-apple.com/a/v1/app.useveilapp.xyz`) and Google's
[Digital Asset Links API](https://developers.google.com/digital-asset-links/tools/generator).

## WalletConnect

`lib/walletConnect.ts` can pair with external dApps over WalletConnect v2, keep their
sessions and answer their requests. **No page leads to pairing today:**
`components/ConnectDAppModal.tsx`, which scans or takes a `wc:` address, is opened by
nothing. People reach apps through the directory and [the browser](#the-dapp-browser-provider)
inside Veil, which ask for approval in the same way.

To work on it, set the project id from
[WalletConnect Cloud](https://cloud.walletconnect.com) before running:

```bash
# frontend/mobile/.env.local
EXPO_PUBLIC_WC_PROJECT_ID=your_project_id
EXPO_PUBLIC_NETWORK=testnet                   # or mainnet
EXPO_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
EXPO_PUBLIC_PASSKEY_RP_ID=app.useveilapp.xyz  # the default: the domain the passkey is registered against
```

The sheet scans the dApp's QR code or takes its `wc:` URI. A pasted or scanned deep
link that wraps the pairing URI in a query parameter is unwrapped automatically. Once
the dApp sends its session proposal the sheet shows who is asking and what they get,
and the session is only established after an explicit approve.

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

`app/dapps.tsx`, the directory, is the only way into the browser, and
`lib/dappAllowlist.ts` lists what it may open.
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
`expo-background-task`. Private payments are not in the app: `lib/privacy.ts`
refuses to shield, send or unshield with `ENGINE_PENDING_MESSAGE`, no page leads
to `app/privacy/`, and a link to them says that they are in the web wallet.

`/privacy/benchmark`, a page for developers, calls the real module and times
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
