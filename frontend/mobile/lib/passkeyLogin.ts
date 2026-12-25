import { p256 } from '@noble/curves/p256.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

import { deriveFeePayerKeypair } from './deriveFeePayer';
import { getFeePayerInfo, recordFeePayerSource } from './feePayerSource';
import { defaultSweepDeps, sweepStrandedFeePayer, type SweepOutcome } from './feePayerSweep';
import { inclusionFee } from './fees';
import { getNetwork, getNetworkName } from './network';
import { discoverWithPrf, nativePrfEvaluator, type DiscoveredPasskey } from './passkey';
import {
  WRONG_PLATFORM_ERROR_MESSAGE,
  fetchContractOrigin,
  isWrongPlatformOrigin,
} from './platformLimitation';
import { SDK_ADDRESS, SDK_KEY_ID, SDK_PUBLIC_KEY, getSdkItem, setSdkItems } from './sdkStorage';
import { readSigners, WalletContractNotFoundError, type WalletSigner } from './signers';
import { recoverWalletFromAssertion } from './recoverPasskeyKey';
import { readBreadcrumbs, writeBreadcrumbs } from './walletBreadcrumbs';
import { getPasskeyId, getPasskeyPublicKey, getSignerSecret, getWalletAddress, readSignerSecret, readWalletAddress, setPasskeyCredential, setPasskeyId, setSignerSecret, setWalletAddress } from './walletStore';
import { hexToUint8Array } from './webauthn';

/** Same PRF salt the fee-payer was derived with at creation (SDK constant). */
export const FEE_PAYER_PRF_SALT = new Uint8Array(new TextEncoder().encode('invisible-wallet/prf/feepayer/v1'));

// SDK storage keys — mirrored so the SDK's login()/signAuthEntry() see the
// recovered wallet exactly as if register() had run on this device. Read and
// written through sdkStorage so they carry the active network's namespace.

export type LoginResult = {
  address: string;
  /** 'local' = wallet was already on this device; 'recovered' = rebuilt from the passkey. */
  source: 'local' | 'recovered';
  /** Outcome of the stranded fee-payer sweep, when one was attempted. */
  feePayerSweep?: SweepOutcome;
};

export type AddressLoginResult = {
  address: string;
  /** Outcome of the stranded fee-payer sweep, when one was attempted. */
  feePayerSweep?: SweepOutcome;
  /**
   * Whether the fee-payer was derived from the passkey's PRF output (so the
   * wallet stays recoverable from the passkey elsewhere) rather than a fresh
   * random key created this session.
   */
  recoverable: boolean;
};

export const INVALID_ADDRESS_MESSAGE =
  'That is not a wallet address. A wallet address begins with "C" and is 56 characters long.';
const WALLET_NOT_DEPLOYED_MESSAGE =
  'No deployed wallet is at this address on this network. Check the address and the selected network, then try again.';
const NETWORK_UNREACHABLE_MESSAGE =
  'Could not reach the network to check this address. Check your connection and try again.';
const SIGNER_MISMATCH_MESSAGE =
  'This passkey is not a signer on the wallet at this address. Use the passkey this wallet was created with.';

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

/**
 * Sign in with an existing passkey.
 *
 * Same device (wallet still in secure storage): verify it's intact and return —
 * no stress, no prompts beyond what the caller chooses to gate with.
 *
 * Fresh install / new phone (passkey synced via Google Password Manager or
 * iCloud Keychain): one discoverable passkey prompt returns the credential and
 * its PRF output → the deterministic fee-payer keypair → the on-chain
 * breadcrumbs on that account name the C-address and passkey public key →
 * everything is re-persisted locally. Serverless, seedless.
 */
/**
 * Bring across a fee-payer stranded by the credential-id-to-PRF move.
 *
 * Wallets created under the old scheme derive a different classic account on a
 * current build, so the funded one goes invisible and the dashboard reports the
 * contract balance alone. This notices that and moves the balance to the
 * passkey-bound account — but only when the stranded account's breadcrumbs name
 * the signer that just authenticated. See feePayerRecovery.ts.
 *
 * Deliberately not allowed to fail a sign-in. If it cannot run, the money stays
 * exactly where it already was, which is the state the user is in anyway.
 */
