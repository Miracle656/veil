import { useCallback, useEffect, useMemo, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import * as Linking from 'expo-linking';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Address, Block, Button, Figure, Head, LedgerLink, Line, Note, Press, Reading, sayBriefly, Screen, Shape, TextLink, useMeasures, Words } from '../components/kit';
import { useBack } from '../components/naira/useBack';
import { TokenIcon } from '../components/TokenIcon';
import { useWallet } from '../components/WalletProvider';
import { getAssetIssuer, verifiedAsset } from '../lib/assets';
import {
  CLAIM_MAINNET_SPONSOR_UNAVAILABLE_MESSAGE,
  claimWithExistingWallet,
  createWalletAndClaim,
  dismissPendingClaim,
  isClaimSponsorshipAvailable,
  loadPendingClaimCheckpoint,
  MAX_SPONSORED_CLAIM_XLM_PER_WALLET,
  resumeInterruptedClaimOnChain,
  retryPendingPrfAndClaim,
  signInAndClaim,
  type OneTapClaimResult,
  type PendingClaimCheckpoint,
  type PendingPrfWallet,
} from '../lib/claimFlow';
import {
  clearClaimLinkSecret,
  extractSecretFromUrlFragment,
  peekClaimLinkSecret,
} from '../lib/deepLinks';
import { errorMessage } from '../lib/errorMessage';
import {
  inspectClaimLinkForOpener,
  type OpenerLinkInspection,
} from '../lib/escrow';
import { getNetwork, setNetwork } from '../lib/network';
import { requirePasskey } from '../lib/passkey';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
// TODO(#1003): remove platform limitation warning when multi-origin contract ships
import { WALLET_CREATION_LIMITATION_MESSAGE } from '../lib/platformLimitation';
import {
  claimLinkWithSpendingAccount,
  inspectUnreleasedClaimReserve,
  parseClaimLinkNetwork,
  retryReleaseClaimReserve,
  validateClaimLinkNote,
} from '../lib/sendClaimLink';
import { requireSigner } from '../lib/signer';
import { hasUsableWallet } from '../lib/walletStore';
function firstParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? '';
  return val ?? '';
}

