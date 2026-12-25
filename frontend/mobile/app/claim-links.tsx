import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Figure, Hairline, Head, Note, Reading, Screen, SmallButton, Trouble, Words } from '../components/kit';
import { whenInWords } from '../components/money/words';
import { getFeePayerAddress } from '../lib/activity';
import { errorMessage } from '../lib/errorMessage';
import {
  fetchWalletTiedUpSummary,
  reclaimEscrowSafely,
  type KnownSenderClaimLink,
  type SenderClaimLinkItem,
  type TiedUpLinksSummary,
} from '../lib/escrow';
import { getNetwork } from '../lib/network';
import { requirePasskey } from '../lib/passkey';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { requireSigner } from '../lib/signer';
import { getWalletAddress } from '../lib/walletStore';

const CREATED_CLAIM_LINKS_STORAGE_PREFIX = 'veil_created_claim_links_v1:';
const LEGACY_CLAIM_LINKS_STORAGE_PREFIX = 'veil_sender_claim_links_v1:';

async function readKnownLinks(walletAddress: string): Promise<KnownSenderClaimLink[]> {
  try {
    const [primaryRaw, legacyRaw] = await Promise.all([
      AsyncStorage.getItem(`${CREATED_CLAIM_LINKS_STORAGE_PREFIX}${walletAddress}`).catch(() => null),
      AsyncStorage.getItem(`${LEGACY_CLAIM_LINKS_STORAGE_PREFIX}${walletAddress}`).catch(() => null),
    ]);
    const combined: KnownSenderClaimLink[] = [];
    const seen = new Set<string>();
    for (const raw of [primaryRaw, legacyRaw]) {
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) continue;
        for (const item of parsed as KnownSenderClaimLink[]) {
          if (item && typeof item.balanceId === 'string' && item.balanceId && !seen.has(item.balanceId)) {
            seen.add(item.balanceId);
            combined.push(item);
          }
        }
      } catch {
        // Ignore malformed local metadata entry.
      }
    }
    return combined;
  } catch {
    return [];
  }
}

async function markKnownLinkReclaimedBySender(
  walletAddress: string,
  balanceId: string,
): Promise<void> {
  for (const prefix of [CREATED_CLAIM_LINKS_STORAGE_PREFIX, LEGACY_CLAIM_LINKS_STORAGE_PREFIX]) {
    try {
      const key = `${prefix}${walletAddress}`;
      const raw = await AsyncStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) continue;
      const updated = (parsed as Record<string, unknown>[]).map((entry) =>
        entry && entry.balanceId === balanceId ? { ...entry, reclaimedBySender: true } : entry,
      );
      await AsyncStorage.setItem(key, JSON.stringify(updated));
    } catch {
      // Non-fatal local hint update.
    }
  }
}

async function resolveClassicSponsorAddress(): Promise<string | null> {
  const feePayer = await getFeePayerAddress().catch(() => null);
  if (feePayer) return feePayer;
  const wallet = await getWalletAddress().catch(() => null);
  return wallet && wallet.startsWith('G') ? wallet : null;
}