async function recoverStrandedFeePayer(
  walletAddress: string,
  /** Secret of the fee-payer in use, which receives whatever is brought across. */
  activeSecret: string,
  walletSigner: Uint8Array | null,
): Promise<SweepOutcome> {
  const prfAddress = Keypair.fromSecret(activeSecret).publicKey();
  try {
    const keyId = await getPasskeyId();
    if (!keyId) return { swept: false, reason: 'no-legacy-candidate' };
    const legacy = deriveFeePayerKeypair(keyId);
    return await sweepStrandedFeePayer(
      {
        walletAddress,
        prfAddress,
        legacyAddress: legacy.publicKey(),
        legacySecret: legacy.secret(),
        prfSecret: activeSecret,
      },
      defaultSweepDeps(walletSigner, getNetwork(), inclusionFee()),
    );
  } catch (error) {
    return { swept: false, reason: error instanceof Error ? error.message : 'sweep-failed' };
  }
}

/**
 * Run the stranded fee-payer recovery for the wallet already on this device.
 *
 * Reachable without a sign-in, which is the whole point. `loginWithPasskey`
 * is called from the Sign in screen alone, and `app/index.tsx` sends anyone
 * with a stored wallet straight to the dashboard — so for the very people this
 * recovery exists for, already signed in and quietly missing their balance,
 * the only way to reach it was to clear the app's data and sign in again.
 * Telling a user whose money is already stranded to wipe local state is not a
 * repair, it is a second chance to lose the wallet.
 *
 * Costs no passkey prompt: the signer is the one already in the secure store
 * and the legacy key comes from the credential id, so this can run on app
 * start. Two Horizon reads when there is nothing to do, and once the PRF
 * account holds anything the planner answers `prf-funded` and stops looking.
 */
export async function recoverStoredWalletFeePayer(): Promise<SweepOutcome> {
  const [storedAddress, storedSecret] = await Promise.all([
    getWalletAddress().catch(() => null),
    getSignerSecret().catch(() => null),
  ]);
  if (!storedAddress || !storedSecret) return { swept: false, reason: 'no-stored-wallet' };
  // Never INTO a random fee-payer. The legacy account can be rebuilt from the
  // credential id on any install; a random one exists on this phone alone, so
  // moving a balance into it makes that balance easier to lose, not harder.
  // The passkey-first paths below already guard this; this one did not.
  const info = await getFeePayerInfo().catch(() => null);
  if (info?.source === 'random') return { swept: false, reason: 'fee-payer-not-passkey-bound' };
  const storedSigner = await getPasskeyPublicKey().catch(() => null);
  return recoverStrandedFeePayer(
    storedAddress,
    storedSecret,
    storedSigner ? hexToUint8Array(storedSigner) : null,
  );
}