export default function ClaimScreen() {
  const router = useRouter();
  const { wallet } = useWallet();
  const { small } = useMeasures();

  const params = useLocalSearchParams<{ id?: string; network?: string; note?: string }>();
  const balanceId = firstParam(params.id).trim();
  const linkNetwork = useMemo(
    () => parseClaimLinkNetwork(firstParam(params.network)),
    [params.network],
  );
  const rawNote = firstParam(params.note);
  const safeNote = useMemo(
    () => (rawNote && validateClaimLinkNote(rawNote) === null ? rawNote.trim() : null),
    [rawNote],
  );

  const inboundUrl = Linking.useURL();

  const [loading, setLoading] = useState(true);
  const [inspection, setInspection] = useState<OpenerLinkInspection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [walletReady, setWalletReady] = useState(false);
  const [ephemeralSecret, setEphemeralSecret] = useState<string | null>(null);
  const [pendingCheckpoint, setPendingCheckpoint] = useState<PendingClaimCheckpoint | null>(null);
  const [activeNetName, setActiveNetName] = useState<'testnet' | 'mainnet'>(() => getNetwork().name);

  const [claiming, setClaiming] = useState(false);
  const [onboardingAction, setOnboardingAction] = useState<'create' | 'signin' | 'retry-prf' | null>(
    null,
  );
  const [claimError, setClaimError] = useState<string | null>(null);
  const [pendingReserveRelease, setPendingReserveRelease] = useState<{
    ephemeralPublicKey: string;
    sponsor: string;
    hasRemainingBalance: boolean;
  } | null>(null);
  const [pendingReserveError, setPendingReserveError] = useState<string | null>(null);
  const [prfRefused, setPrfRefused] = useState<{
    issue: PendingPrfWallet['issue'];
    reason: string;
    pendingWallet: PendingPrfWallet;
  } | null>(null);
  const [fundingRequired, setFundingRequired] = useState<{
    reason: string;
    requiredXlm: string;
    availableXlm: string;
    feePayerAddress: string | null;
  } | null>(null);
  const [claimedResult, setClaimedResult] = useState<{
    txHash: string;
    amount: string;
    assetCode: string;
    reserveReleased: boolean;
    reserveReleaseTxHash?: string;
    reserveReleaseError?: string;
    reserveOnlyRecovery?: boolean;
    createdNewWallet?: boolean;
    resumed?: boolean;
  } | null>(null);
  const [retryingReserve, setRetryingReserve] = useState(false);

  const resolveSecret = useCallback(async (): Promise<string | null> => {
    if (balanceId) {
      const stashed = peekClaimLinkSecret(balanceId);
      if (stashed) return stashed;
    }
    const fromHook = extractSecretFromUrlFragment(inboundUrl);
    if (fromHook) return fromHook;
    const initial = await Linking.getInitialURL().catch(() => null);
    const fromInitial = extractSecretFromUrlFragment(initial);
    if (fromInitial) return fromInitial;
    const checkpoint = await loadPendingClaimCheckpoint().catch(() => null);
    if (checkpoint && checkpoint.balanceId === balanceId && checkpoint.ephemeralSecret) {
      return checkpoint.ephemeralSecret;
    }
    return null;
  }, [balanceId, inboundUrl]);

  const loadOnChainState = useCallback(async () => {
    if (!balanceId) {
      setLoading(false);
      setInspection(null);
      setPendingReserveRelease(null);
      setPendingReserveError(null);
      setLoadError('This claim link is incomplete — no claimable balance ID was found.');
      return;
    }
    setLoading(true);
    setLoadError(null);
    setPendingReserveRelease(null);
    setPendingReserveError(null);
    try {
      const net = getNetwork();
      setActiveNetName(net.name);
      const [inspected, usable, secret, checkpoint] = await Promise.all([
        inspectClaimLinkForOpener(
          balanceId,
          {
            horizonUrl: net.horizonUrl,
            networkPassphrase: net.networkPassphrase,
          },
          {
            linkNetwork,
            activeNetwork: net.name,
          },
        ),
        hasUsableWallet().catch(() => false),
        resolveSecret(),
        loadPendingClaimCheckpoint().catch(() => null),
      ]);
      const matchingCheckpoint = checkpoint?.balanceId === balanceId ? checkpoint : null;
      const effectiveSecret = secret ?? matchingCheckpoint?.ephemeralSecret ?? null;
      setPendingCheckpoint(matchingCheckpoint);
      setWalletReady(usable);
      setEphemeralSecret(effectiveSecret);

      // If an interrupted submission already landed Tx 1 for this wallet, resolve
      // its real 64-character Horizon transaction hash and finish Tx 2 reserve release.
      if (
        usable &&
        matchingCheckpoint?.stage === 'during_claim' &&
        inspected.state === 'claimed_by_other' &&
        effectiveSecret
      ) {
        let resumed: OneTapClaimResult | null;
        try {
          resumed = await resumeInterruptedClaimOnChain({
            balanceId,
            ephemeralSecret: effectiveSecret,
            checkpoint: matchingCheckpoint,
          });
        } catch (resumeErr) {
          setInspection(null);
          setLoadError(
            `Claim link status could not be checked right now (${errorMessage(resumeErr)}). Check your connection and try again.`,
          );
          return;
        }
        if (resumed && resumed.status === 'lookup_failed') {
          setInspection(null);
          setLoadError(resumed.message);
          return;
        }
        if (resumed && resumed.status === 'claimed') {
          if (resumed.reserveReleased) {
            clearClaimLinkSecret(balanceId);
            setEphemeralSecret(null);
            setPendingCheckpoint(null);
          }
          setInspection(inspected);
          setClaimedResult({
            txHash: resumed.txHash,
            amount: resumed.amount,
            assetCode: resumed.assetCode,
            reserveReleased: resumed.reserveReleased,
            reserveReleaseTxHash: resumed.reserveReleaseTxHash,
            reserveReleaseError: resumed.reserveReleaseError,
            reserveOnlyRecovery: resumed.reserveOnlyRecovery,
            createdNewWallet: resumed.createdNewWallet,
            resumed: true,
          });
          return;
        }
      }

      if (inspected.state === 'claimed_by_other' && usable && effectiveSecret) {
        const signer = await requireSigner().catch(() => null);
        if (signer?.publicKey) {
          const reserveCheck = await inspectUnreleasedClaimReserve({
            ephemeralSecret: effectiveSecret,
            spendingPublicKey: signer.publicKey,
          });
          if (reserveCheck.status === 'reserve_release_pending') {
            setPendingReserveRelease({
              ephemeralPublicKey: reserveCheck.ephemeralPublicKey,
              sponsor: reserveCheck.sponsor,
              hasRemainingBalance: reserveCheck.hasRemainingBalance,
            });
            setInspection(inspected);
            return;
          }
          if (reserveCheck.status === 'lookup_failed') {
            setInspection(null);
            setLoadError(
              `Claim link status could not be checked right now (${reserveCheck.error}). Check your connection and try again.`,
            );
            return;
          }
        }
      }

      setInspection(inspected);
    } catch (err) {
      setInspection(null);
      setLoadError(
        `Could not read this claim link from the Stellar network (${errorMessage(err)}). Check your connection and try again.`,
      );
    } finally {
      setLoading(false);
    }
  }, [balanceId, linkNetwork, resolveSecret]);

  useEffect(() => {
    void loadOnChainState();
  }, [loadOnChainState]);

  const shouldRetainClaimStateOnDismiss =
    Boolean(claimedResult && !claimedResult.reserveReleased) ||
    pendingReserveRelease !== null ||
    loadError !== null ||
    inspection?.state === 'status_unknown';

  const handleDismiss = useCallback(() => {
    if (!shouldRetainClaimStateOnDismiss) {
      void dismissPendingClaim(balanceId || undefined);
      setPendingCheckpoint(null);
    }
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace((walletReady ? '/dashboard' : '/welcome') as never);
    }
  }, [balanceId, router, shouldRetainClaimStateOnDismiss, walletReady]);

  const handleSwitchNetwork = useCallback(async () => {
    if (!linkNetwork) return;
    await setNetwork(linkNetwork);
    await loadOnChainState();
  }, [linkNetwork, loadOnChainState]);

  const applyClaimOutcome = useCallback(
    async (res: OneTapClaimResult, secret: string) => {
      if (res.status === 'already_claimed') {
        clearClaimLinkSecret(balanceId);
        setEphemeralSecret(null);
        setPendingCheckpoint(null);
        await loadOnChainState();
        return;
      }
      if (res.status === 'lookup_failed') {
        setClaimError(res.message);
        return;
      }
      if (res.status === 'prf_refused') {
        setPrfRefused({
          issue: res.issue,
          reason: res.reason,
          pendingWallet: res.pendingWallet,
        });
        return;
      }
      if (res.status === 'funding_required') {
        setFundingRequired({
          reason: res.reason,
          requiredXlm: res.requiredXlm,
          availableXlm: res.availableXlm,
          feePayerAddress: res.feePayerAddress,
        });
        const usable = await hasUsableWallet().catch(() => false);
        setWalletReady(usable);
        return;
      }
      if (res.reserveReleased) {
        clearClaimLinkSecret(balanceId);
        setEphemeralSecret(null);
        setPendingCheckpoint(null);
      } else {
        // Keep the link secret in memory so the user can retry Tx 2 and
        // release the 1 XLM sponsored base reserve without reopening the link.
        setEphemeralSecret(secret);
      }
      setWalletReady(true);
      setPrfRefused(null);
      setFundingRequired(null);
      setClaimedResult({
        txHash: res.txHash,
        amount: res.amount,
        assetCode: res.assetCode,
        reserveReleased: res.reserveReleased,
        reserveReleaseTxHash: res.reserveReleaseTxHash,
        reserveReleaseError: res.reserveReleaseError,
        reserveOnlyRecovery: res.reserveOnlyRecovery,
        createdNewWallet: res.createdNewWallet,
        resumed: res.resumed,
      });
    },
    [balanceId, loadOnChainState],
  );

  const handleClaim = useCallback(async () => {
    if (!balanceId || claiming) return;
    setClaimError(null);
    setFundingRequired(null);
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setClaimError(
        'This claim link is missing its bearer secret (#s=…). Open the full link shared by the sender.',
      );
      return;
    }

    setClaiming(true);
    try {
      await requirePasskey();
      const res = await claimWithExistingWallet({
        balanceId,
        ephemeralSecret: secret,
        linkNetwork,
        note: safeNote,
        inspection,
      });
      await applyClaimOutcome(res, secret);
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setClaimError(errorMessage(err));
    } finally {
      setClaiming(false);
    }
  }, [
    applyClaimOutcome,
    balanceId,
    claiming,
    ephemeralSecret,
    inspection,
    linkNetwork,
    resolveSecret,
    safeNote,
  ]);

  const handleCreateAndClaim = useCallback(async () => {
    if (!balanceId || claiming) return;
    setClaimError(null);
    setPrfRefused(null);
    setFundingRequired(null);
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setClaimError(
        'This claim link is missing its bearer secret (#s=…). Open the full link shared by the sender.',
      );
      return;
    }

    setClaiming(true);
    setOnboardingAction('create');
    try {
      const res = await createWalletAndClaim({
        wallet,
        balanceId,
        ephemeralSecret: secret,
        linkNetwork,
        note: safeNote,
        inspection,
      });
      await applyClaimOutcome(res, secret);
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setClaimError(errorMessage(err));
    } finally {
      setClaiming(false);
      setOnboardingAction(null);
    }
  }, [
    applyClaimOutcome,
    balanceId,
    claiming,
    ephemeralSecret,
    inspection,
    linkNetwork,
    resolveSecret,
    safeNote,
    wallet,
  ]);

  const handleRetryPrf = useCallback(async () => {
    if (!balanceId || claiming || !prfRefused) return;
    setClaimError(null);
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setClaimError(
        'This claim link is missing its bearer secret (#s=…). Open the full link shared by the sender.',
      );
      return;
    }

    setClaiming(true);
    setOnboardingAction('retry-prf');
    try {
      const res = await retryPendingPrfAndClaim({
        pendingWallet: prfRefused.pendingWallet,
        balanceId,
        ephemeralSecret: secret,
        linkNetwork,
        note: safeNote,
        inspection,
      });
      await applyClaimOutcome(res, secret);
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setClaimError(errorMessage(err));
    } finally {
      setClaiming(false);
      setOnboardingAction(null);
    }
  }, [
    applyClaimOutcome,
    balanceId,
    claiming,
    ephemeralSecret,
    inspection,
    linkNetwork,
    prfRefused,
    resolveSecret,
    safeNote,
  ]);

  const handleSignInAndClaim = useCallback(async () => {
    if (!balanceId || claiming) return;
    setClaimError(null);
    setPrfRefused(null);
    setFundingRequired(null);
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setClaimError(
        'This claim link is missing its bearer secret (#s=…). Open the full link shared by the sender.',
      );
      return;
    }

    setClaiming(true);
    setOnboardingAction('signin');
    try {
      const res = await signInAndClaim({
        balanceId,
        ephemeralSecret: secret,
        linkNetwork,
        note: safeNote,
        inspection,
      });
      await applyClaimOutcome(res, secret);
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setClaimError(errorMessage(err));
    } finally {
      setClaiming(false);
      setOnboardingAction(null);
    }
  }, [
    applyClaimOutcome,
    balanceId,
    claiming,
    ephemeralSecret,
    inspection,
    linkNetwork,
    resolveSecret,
    safeNote,
  ]);

  const handleRetryReserveRelease = useCallback(async () => {
    if (!claimedResult || claimedResult.reserveReleased || retryingReserve) return;
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setClaimedResult((prev) =>
        prev
          ? {
              ...prev,
              reserveReleaseError:
                'The link bearer secret is no longer in memory. Reopen the original claim link to release the 1 XLM reserve.',
            }
          : prev,
      );
      return;
    }

    setRetryingReserve(true);
    try {
      await requirePasskey();
      const signer = await requireSigner();
      const outcome = await retryReleaseClaimReserve({
        signer,
        ephemeralSecret: secret,
      });
      if (outcome.released) {
        await dismissPendingClaim(balanceId || undefined);
        setEphemeralSecret(null);
        setPendingCheckpoint(null);
        setClaimedResult((prev) =>
          prev
            ? {
                ...prev,
                reserveReleased: true,
                reserveReleaseTxHash: outcome.txHash ?? prev.reserveReleaseTxHash,
                reserveReleaseError: undefined,
              }
            : prev,
        );
      } else {
        setClaimedResult((prev) =>
          prev
            ? {
                ...prev,
                reserveReleased: false,
                reserveReleaseError: outcome.error,
              }
            : prev,
        );
      }
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setClaimedResult((prev) =>
        prev
          ? {
              ...prev,
              reserveReleased: false,
              reserveReleaseError: errorMessage(err),
            }
          : prev,
      );
    } finally {
      setRetryingReserve(false);
    }
  }, [balanceId, claimedResult, ephemeralSecret, resolveSecret, retryingReserve]);

  const handleReleasePendingReserve = useCallback(async () => {
    if (!pendingReserveRelease || retryingReserve) return;
    const secret = ephemeralSecret ?? (await resolveSecret());
    if (!secret) {
      setPendingReserveError(
        'The link bearer secret is no longer in memory. Reopen the original claim link to release the 1 XLM reserve.',
      );
      return;
    }

    setRetryingReserve(true);
    setPendingReserveError(null);
    try {
      await requirePasskey();
      const signer = await requireSigner();
      if (pendingReserveRelease.hasRemainingBalance && balanceId) {
        const swept = await claimLinkWithSpendingAccount({
          signer,
          balanceId,
          ephemeralSecret: secret,
          linkNetwork,
        });
        if (swept.status === 'already_claimed') {
          await dismissPendingClaim(balanceId || undefined);
          setEphemeralSecret(null);
          setPendingCheckpoint(null);
          setPendingReserveRelease(null);
          await loadOnChainState();
          return;
        }
        if (swept.reserveReleased) {
          await dismissPendingClaim(balanceId || undefined);
          setEphemeralSecret(null);
          setPendingCheckpoint(null);
          setPendingReserveRelease(null);
        } else {
          setEphemeralSecret(secret);
        }
        setClaimedResult({
          txHash: swept.txHash,
          amount: swept.amount,
          assetCode: swept.assetCode,
          reserveReleased: swept.reserveReleased,
          reserveReleaseTxHash: swept.reserveReleaseTxHash,
          reserveReleaseError: swept.reserveReleaseError,
          reserveOnlyRecovery: swept.reserveOnlyRecovery,
        });
        return;
      }

      const outcome = await retryReleaseClaimReserve({
        signer,
        ephemeralSecret: secret,
      });
      if (outcome.released) {
        await dismissPendingClaim(balanceId || undefined);
        setEphemeralSecret(null);
        setPendingCheckpoint(null);
        setPendingReserveRelease(null);
        setClaimedResult({
          txHash: '',
          amount: '',
          assetCode: '',
          reserveReleased: true,
          reserveReleaseTxHash: outcome.txHash ?? undefined,
          reserveOnlyRecovery: true,
        });
      } else {
        setPendingReserveError(outcome.error);
      }
    } catch (err) {
      if (isPasskeyCancellation(err)) return;
      setPendingReserveError(errorMessage(err));
    } finally {
      setRetryingReserve(false);
    }
  }, [
    balanceId,
    ephemeralSecret,
    linkNetwork,
    loadOnChainState,
    pendingReserveRelease,
    resolveSecret,
    retryingReserve,
  ]);

  const assetVerification = useMemo(() => {
    if (!inspection?.assetCode) {
      return { verified: false, issuerName: null as string | null };
    }
    const code = inspection.assetCode;
    const issuer = inspection.assetIssuer;
    if (code.toUpperCase() === 'XLM' && !issuer) {
      return { verified: true, issuerName: 'Stellar' };
    }
    const reg = verifiedAsset(code, issuer, activeNetName);
    const expectedIssuer = getAssetIssuer(code, activeNetName);
    if (reg && issuer && expectedIssuer === issuer) {
      return { verified: true, issuerName: reg.issuerName };
    }
    return { verified: false, issuerName: null };
  }, [activeNetName, inspection?.assetCode, inspection?.assetIssuer]);

  // Leaving puts an unfinished claim away or keeps it, so Android's back goes the same way as the arrow.
  useBack(handleDismiss);

  if (claimedResult) {
    const reserveOnly = Boolean(claimedResult.reserveOnlyRecovery);
    const hash = reserveOnly ? (claimedResult.reserveReleaseTxHash ?? '') : claimedResult.txHash;
    const held = !claimedResult.reserveReleased;
    return (
      <Screen
        testID="claim-screen"
        head={<Head title="Money by link" onBack={handleDismiss} />}
        footOn="teal"
        foot={
          <View style={styles.foot}>
            {held ? (
              <Button label={retryingReserve ? 'Waiting for your passkey' : 'Get the 1 XLM back'} busy={retryingReserve} onPress={() => void handleRetryReserveRelease()} testID="claim-retry-reserve-release" />
            ) : null}
            <Button outline={held} label="Done" onPress={handleDismiss} testID="claim-done-dismiss" />
          </View>
        }
      >
        <Block on="teal" style={styles.block}>
          <Words as="shout" live style={small ? styles.shoutSmall : styles.shout} testID="success-title">
            {reserveOnly ? 'The 1 XLM is back' : held ? 'It is yours, 1 XLM still waits' : 'It is yours'}
          </Words>
          {reserveOnly ? null : (
            <Figure size={small ? 84 : 120} unit={claimedResult.assetCode} testID="claim-got">{claimedResult.amount}</Figure>
          )}
          <Words testID="success-subtitle">
            {reserveOnly ? 'The money itself came into your spending account earlier.' : 'It is in your spending account.'}
          </Words>
          {held ? (
            <Note
              testID="claim-reserve-release-warning"
              below={claimedResult.reserveReleaseError ? <Words as="detail" testID="claim-reserve-release-error">{claimedResult.reserveReleaseError}</Words> : null}
            >
              The network kept 1 XLM aside for the link, and giving it back did not work just now. It stays kept until you get it back here.
            </Note>
          ) : (
            <Words as="detail" muted testID="claim-reserve-released-ok">The 1 XLM that the network kept for the link is given back.</Words>
          )}
          {hash ? (
            <View>
              <Words as="detail" muted testID="claim-tx-hash-label">
                {reserveOnly ? 'The transaction that gave it back' : 'The transaction'}
              </Words>
              <Press
                label="Copy the transaction"
                onPress={() => void Clipboard.setStringAsync(hash).then(() => sayBriefly('The transaction is copied.'))}
                style={styles.hash}
                testID="claim-copy-tx-hash"
              >
                <Words as="address" style={styles.hashWords} testID="claim-tx-hash">
                  {hash}
                </Words>
              </Press>
              <LedgerLink link={`https://stellar.expert/explorer/${activeNetName === 'mainnet' ? 'public' : 'testnet'}/tx/${hash}`} />
            </View>
          ) : null}
        </Block>
      </Screen>
    );
  }

  const gone =
    inspection !== null &&
    (inspection.state === 'claimed_by_other' ||
      inspection.state === 'expired_and_reclaimed' ||
      inspection.state === 'not_found' ||
      inspection.state === 'status_unknown' ||
      inspection.state === 'network_mismatch');
  const head = <Head title="Money by link" onBack={handleDismiss} />;
  const leave = (label: string) => <Button outline label={label} onPress={handleDismiss} testID="claim-leave" />;

  if (loading) {
    return (
      <Screen testID="claim-screen" head={head}>
        <Block on="sand">
          <Reading testID="claim-loading">
            <Shape width="54%" height={26} />
            <Shape width="76%" height={small ? 84 : 120} />
            <Shape />
            <Shape width="80%" />
          </Reading>
        </Block>
      </Screen>
    );
  }

  if (loadError) {
    return (
      <Screen
        testID="claim-screen"
        head={head}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            <Button label="Try again" onPress={() => void loadOnChainState()} testID="claim-retry-load" />
            {leave('Leave it')}
          </View>
        }
      >
        <Block on="sand" style={styles.block}>
          <Words as="heading">This link could not be read</Words>
          <Words live testID="claim-load-error">{loadError}</Words>
          <Words as="detail" muted>Nothing was taken and nothing is lost. The money stays where it is.</Words>
        </Block>
      </Screen>
    );
  }

  if (pendingReserveRelease) {
    return (
      <Screen
        testID="claim-screen"
        head={head}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            <Button label={retryingReserve ? 'Waiting for your passkey' : 'Get the 1 XLM back'} busy={retryingReserve} onPress={() => void handleReleasePendingReserve()} testID="claim-release-reserve" />
            {leave('Not now')}
          </View>
        }
      >
        <Block on="sand" style={styles.block} testID="claim-reserve-release-pending-card">
          <Words as="shout" style={small ? styles.shoutSmall : styles.shout}>1 XLM of yours still waits</Words>
          <Words>The money of this link has arrived already. The 1 XLM that the network kept for it can come back to your spending account.</Words>
          {pendingReserveError ? <Note tone="bad" testID="claim-pending-reserve-error">{pendingReserveError}</Note> : null}
        </Block>
      </Screen>
    );
  }

  if (gone && inspection) {
    return (
      <Screen
        testID="claim-screen"
        head={head}
        footOn="sand"
        foot={
          <View style={styles.foot}>
            {inspection.state === 'network_mismatch' && linkNetwork ? (
              <Button label={linkNetwork === 'mainnet' ? 'Go to the main network' : 'Go to the test network'} onPress={() => void handleSwitchNetwork()} testID="claim-switch-network" />
            ) : null}
            {inspection.state === 'status_unknown' ? <Button label="Try again" onPress={() => void loadOnChainState()} testID="claim-retry-history" /> : null}
            {leave('Close')}
          </View>
        }
      >
        <Block on="sand" style={styles.block} testID="claim-consumed-card">
          <Words as="heading">Nothing to claim here</Words>
          <Words live testID="claim-consumed-message">{inspection.message}</Words>
        </Block>
      </Screen>
    );
  }

  if (!inspection) return <Screen testID="claim-screen" head={head}><Block on="sand" /></Screen>;

  const { verified, issuerName } = assetVerification;
  const what = `${inspection.amount} ${verified ? '' : 'unverified '}${inspection.assetCode}`;
  const sponsored = isClaimSponsorshipAvailable(activeNetName);
  const doing = (action: typeof onboardingAction) => claiming && onboardingAction === action;

  return (
    <Screen
      testID="claim-screen"
      head={head}
      footOn="sand"
      foot={
        <View style={styles.foot}>
          {claimError ? <Note tone="bad" testID="claim-submit-error">{claimError}</Note> : null}
          {walletReady ? (
            <Button label={claiming ? 'Claiming' : `Claim ${what}`} busy={claiming} onPress={() => void handleClaim()} testID="claim-submit" />
          ) : prfRefused ? (
            <>
              {prfRefused.issue === 'unsupported' ? (
                <Button label="Make a wallet" disabled={claiming} onPress={() => router.push('/create-wallet')} testID="claim-open-create-wallet" />
              ) : (
                <Button label={doing('retry-prf') ? 'Waiting for your passkey' : 'Try that once more'} busy={doing('retry-prf')} disabled={claiming && !doing('retry-prf')} onPress={() => void handleRetryPrf()} testID="claim-retry-prf" />
              )}
              <Button outline label={doing('signin') ? 'Signing in' : 'I have a wallet already'} busy={doing('signin')} disabled={claiming && !doing('signin')} onPress={() => void handleSignInAndClaim()} testID="claim-sign-in-after-prf" />
            </>
          ) : (
            <>
              {sponsored ? (
                <Button label={doing('create') ? 'Making your wallet' : `Make a wallet and claim ${what}`} busy={doing('create')} disabled={claiming && !doing('create')} onPress={() => void handleCreateAndClaim()} testID="claim-create-and-claim" />
              ) : null}
              <Button outline={sponsored} label={doing('signin') ? 'Signing in' : 'I have a wallet already'} busy={doing('signin')} disabled={claiming && !doing('signin')} onPress={() => void handleSignInAndClaim()} testID="claim-sign-in-and-claim" />
            </>
          )}
        </View>
      }
    >
      <Block on="sand">
        <View testID="claim-details-card">
          <Words as="heading">Somebody left you money</Words>
          <Figure size={small ? 84 : 120} unit={inspection.assetCode ?? ''} testID="claim-verified-amount">
            {inspection.amount ?? ''}
          </Figure>
          <View style={styles.badge}>
            {verified && inspection.assetCode ? (
              <View testID="claim-verified-icon">
                <TokenIcon code={inspection.assetCode} size={28} />
              </View>
            ) : null}
            <Words as="label" style={styles.grow} testID="claim-asset-badge">
              {verified ? `Known asset, from ${issuerName ?? 'Stellar'}` : 'Not a known asset'}
            </Words>
          </View>
          {!verified && inspection.assetCode ? (
            <Note tone="bad" style={styles.above} testID="claim-unverified-warning">
              {`Anyone on Stellar can issue something called ${inspection.assetCode}. Veil does not know who issued this one. Taking it also keeps 0.5 XLM of yours aside.`}
            </Note>
          ) : null}
          {inspection.expiryLabel ? <Line name="How long" value={inspection.expiryLabel} testID="claim-verified-expiry" /> : null}
          {inspection.sponsor ? (
            <View style={styles.above}>
              <Words as="detail" muted>From</Words>
              <Address label="From" testID="claim-verified-sender">{inspection.sponsor}</Address>
            </View>
          ) : null}
          {inspection.assetIssuer && !verified ? (
            <View style={styles.above}>
              <Words as="detail" muted>Issued by</Words>
              <Address label="Issued by" testID="claim-verified-issuer">{inspection.assetIssuer}</Address>
            </View>
          ) : null}
          {safeNote ? (
            <View style={styles.above}>
              <Words as="detail" muted>They wrote, and Veil cannot check it</Words>
              <Words testID="claim-sender-note">{safeNote}</Words>
            </View>
          ) : null}
        </View>

        {pendingCheckpoint ? <Note style={styles.above} testID="claim-resuming-banner">You began with this before. It goes on where you stopped.</Note> : null}
        {fundingRequired ? (
          <View style={styles.above} testID="claim-funding-required">
            <Note tone="bad">{fundingRequired.reason}</Note>
            {fundingRequired.feePayerAddress ? (
              <Address label="Your spending account" style={styles.above} testID="claim-fee-payer-address">{fundingRequired.feePayerAddress}</Address>
            ) : null}
          </View>
        ) : null}
        {!walletReady && prfRefused ? (
          <View style={styles.above} testID="claim-prf-refused">
            <Words as="name">Your passkey could not be checked</Words>
            <Words testID="claim-prf-refused-reason">{prfRefused.reason}</Words>
          </View>
        ) : null}
        {!walletReady && !prfRefused ? (
          <View style={styles.above} testID="claim-no-wallet-actions">
            <Words as="detail" muted testID="claim-origin-binding-notice">{WALLET_CREATION_LIMITATION_MESSAGE}</Words>
            {sponsored ? (
              <Words as="detail" muted style={styles.above} testID="claim-sponsor-disclosure">
                {`A new wallet gets a spending account with it. Up to ${MAX_SPONSORED_CLAIM_XLM_PER_WALLET} XLM is kept aside for that, on the ${activeNetName === 'mainnet' ? 'main' : 'test'} network.`}
              </Words>
            ) : (
              <Note style={styles.above} testID="claim-mainnet-sponsor-notice">{CLAIM_MAINNET_SPONSOR_UNAVAILABLE_MESSAGE}</Note>
            )}
            <TextLink label="Sign in with an address or a backup" onPress={claiming ? undefined : () => router.push('/login')} testID="claim-go-login" />
          </View>
        ) : null}
        <Words as="detail" muted style={styles.above}>
          Your spending account pays the network fee, so everybody can see on Stellar that it took this.
        </Words>
        <TextLink label="Leave it" onPress={handleDismiss} testID="claim-cancel" />
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  foot: { gap: 10 },
  block: { gap: 12 },
  shout: { fontSize: 50, lineHeight: 55 },
  shoutSmall: { fontSize: 38, lineHeight: 42 },
  above: { marginTop: 12 },
  badge: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40 },
  grow: { flex: 1 },
  hash: { minHeight: 48, justifyContent: 'center' },
  hashWords: { fontSize: 15, lineHeight: 21 },
});
