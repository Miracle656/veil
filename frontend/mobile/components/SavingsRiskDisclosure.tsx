import { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useTheme } from '../hooks/useTheme';
import { explorerAddressUrl, openExternalUrl } from '../lib/about';
import { BLEND_FIXED_V2_MAINNET_POOL_ID } from '../lib/blend';
import { getNetwork, type VeilNetwork } from '../lib/network';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';

export interface SavingsRiskItem {
  id: 'protocol-exploit' | 'variable-rate' | 'pool-utilization';
  title: string;
  description: string;
}

export const SAVINGS_DISCLOSURE = {
  protocolName: 'Blend Protocol',
  poolName: 'Blend Fixed V2',
  poolContractId: BLEND_FIXED_V2_MAINNET_POOL_ID,
  notABankNotice:
    'This is not a bank deposit and nothing is insured — not by the FDIC, NDIC, SIPC, or any government agency.',
  exploitContext:
    'In February 2026 the Blend YieldBlox pool was drained of roughly $10 million by oracle manipulation (an attacker moved the price of USTRY on the Stellar DEX, the Reflector oracle reported the inflated price, and they borrowed against the overvalued collateral). Veil points at Blend Fixed V2, which is not the pool that was hit, but the failure was a design property of lending against oracle prices rather than a bug unique to one pool.',
  risks: [
    {
      id: 'protocol-exploit',
      title: 'Protocol & Oracle Exploit Risk',
      description:
        'The protocol can be exploited — smart contract bugs or oracle price manipulation can drain supplied funds.',
    },
    {
      id: 'variable-rate',
      title: 'Variable Rate (Never Promised)',
      description:
        'The rate is variable and not promised — it moves continuously with borrower demand and is only an observation at a point in time, never an annual guarantee.',
    },
    {
      id: 'pool-utilization',
      title: 'Liquidity & Full Utilization Risk',
      description:
        'A fully utilised pool cannot pay out immediately — if borrowers have drawn the available liquidity, withdrawals wait until loans are repaid or new supply arrives.',
    },
  ] satisfies readonly SavingsRiskItem[],
} as const;

/**
 * Format an observed lending rate with the timestamp it was read at, never as
 * an annual promise or projection.
 */
export function formatObservedRate(rateFraction: number, observedAt: Date | number | string | null): string {
  const pct = Number.isFinite(rateFraction) ? `${(rateFraction * 100).toFixed(2)}%` : '0.00%';
  if (observedAt === null || observedAt === undefined) {
    return `${pct} observed now (variable, not promised)`;
  }
  const date = observedAt instanceof Date ? observedAt : new Date(observedAt);
  if (Number.isNaN(date.getTime())) {
    return `${pct} observed now (variable, not promised)`;
  }
  const iso = date.toISOString().replace(/\.\d{3}Z$/, 'Z');
  return `${pct} observed at ${iso} (variable, not promised)`;
}

export interface SavingsRiskDisclosureProps {
  /**
   * `'blend'` (default) renders the full Blend lending-pool disclosure.
   * `'general'` renders only the general non-bank, non-insured lines for
   * non-Blend asset purchases.
   */
  variant?: 'blend' | 'general';
  /** Override the pool name when a loaded pool metadata name is available. */
  poolName?: string;
  /** Override the pool contract ID; defaults to Blend Fixed V2 on mainnet only. */
  poolId?: string;
  /** Active network used to build the contract explorer link. */
  network?: VeilNetwork;
}

/**
 * Shared risk panel for every savings / lending entry point (#1281).
 *
 * Follows the pattern established in `app/token/usdy.tsx`: short, specific, no
 * legal boilerplate. Names the protocol and the exact pool contract ID on
 * mainnet, links to the pool on the ledger explorer and protocol docs, states
 * the three real risks in one line each, and states plainly that this is not a
 * bank deposit and nothing is insured.
 */