export async function loginWithPasskey(): Promise<LoginResult> {
  // ── Same-device fast path ──────────────────────────────────────────────────
  // This says so when the phone could not read them: a wallet that is here is not
  // looked for as if it were not.
  const [storedAddress, storedSecret] = await Promise.all([readWalletAddress(), readSignerSecret()]);
  if (storedAddress && storedSecret) {
    // The stranded case reaches here, not the ceremony below: somebody whose
    // fee-payer was replaced on a previous sign-in is already "logged in", so
    // a recovery that only ran on a fresh assertion would never reach them.
    const feePayerSweep = await recoverStoredWalletFeePayer();
    return { address: storedAddress, source: 'local', feePayerSweep };
  }

  // ── Same-device, secure store cleared (e.g. "Reset wallet") ───────────────
  // The SDK's AsyncStorage copy survives a secure-store reset. One PRF prompt
  // against the recorded credential re-derives the fee-payer; the address and
  // public key come straight from that copy — no breadcrumbs required. Write
  // the breadcrumbs afterwards so a genuinely fresh device works next time.
  const [sdkAddress, sdkKeyId, sdkPubKey] = await Promise.all([
    getSdkItem(SDK_ADDRESS),
    getSdkItem(SDK_KEY_ID),
    getSdkItem(SDK_PUBLIC_KEY),
  ]);
  if (sdkAddress && sdkKeyId) {
    const prf = await nativePrfEvaluator(sdkKeyId)(FEE_PAYER_PRF_SALT);
    if (prf && prf.length >= 32) {
      const feePayer = Keypair.fromRawEd25519Seed(Buffer.from(prf.subarray(0, 32)));
      await setSignerSecret(feePayer.secret());
      await Promise.all([
        setWalletAddress(sdkAddress),
        recordFeePayerSource(feePayer.publicKey(), 'prf'),
        sdkPubKey ? setPasskeyCredential(sdkKeyId, sdkPubKey) : setPasskeyId(sdkKeyId),
      ]);
      const pkBytes = sdkPubKey && /^[0-9a-fA-F]{130}$/.test(sdkPubKey) ? new Uint8Array(Buffer.from(sdkPubKey, 'hex')) : null;
      void writeBreadcrumbs(feePayer.secret(), sdkAddress, pkBytes).catch(() => undefined);
      const sdkSweep = await recoverStrandedFeePayer(sdkAddress, feePayer.secret(), pkBytes);
      return { address: sdkAddress, source: 'recovered', feePayerSweep: sdkSweep };
    }
    // PRF unavailable / cancelled — fall through to the discoverable flow,
    // which reports its own clearer errors.
  }

  // ── Fresh-device recovery ──────────────────────────────────────────────────
  const picked = await discoverWithPrf(FEE_PAYER_PRF_SALT);
  if (!picked) throw new Error('Passkey sign-in was cancelled.');

  // The PRF fee-payer is preferred when the passkey offers it: it is the account
  // the wallet has been paying fees from, so recovering it keeps that balance
  // and the breadcrumbs reachable. It is no longer REQUIRED, because the wallet
  // address does not actually depend on it.
  const prfSeed = picked.prf && picked.prf.length >= 32 ? picked.prf.subarray(0, 32) : null;
  const prfFeePayer = prfSeed ? Keypair.fromRawEd25519Seed(Buffer.from(prfSeed)) : null;
  const crumbs = prfFeePayer ? await readBreadcrumbs(prfFeePayer.publicKey()) : null;

  // Breadcrumbs are the cheap path — one Horizon read and the wallet is known.
  // Without them the assertion itself still identifies the wallet, which is what
  // makes a wallet created before any of this was recorded signable-into at all.
  const resolved = crumbs
    ? { address: crumbs.walletAddress, publicKey: crumbs.publicKeyBytes }
    : await recoverWalletFromAssertion(picked);

  if (!resolved) {
    throw new Error(
      'No wallet on this network could be found for that passkey. If you know the wallet address, ' +
        'sign in with it instead.',
    );
  }

  // A random fee-payer cannot be re-derived anywhere, so it is a last resort —
  // but it is better than refusing the sign-in, since the smart wallet's own
  // balance belongs to the passkey and only needs some gas to move.
  // ── Platform binding ──────────────────────────────────────────────────────
  // The wallet contract stores ONE WebAuthn origin and `__check_auth` compares
  // it byte for byte, so a wallet made in the browser rejects every signature
  // from this app. Refusing here is the whole point: without it sign-in looks
  // perfectly healthy and the first send fails with a raw contract error, which
  // reads exactly like money that has gone missing. The website already refuses
  // the mirror case in these words; this app said nothing at all.
  // TODO(#1003): drop this when a multi-origin wallet contract ships.
  const origin = await fetchContractOrigin(getNetwork().rpcUrl, resolved.address);
  if (origin && isWrongPlatformOrigin(origin)) throw new Error(WRONG_PLATFORM_ERROR_MESSAGE);

  const feePayer = prfFeePayer ?? Keypair.random();

  // Persist to the app's secure store…
  await setSignerSecret(feePayer.secret());
  await Promise.all([
    setWalletAddress(resolved.address),
    recordFeePayerSource(feePayer.publicKey(), prfFeePayer ? 'prf' : 'random'),
    resolved.publicKey
      ? setPasskeyCredential(picked.credentialId, toHex(resolved.publicKey))
      : setPasskeyId(picked.credentialId),
  ]);

  // Record what was just learned, so the next device takes the cheap path.
  void writeBreadcrumbs(feePayer.secret(), resolved.address, resolved.publicKey ?? null).catch(
    () => undefined,
  );

  // …and mirror the SDK's storage so its login()/signAuthEntry() work too.
  const sdkWrites: [string, string][] = [
    [SDK_ADDRESS, resolved.address],
    [SDK_KEY_ID, picked.credentialId],
  ];
  if (resolved.publicKey) sdkWrites.push([SDK_PUBLIC_KEY, toHex(resolved.publicKey)]);
  await setSdkItems(sdkWrites);

  // Only worth doing when the fee-payer is the PRF-derived one. A random
  // fee-payer cannot be re-derived on any other install, so sweeping a legacy
  // balance into it would move the money somewhere only this phone can reach —
  // strictly worse than leaving it in the credential-id account, which any
  // build can re-derive from the credential id alone.
  const crumbSweep: SweepOutcome = prfFeePayer
    ? await recoverStrandedFeePayer(
        resolved.address,
        feePayer.secret(),
        resolved.publicKey ?? null,
      )
    : { swept: false, reason: 'fee-payer-not-passkey-bound' };

  return { address: resolved.address, source: 'recovered', feePayerSweep: crumbSweep };
}

