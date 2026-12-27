# Maestro e2e flows

Device tests for the critical mobile paths, ported from the Playwright suite in
[`frontend/wallet/e2e/`](../../wallet/e2e). Same scenarios, different runner:
Maestro drives a real app on a real (or virtual) device instead of a browser.

## Layout

```
.maestro/
  config.yaml              workspace config — entry points and default tag filter
  flows/                   one file per scenario; these are what `maestro test` runs
    create-wallet.yaml     onboarding through to a created wallet
    send.yaml              send form, validation, and prefill from a link
    receive.yaml           address, QR, copy and share
    dashboard.yaml         closing the first tour and the quick actions
    deep-link.yaml         cold-start and warm-resume routing for every scheme
    passkey-smoke.yaml     real-device only; tagged `device`
  subflows/                shared fragments pulled in with `runFlow`
    launch-fresh.yaml      cold start from wiped state
    dismiss-offline.yaml   get past the offline screen if the network is not up
    pass-no-phone-lock.yaml  the one-time word about a phone without a lock
    skip-tutorial.yaml     dismiss the first-run tutorial (backlog #27)
    create-testnet-wallet.yaml  onboard a real testnet keypair wallet
    open-dashboard.yaml    reach the dashboard from a wiped install
```

## Running

```bash
# Install Maestro (once)
curl -Ls "https://get.maestro.mobile.dev" | bash

cd frontend/mobile
npm run e2e            # emulator / simulator suite
npm run e2e:device     # real-device passkey smoke test
```

The app must be installed on the target device first. Deep links do not reach
the app through Expo Go, so build a dev client or a release build:

```bash
npx expo run:android      # or: npx expo run:ios
```

Maestro picks up whichever emulator or device is already booted. With several
attached, select one with `maestro --device <id> test .maestro`.

## Conventions

**Selectors are testIDs, never visible copy.** Every element a flow touches
carries a `testID` in the source, which maps to the Android resource id and the
iOS accessibility identifier. Text assertions are reserved for copy that is
itself the thing under test (a validation message, a "Copied" confirmation),
for tab-bar labels, and for system UI that has no testID. Rewording a heading
should not break a flow.

**Every flow cold-starts from wiped state** via `subflows/launch-fresh.yaml`, so
flows cannot leak state into each other and their order never matters. A wiped
install has no wallet address and no `veil_seen_welcome`, so `app/index.tsx`
routes it to the welcome screen — that is the fixed starting point.

**Reaching the dashboard means creating a wallet.** `app/index.tsx` routes to
`/dashboard` only once an address *and* a signer exist in secure storage, and a
link makes neither. So `open-dashboard.yaml` onboards through the UI:
`create-testnet-wallet.yaml` takes the keypair path (not the passkey one — an
emulator has no enrolled biometric), persists a real testnet account, and closes
the first tour on the way in.

**The offline screen is defended against.** `ConnectivityGate` pushes `/offline`
whenever NetInfo positively reports no usable connection, and a freshly booted
CI emulator often has not finished bringing its network up. `dismiss-offline.yaml`
retries the probe and falls back to `back`, so a slow network delays a flow
instead of failing it.

## Tags

`core` covers everything that runs on an emulator. `device` marks flows needing
real hardware and is excluded by default in `config.yaml`.

```bash
maestro test .maestro                          # core suite (device flows excluded)
maestro test --include-tags device .maestro    # passkey smoke only
maestro test --include-tags deeplink .maestro  # one area
```

## The passkey smoke test

`passkey-smoke.yaml` is excluded from the default run because a stock emulator
has no enrolled credential, so the platform prompt either never appears or
cannot be answered. Run it against a device with a screen lock and Face ID /
fingerprint enrolled.

Maestro cannot press a physical fingerprint sensor: the operator authenticates
by hand while the flow waits (60s timeout). Everything either side of that
moment is asserted automatically, which covers the two failures that actually
show up in the field — the prompt never being raised, and the app failing to
recover once it is answered.

## Current coverage

The flows check that the app starts, that its pages open, and that a link lands
where it should. What a page works out and says is in the component tests
(`npm test`); that money really moves is tried on the test network
(`node scripts/live-testnet.mjs`) and by hand.

| Flow | Checks | Not checked here |
| --- | --- | --- |
| `create-wallet` | both ways in, a test wallet made without a passkey, and that the wallet is there after a relaunch | a wallet made with a passkey |
| `send` | a typed amount, a recipient that is no address, and a form filled in by a link | the fee, the signature, the payment |
| `receive` | without a wallet: the page opens from a link and hands out no address | the address, its code, "Who paid?" |
| `dashboard` | the first tour, that it comes once, and the ways to Send and Receive | the balance and the activity |
| `deep-link` | `veil://` and `web+stellar:` links, with the app open and closed, and an unknown link | `https://` links, money links |
| `passkey-smoke` | the passkey prompt comes up, and the app goes on after it | |
