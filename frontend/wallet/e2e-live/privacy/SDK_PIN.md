# Live-proof SDK and deployment pin

A proof verifies on chain only when the SDK's proving keys and the deployed
contracts' verifying keys come from the same circuit build. These fixtures pin
both sides, and match what the wallet itself ships.

## Pin

- npm package: `stellar-private-payments@0.5.0`, published 2026-12-01.
- Tarball SHA-256: `92ff2c16a833823b15aba5f195ff227f1674f19c79501a02a274a8733e8bb563`.
  npm's own SHA-512 for it is in `package-lock.json`.
- Upstream commit: `95f1e4590b3ef0bec5d836d2f51d2b47b42e290e`
  (https://github.com/NethermindEth/stellar-private-payments).
- `sdk-files.json`: SHA-256 of all 90 files in the package, including the WASM
  and the workers. Unexpected files are rejected too.
- `deployments.json`: upstream's `deployments/testnet/deployments.json` at that
  commit, copied whole.
- `circuits.json`: upstream's `deployments/testnet/circuits.json` at that
  commit, checked against the one in the package. Its keys come from upstream's
  trusted ceremony, not a local setup.

## Moving the pin

Upstream redeploys testnet often. When the drift check reports it, change these
together: the version in `package.json`, `SPP_SDK_VERSION` in
`lib/privacy/sdkVersion.ts`, `SPP_NETWORKS` in `lib/privacy/config.ts`, and the three files here. Then run the harness: a sync
that works does not show that a proof verifies.

## History

Until 2026-12-21 this fixture pinned an unpublished build of upstream commit
`0ac6da3e171308533b1873155f167a01b69b3aaf`, because npm's 0.4.0 predated the
2026-11-20 deployment. The run recorded for 2026-11-23 in `docs/PRIVACY_E2E.md`
used that build. Upstream has replaced those contracts since.