/**
 * Sign in to a wallet the user knows only by its C-address.
 *
 * The passkey-first flow is the easy path; PRF is the whole reason it works on
 * a fresh device, and a manager without PRF can never use it. The wallet's
 * address, by contrast, is public — anyone who knows it can ask what signers
 * it carries, and that is enough to prove possession to the wallet contract.
 *
 * So this path never needs PRF. Given the address:
 *
 *   1. Validate the shape before spending a network call.
 *   2. Read the on-chain signer set — cheap, and it lets us say "no wallet at
 *      this address" without pretending every network failure is that.
 *   3. One passkey gesture proves which key the user holds: the assertion is
 *      verified against each registered signer, and only a match proceeds.
 *      A mismatch refuses and writes nothing — never a read-only wallet.
 *   4. Persist address + credential, derive the fee-payer from PRF when the
 *      passkey offers it, else a fresh random key, and write breadcrumbs so
 *      the passkey-first flow works here next.
 */
export async function loginWithAddress(rawAddress: string): Promise<AddressLoginResult> {
  // ── Shape first: malformed input is rejected before any network call. ──
  const address = rawAddress.trim();
  if (!StrKey.isValidContract(address)) {
    throw new Error(INVALID_ADDRESS_MESSAGE);
  }

  // ── Resolve before trusting. Say "no wallet" vs "network down", and never
  //    ask for a passkey until a wallet has been found to get into. ──
  let signers: WalletSigner[];
  try {
    signers = await readSigners(address);
  } catch (error) {
    if (error instanceof WalletContractNotFoundError) throw new Error(WALLET_NOT_DEPLOYED_MESSAGE);
    throw new Error(NETWORK_UNREACHABLE_MESSAGE);
  }

  // ── Assert a passkey and prove it is one of the registered signers. ──
  const picked = await discoverWithPrf(FEE_PAYER_PRF_SALT);
  if (!picked) {
    throw new Error('Passkey sign-in was cancelled.');
  }

  const matchedPublicKey = findMatchingSigner(picked, signers);
  if (!matchedPublicKey) {
    // The wallet exists and the user held out a passkey, but that passkey is
    // not a signer on it. Refuse and explain — no wallet state is written.
    throw new Error(SIGNER_MISMATCH_MESSAGE);
  }

  // ── Platform binding ──────────────────────────────────────────────────────
  // The wallet contract stores ONE WebAuthn origin and `__check_auth` compares
  // it byte for byte, so a wallet made in the browser rejects every signature
  // from this app. Refusing here is the whole point: without it sign-in looks
  // perfectly healthy and the first send fails with a raw contract error, which
  // reads exactly like money that has gone missing. The website already refuses
  // the mirror case in these words; this app said nothing at all.
  // TODO(#1003): drop this when a multi-origin wallet contract ships.
  const addressOrigin = await fetchContractOrigin(getNetwork().rpcUrl, address);
  if (addressOrigin && isWrongPlatformOrigin(addressOrigin)) {
    throw new Error(WRONG_PLATFORM_ERROR_MESSAGE);
  }

  // Everything has been checked; only now do we adopt the wallet.
  const publicKeyHex = toHex(matchedPublicKey);
  const prfSeed = picked.prf && picked.prf.length >= 32 ? picked.prf.subarray(0, 32) : null;
  const feePayer = prfSeed
    ? Keypair.fromRawEd25519Seed(Buffer.from(prfSeed))
    : Keypair.random();
  const recoverable = prfSeed !== null;

  await setSignerSecret(feePayer.secret());
  await Promise.all([
    setWalletAddress(address),
    recordFeePayerSource(feePayer.publicKey(), recoverable ? 'prf' : 'random'),
    setPasskeyCredential(picked.credentialId, publicKeyHex),
  ]);

  // Namespace the SDK's AsyncStorage copy like walletStore does (per network),
  // so the SDK's login()/signAuthEntry() see this wallet too. Supplementary —
  // a storage hiccup here must not undo a sign-in that already succeeded.
  await writeSdkMirror(address, picked.credentialId, publicKeyHex).catch(() => undefined);

  // Breadcrumbs make the passkey-first flow the easy path next time
  // (serverless recovery). Best-effort, as at creation/recovery.
  void writeBreadcrumbs(feePayer.secret(), address, matchedPublicKey).catch(() => undefined);

  // Guarded on `recoverable` for the same reason as the passkey-first path:
  // a random fee-payer exists only on this phone, so sweeping a legacy
  // balance into it would strand the money harder than leaving it where it
  // is, since the credential-id account can be re-derived anywhere.
  const feePayerSweep: SweepOutcome = recoverable
    ? await recoverStrandedFeePayer(address, feePayer.secret(), matchedPublicKey)
    : { swept: false, reason: 'fee-payer-not-passkey-bound' };

  return { address, recoverable, feePayerSweep };
}

