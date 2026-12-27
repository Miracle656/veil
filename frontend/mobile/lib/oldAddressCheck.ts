/**
 * "Is an old spending address still mine, and can I bring it across?"
 *
 * A wallet's spending address has changed over time and across installs. It
 * has been built from the passkey's id, built from the passkey's own secret
 * output, and, when neither was possible, made at random and kept on one phone
 * only. Someone who reinstalls signs back in to the same wallet but may be
 * handed a different spending address, and anything sent to the previous one
 * stays there.
 *
 * Sign-in already looks for one of these on its own (`feePayerRecovery.ts`),
 * but only the address built from the passkey id, only when it decides to, and
 * it says nothing either way. A person who knows the address their money went
 * to had no way to ask the direct question. This is that question.
 *
 * It tries every key this phone can still produce and reports whether one of
 * them opens the address given. It finds a key or it does not; it never makes
 * one up, and a "no" here means the key is not on this phone and cannot be
 * rebuilt from this passkey.
 */
import { Keypair, StrKey } from '@stellar/stellar-sdk';

import { deriveFeePayerKeypair } from './deriveFeePayer';
import { getFeePayerInfo } from './feePayerSource';
import { defaultSweepDeps, migrateFeePayerToPasskey, type SweepOutcome } from './feePayerSweep';
import { inclusionFee } from './fees';
import { getNetwork } from './network';
import { evaluatePrf } from './passkey';
import { SDK_KEY_ID, getCredentialId, getSdkItem } from './sdkStorage';
import { getPasskeyId, getRetiredFeePayerSecrets, getSignerSecret } from './walletStore';

/** The salt the passkey-built spending key is derived with everywhere else. */
const FEE_PAYER_PRF_SALT = new Uint8Array(new TextEncoder().encode('invisible-wallet/prf/feepayer/v1'));

/** Where a matching key came from. Shown to nobody; useful in a bug report. */
export type OldAddressKeySource = 'passkey-id' | 'kept-on-phone' | 'passkey-secret';

export type OldAddressCheck =
  /** Not a classic `G…` address. */
  | { result: 'invalid' }
  /** It is the address already in use; there is nothing to bring across. */
  | { result: 'current' }
  /** No wallet on this phone to check against. */
  | { result: 'no-wallet' }
  /** This phone can sign for it. `secret` stays in memory and goes nowhere. */
  | { result: 'found'; address: string; secret: string; source: OldAddressKeySource }
  /** Nothing this phone holds or can rebuild opens it. */
  | { result: 'not-found' };

export type OldAddressDeps = {
  currentSecret: () => Promise<string | null>;
  /** Every passkey id this phone has on record. They can differ between stores. */
  passkeyIds: () => Promise<(string | null)[]>;
  retiredSecrets: () => Promise<string[]>;
  /** Whether the address in use was itself built from the passkey's secret output. */
  currentIsPasskeyBuilt: () => Promise<boolean>;
  /** One passkey prompt. Null when unsupported or failed, an error when it was closed or lost. */
  passkeySecretSeed: (passkeyId: string) => Promise<Uint8Array | null>;
};

const defaultDeps: OldAddressDeps = {
  currentSecret: () => getSignerSecret().catch(() => null),
  passkeyIds: () =>
    Promise.all([
      getPasskeyId().catch(() => null),
      getCredentialId().catch(() => null),
      getSdkItem(SDK_KEY_ID).catch(() => null),
    ]),
  // Not read is not "not there": the check then says that it could not finish.
  retiredSecrets: getRetiredFeePayerSecrets,
  currentIsPasskeyBuilt: async () => (await getFeePayerInfo().catch(() => null))?.source === 'prf',
  passkeySecretSeed: async (passkeyId) => {
    const evaluated = await evaluatePrf(passkeyId, FEE_PAYER_PRF_SALT);
    if (evaluated.outcome === 'cancelled') throw new Error('The question about the passkey got no answer.');
    return evaluated.outcome === 'ok' && evaluated.output && evaluated.output.length >= 32
      ? evaluated.output.subarray(0, 32)
      : null;
  },
};

function publicKeyOf(secret: string): string | null {
  try {
    return Keypair.fromSecret(secret).publicKey();
  } catch {
    return null;
  }
}

export async function checkOldAddress(input: string, deps: OldAddressDeps = defaultDeps): Promise<OldAddressCheck> {
  const address = input.trim().toUpperCase();
  if (!StrKey.isValidEd25519PublicKey(address)) return { result: 'invalid' };

  const current = await deps.currentSecret();
  if (!current) return { result: 'no-wallet' };
  if (publicKeyOf(current) === address) return { result: 'current' };

  // Keys this phone kept when it switched spending address.
  for (const secret of await deps.retiredSecrets()) {
    if (publicKeyOf(secret) === address) return { result: 'found', address, secret, source: 'kept-on-phone' };
  }

  // The address built from the passkey's id: the same on every install.
  const ids = [...new Set((await deps.passkeyIds()).filter((id): id is string => !!id))];
  for (const id of ids) {
    try {
      const derived = deriveFeePayerKeypair(id);
      if (derived.publicKey() === address) {
        return { result: 'found', address, secret: derived.secret(), source: 'passkey-id' };
      }
    } catch {
      // An id that does not decode cannot be the one; try the next.
    }
  }

  // The address built from the passkey's secret output. When the address in
  // use is already that one it cannot also be the old one, so the prompt is
  // skipped.
  if (!(await deps.currentIsPasskeyBuilt())) {
    let unanswered: unknown = null;
    for (const id of ids) {
      const seed = await deps.passkeySecretSeed(id).catch((why: unknown) => {
        unanswered = why;
        return null;
      });
      if (!seed) continue;
      const derived = Keypair.fromRawEd25519Seed(Buffer.from(seed));
      if (derived.publicKey() === address) {
        return { result: 'found', address, secret: derived.secret(), source: 'passkey-secret' };
      }
    }
    // Not answered is not "no": the check then says that it could not finish.
    if (unanswered) throw unanswered;
  }

  return { result: 'not-found' };
}

/**
 * Move everything the old address holds to the spending address in use.
 *
 * The same move the app makes when it switches spending keys: every asset, a
 * line opened on the destination when it needs one, and a refusal with a
 * reason rather than a partial move.
 */
export async function bringOldAddressAcross(found: { address: string; secret: string }): Promise<SweepOutcome> {
  const current = await getSignerSecret().catch(() => null);
  const to = current ? publicKeyOf(current) : null;
  if (!current || !to) return { swept: false, reason: 'no-destination-key' };
  return migrateFeePayerToPasskey(
    { from: found.address, fromSecret: found.secret, to, toSecret: current },
    defaultSweepDeps(null, getNetwork(), inclusionFee()),
  );
}