export default function ClaimLinksScreen() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<TiedUpLinksSummary | null>(null);
  const [reclaimingId, setReclaimingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sponsor = await resolveClassicSponsorAddress();
      if (!sponsor) {
        setSummary(null);
        return;
      }
      const network = getNetwork();
      const knownLinks = await readKnownLinks(sponsor);
      const next = await fetchWalletTiedUpSummary(
        sponsor,
        {
          horizonUrl: network.horizonUrl,
          networkPassphrase: network.networkPassphrase,
        },
        { knownLinks },
      );
      setSummary(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  const handleReclaim = useCallback(
    async (item: SenderClaimLinkItem) => {
      setError(null);
      setFeedback(null);
      if (!item.canReclaim) {
        setError(
          'This link still works, so somebody can take it. You can take the money back when its time is over.',
        );
        return;
      }

      setReclaimingId(item.balanceId);
      try {
        await requirePasskey();
        const signer = await requireSigner();
        const outcome = await reclaimEscrowSafely({
          signer,
          balanceId: item.balanceId,
          expiresAt: item.expiresAt,
          assetCode: item.assetCode,
          assetIssuer: item.assetIssuer,
        });

        if (outcome.status === 'reclaimed') {
          await markKnownLinkReclaimedBySender(signer.publicKey, item.balanceId);
          setFeedback(
            `${item.amount} ${item.assetCode} is back, and the ${outcome.sweptReserveXlm} XLM that was kept for the link.`,
          );
          await loadLinks();
          return;
        }
        setError(outcome.message);
        if (outcome.status === 'already_claimed' || outcome.status === 'already_reclaimed') {
          await loadLinks();
        }
      } catch (err) {
        if (isPasskeyCancellation(err)) {
          return;
        }
        setError(errorMessage(err));
      } finally {
        setReclaimingId(null);
      }
    },
    [loadLinks],
  );

  const links = summary?.links ?? [];
  const open = summary?.openLinkCount ?? 0;
  return (
    <Screen
      testID="claim-links-screen"
      head={<Head title="Money links" />}
      footOn="sand"
      foot={<Button label="Make a link" onPress={() => router.push('/send?mode=link')} testID="claim-links-make" />}
    >
      <Block on="sand">
        {loading && !summary ? (
          <Reading testID="claim-links-reading" />
        ) : error && !summary ? (
          <Trouble again={() => void loadLinks()} testID="claim-links-error">{error}</Trouble>
        ) : (
          <>
            {feedback ? <Note tone="good" style={styles.note} testID="claim-links-feedback">{feedback}</Note> : null}
            {error ? <Note tone="bad" style={styles.note} testID="claim-links-error">{error}</Note> : null}
            {summary && open > 0 ? (
              <View testID="claim-links-tied-up-card">
                <Words as="heading">Nobody took these yet</Words>
                {summary.assets.map((asset) => (
                  <View key={asset.assetKey} testID={`claim-links-asset-${asset.assetCode}`}>
                    <Figure size={84} unit={asset.assetCode}>{asset.totalAmount}</Figure>
                    {asset.reclaimableAmount !== '0' ? <Words>{`${asset.reclaimableAmount} ${asset.assetCode} of it can come back to you now.`}</Words> : null}
                  </View>
                ))}
                <Words as="detail" muted testID="claim-links-locked-reserve" style={styles.under}>
                  {`The network keeps ${summary.lockedReserveXlm} XLM for ${open === 1 ? 'this link' : `these ${open} links`}. You get it back when ${open === 1 ? 'it is taken, or when you take it back' : 'they are taken, or when you take them back'}.`}
                </Words>
              </View>
            ) : (
              <View testID="claim-links-tied-up-empty">
                <Words as="heading">{links.length ? 'No link is open' : 'Money by link'}</Words>
                <Words testID={links.length ? undefined : 'claim-links-empty-list'} style={styles.under}>
                  {links.length
                    ? 'All of your links were taken, or you took them back.'
                    : 'You send a link, and whoever opens it first takes the money. Your links stand here with what became of them.'}
                </Words>
              </View>
            )}
            {links.length ? <Hairline style={styles.line} /> : null}
            {links.map((item, i) => {
              const back = item.state === 'expired_unreclaimed';
              return (
                <View key={item.balanceId} testID={`claim-link-row-${item.balanceId}`}>
                  {i > 0 ? <Hairline /> : null}
                  <View style={styles.row}>
                    <View style={styles.grow}>
                      <Words as="name">{`${plain(item.amount)} ${item.assetCode}`}</Words>
                      <Words as="detail" testID={`claim-link-state-${item.balanceId}`}>{STATE[item.state] ?? item.statusLabel}</Words>
                      <Words as="detail" muted testID={`claim-link-expiry-${item.balanceId}`}>{howLong(item)}</Words>
                    </View>
                    {/* Only where there is something to take back: a link that still works belongs to whoever opens it. */}
                    {back ? (
                      <SmallButton
                        label={reclaimingId === item.balanceId ? 'Taking it back' : 'Take it back'}
                        spoken={`Take back ${plain(item.amount)} ${item.assetCode}`}
                        busy={reclaimingId === item.balanceId}
                        disabled={!!reclaimingId && reclaimingId !== item.balanceId}
                        onPress={() => void handleReclaim(item)}
                        testID={`claim-link-reclaim-${item.balanceId}`}
                      />
                    ) : null}
                  </View>
                </View>
              );
            })}
          </>
        )}
      </Block>
    </Screen>
  );
}

/** "1" for the ledger's "1.0000000". */
const plain = (amount: string): string => (amount.includes('.') ? amount.replace(/\.?0+$/, '') : amount);

/** Until when it can be taken, or since when not any more. Where neither is known, the reading's own words. */
function howLong(item: SenderClaimLinkItem): string {
  if (item.expiresAt && item.state === 'active') return `Until ${whenInWords(item.expiresAt * 1000).replace(/^(at|on) /, '')}`;
  if (item.expiresAt && item.state === 'expired_unreclaimed') return `It could be taken until ${whenInWords(item.expiresAt * 1000).replace(/^(at|on) /, '')}`;
  return item.senderExpiryLabel;
}

/** What became of a link, in the words of the one who sent it. */
const STATE: Partial<Record<SenderClaimLinkItem['state'], string>> = {
  active: 'Not taken yet',
  expired_unreclaimed: 'Its time is over, and nobody took it',
  claimed_by_other: 'Somebody took it',
  expired_and_reclaimed: 'You took it back',
};

const styles = StyleSheet.create({
  note: { marginBottom: 12 },
  under: { marginTop: 6 },
  line: { marginTop: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 84, paddingVertical: 12 },
  grow: { flex: 1 },
});