/**
 * The registered signer whose public key verifies this assertion, or null.
 *
 * An assertion never reveals its public key, so possession is proven the other
 * way round: the signature is checked against every signer the wallet holds,
 * and a match means the asserting passkey owns that signer's private key.
 */
export function findMatchingSigner(picked: DiscoveredPasskey, signers: WalletSigner[]): Uint8Array | null {
  // WebAuthn signs SHA-256(authData ‖ SHA-256(clientDataJSON)).
  const clientDataHash = sha256(picked.clientDataJSON);
  const verificationData = new Uint8Array(picked.authData.length + clientDataHash.length);
  verificationData.set(picked.authData, 0);
  verificationData.set(clientDataHash, picked.authData.length);

  for (const signer of signers) {
    // A signer is an uncompressed P-256 point: 0x04 ‖ x ‖ y, exactly 65 bytes.
    if (!/^[0-9a-f]{130}$/.test(signer.publicKey)) continue;
    try {
      const publicKeyBytes = hexToUint8Array(signer.publicKey);
      if (publicKeyBytes.length !== 65) continue;
      if (p256.verify(picked.signature, verificationData, publicKeyBytes, { prehash: true })) {
        return publicKeyBytes;
      }
    } catch {
      // Malformed key — try the next signer rather than aborting the check.
    }
  }
  return null;
}

/** Write the SDK's AsyncStorage keys, namespaced per network like walletStore. */
export async function writeSdkMirror(address: string, credentialId: string, publicKeyHex: string): Promise<void> {
  await setSdkItems([
    [SDK_ADDRESS, address],
    [SDK_KEY_ID, credentialId],
    [SDK_PUBLIC_KEY, publicKeyHex],
  ]);
}
