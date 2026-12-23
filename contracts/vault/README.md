# Time-locked vault

The vault holds one configured Soroban token and queues owner-authorized
withdrawals behind a fixed delay. Pending withdrawals can be cancelled by the
owner. Execution is permissionless after `unlock_at`, but only inside a
7-day execution window: after `expires_at` (`unlock_at` + 7 days, inclusive)
a withdrawal can no longer be executed. It can then be cancelled by the
owner or expired by anyone via `expire_withdrawal`, either of which releases
the reserved balance.

Owner, token and delay are constructor arguments, fixed atomically in the
deploy transaction — there is no separate `initialize` call to front-run.
The delay must be between 1 second and `MAX_DELAY_SECONDS` (30 days);
deploying with a delay outside that range fails.

Cancelled, already-executed and expired withdrawals fail with distinct
errors (`WithdrawalCancelled`, `WithdrawalAlreadyExecuted`,
`WithdrawalExpired`). The instance entry and every withdrawal entry have
their TTL extended to ~38 days on each read and write, so a withdrawal
queued with the maximum delay outlives its full pending + execution-window
lifecycle (30 + 7 days) even if nobody touches it in between.

## Build and deploy

From `contracts/`:

```bash
cargo build --release --target wasm32-unknown-unknown -p vault

stellar contract upload \
  --wasm target/wasm32-unknown-unknown/release/vault.wasm \
  --network testnet
```

Deploy an instance, passing the constructor arguments after `--`:

```bash
stellar contract deploy \
  --wasm-hash <64-character-wasm-hash> \
  --source <deployer> \
  --network testnet \
  -- \
  --owner <owner-address> \
  --token <token-address> \
  --delay_seconds 86400
```

Set the uploaded hash in the wallet environment:

```bash
NEXT_PUBLIC_VAULT_WASM_HASH_TESTNET=<64-character-wasm-hash>
```

The UI can then deploy vault instances from `/vault` (passing owner, token
and delay as constructor arguments). Existing vault contract addresses can
also be attached without configuring a WASM hash.
