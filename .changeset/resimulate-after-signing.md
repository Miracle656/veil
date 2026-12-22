---
'invisible-wallet-sdk': patch
---

Fix passkey-gated calls failing on chain with `ResourceLimitExceeded` (#1567).

`sendPayment`, `setGuardian`, `rotateSigner`, `approve`, `addSigner`, `removeSigner` and `getSep43Wallet().signTransaction` simulated the call in recording mode, signed the authorization entries with the passkey, and submitted without simulating again, so the transaction's resources did not cover the wallet's `__check_auth` (secp256r1 verification). They now share one path: simulate, sign the auth entries, rebuild the transaction with the signed entries, simulate again in enforce mode, and submit what that simulation assembled. A failing enforce simulation aborts before the fee payer signs. `rotateSigner` only stores the new key after the rotation succeeds.