export function SavingsRiskDisclosure({
  variant = 'blend',
  poolName = SAVINGS_DISCLOSURE.poolName,
  poolId,
  network,
}: SavingsRiskDisclosureProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const activeNetwork = network ?? getNetwork();
  const isMainnet = activeNetwork.name === 'mainnet';

  // The mainnet Blend Fixed V2 contract does not exist on testnet, so never
  // fall back to or display the mainnet pool ID / explorer link on testnet.
  const trimmedPoolId = poolId?.trim() ?? '';
  const resolvedPoolId = isMainnet
    ? trimmedPoolId || SAVINGS_DISCLOSURE.poolContractId
    : trimmedPoolId && trimmedPoolId !== SAVINGS_DISCLOSURE.poolContractId
      ? trimmedPoolId
      : null;

  const displayPoolName =
    poolName.trim() && !poolName.toLowerCase().includes('blend')
      ? `Blend ${poolName.trim()}`
      : poolName.trim() || SAVINGS_DISCLOSURE.poolName;

  const contractExplorerUrl = resolvedPoolId
    ? explorerAddressUrl(resolvedPoolId, activeNetwork)
    : null;

  return (
    <View style={styles.riskCard} testID="savings-risk-disclosure">
      <View style={styles.riskHeader}>
        <Text style={styles.warningIcon}>⚠</Text>
        <Text style={styles.riskLabel}>KEY RISKS · NOT A BANK ACCOUNT</Text>
      </View>

      <View style={styles.notBankBox} testID="savings-not-a-bank-banner">
        <Text style={styles.notBankTitle}>Not a Bank Deposit · Nothing Is Insured</Text>
        <Text style={styles.notBankText}>{SAVINGS_DISCLOSURE.notABankNotice}</Text>
      </View>

      {variant === 'blend' ? (
        <>
          <View style={styles.protocolBox} testID="savings-blend-protocol-box">
            <Text style={styles.protocolText}>
              Protocol: <Text style={styles.protocolHighlight}>{SAVINGS_DISCLOSURE.protocolName}</Text> · Pool:{' '}
              <Text style={styles.protocolHighlight} testID="savings-pool-name">
                {displayPoolName}
              </Text>
            </Text>
            {resolvedPoolId ? (
              <Text style={styles.contractIdText} selectable testID="savings-pool-contract-id">
                Pool contract: {resolvedPoolId}
              </Text>
            ) : null}
            <Text style={styles.exploitContextText} testID="savings-exploit-context">
              {SAVINGS_DISCLOSURE.exploitContext}
            </Text>

            <View style={styles.linkRow}>
              {contractExplorerUrl ? (
                <Pressable
                  accessibilityRole="link"
                  accessibilityLabel={`Inspect ${displayPoolName} contract on Stellar Expert`}
                  testID="savings-pool-contract-link"
                  style={styles.linkButton}
                  onPress={() => void openExternalUrl(contractExplorerUrl)}
                >
                  <Text style={styles.linkButtonText}>Inspect Pool Contract (stellar.expert) ↗</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="link"
                accessibilityLabel="Learn how Veil lending works and disclosures"
                testID="savings-disclosures-link"
                style={styles.linkButton}
                onPress={() => void openExternalUrl('https://docs.useveilapp.xyz/invest')}
              >
                <Text style={styles.linkButtonText}>Protocol &amp; Risk Disclosures ↗</Text>
              </Pressable>
            </View>
          </View>

          {SAVINGS_DISCLOSURE.risks.map((risk) => (
            <View key={risk.id} style={styles.riskItem} testID={`savings-risk-${risk.id}`}>
              <Text style={styles.riskItemTitle}>{risk.title}</Text>
              <Text style={styles.riskItemDesc}>{risk.description}</Text>
            </View>
          ))}
        </>
      ) : null}

      <Text style={styles.disclaimerText}>
        • Veil is a self-custody wallet, not a bank or broker. Veil never takes custody, never insures deposits, and never gives investment advice.
      </Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    riskCard: {
      backgroundColor: colors.surface,
      borderRadius: 14,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.danger,
      gap: 10,
    },
    riskHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    warningIcon: {
      fontSize: 14,
      color: colors.danger,
    },
    riskLabel: {
      fontSize: 11,
      letterSpacing: 0.8,
      fontFamily: fontFamily.accent,
      color: colors.danger,
    },
    notBankBox: {
      backgroundColor: colors.dangerSurface,
      borderRadius: 8,
      padding: 10,
      borderWidth: 1,
      borderColor: colors.danger,
      gap: 3,
    },
    notBankTitle: {
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 13,
      color: colors.textStrong,
    },
    notBankText: {
      fontFamily: fontFamily.body,
      fontSize: 12,
      lineHeight: 18,
      color: colors.textPrimary,
    },
    protocolBox: {
      backgroundColor: colors.surfaceMd,
      borderRadius: 8,
      padding: 10,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 6,
    },
    protocolText: {
      fontFamily: fontFamily.body,
      fontSize: 13,
      color: colors.textPrimary,
    },
    protocolHighlight: {
      fontFamily: fontFamily.bodySemiBold,
      color: colors.accentText,
    },
    contractIdText: {
      fontFamily: fontFamily.address,
      fontSize: 11,
      lineHeight: 16,
      color: colors.textSecondary,
    },
    exploitContextText: {
      fontFamily: fontFamily.body,
      fontSize: 12,
      lineHeight: 18,
      color: colors.textSecondary,
    },
    linkRow: {
      gap: 6,
      marginTop: 4,
    },
    linkButton: {
      paddingVertical: 8,
      paddingHorizontal: 12,
      backgroundColor: colors.surface,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
    },
    linkButtonText: {
      fontFamily: fontFamily.bodyMedium,
      fontSize: 12,
      color: colors.accentText,
    },
    riskItem: {
      backgroundColor: colors.surfaceMd,
      padding: 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      gap: 3,
    },
    riskItemTitle: {
      fontFamily: fontFamily.bodySemiBold,
      fontSize: 13,
      color: colors.textStrong,
    },
    riskItemDesc: {
      fontFamily: fontFamily.body,
      fontSize: 12,
      color: colors.textSecondary,
      lineHeight: 18,
    },
    disclaimerText: {
      fontFamily: fontFamily.body,
      fontSize: 11,
      color: colors.textMuted,
      lineHeight: 16,
      marginTop: 2,
    },
  });

export default SavingsRiskDisclosure;
