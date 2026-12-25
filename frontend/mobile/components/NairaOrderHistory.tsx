import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import * as Clipboard from 'expo-clipboard';

import { sayBriefly } from './kit';
import { useTheme } from '../hooks/useTheme';
import type { ThemeColors } from '../lib/theme';
import { fontFamily } from '../theme/typography';
import {
  getBillOrders,
  recheckPendingBillOrders,
  type PersistedBillOrder,
} from '../lib/billOrders';
import {
  getNairaOrders,
  recheckPendingNairaOrders,
  type PersistedNairaOrder,
} from '../lib/nairaOrders';

/**
 * One row in the Naira tab, from either the naira order log or the bill log.
 * Bill details stay out of this type beyond what a receipt needs.
 */
export interface NairaHistoryItem {
  key: string;
  title: string;
  amountNGN: number;
  status: string;
  time: number;
  kind: 'cashout' | 'buy' | 'bill';
  orderId: string;
  bankName?: string;
  amountCrypto?: number;
  asset?: string;
  txHash?: string;
  /** What a prepaid meter is loaded with. It was bought for this, and stands nowhere else. */
  token?: string;
  units?: string;
}

const BILL_TITLES: Record<PersistedBillOrder['category'], string> = {
  airtime: 'Airtime',
  data: 'Data',
  electricity: 'Electricity',
  cabletv: 'Cable TV',
  betting: 'Betting',
};

/** Plain status words for the list and the receipt. Provider words never show. */
export function plainOrderStatus(status: string): {
  label: string;
  tone: 'done' | 'failed' | 'pending';
} {
  const s = String(status ?? '').trim().toLowerCase();
  // Pending words first: "settlement_pending" and "refund_pending" are not endings.
  if (/pending|processing|awaiting|queued|initiated|progress|wallet worker|bank queue/.test(s)) {
    return { label: 'Pending', tone: 'pending' };
  }
  if (/refund/.test(s)) return { label: 'Refunded', tone: 'failed' };
  if (/expire|timeout/.test(s)) return { label: 'Expired', tone: 'failed' };
  if (/cancel|revers/.test(s)) return { label: 'Cancelled', tone: 'failed' };
  if (/fail/.test(s)) return { label: 'Failed', tone: 'failed' };
  // After the failed endings: "timeout: payout never completed" is not a completion.
  if (/complete|success|delivered|settled|disbursed/.test(s)) {
    return { label: 'Completed', tone: 'done' };
  }
  return { label: 'Pending', tone: 'pending' };
}

function naira(n: number): string {
  return `₦${Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
}

function formatWhen(time: number): string {
  const d = new Date(time);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatDateTime(time: number): string {
  const d = new Date(time);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })} · ${d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit' })}`;
}

export function buildNairaHistory(
  nairaOrders: PersistedNairaOrder[],
  billOrders: PersistedBillOrder[],
): NairaHistoryItem[] {
  const fromNaira: NairaHistoryItem[] = nairaOrders.map((o) => ({
    key: `naira-${o.kind}-${o.orderId}`,
    title: o.kind === 'cashout' ? 'Cash out' : 'Buy',
    amountNGN: o.amountNGN,
    status: o.status,
    time: o.time,
    kind: o.kind,
    orderId: o.orderId,
    bankName: o.bankName,
    amountCrypto: o.amountCrypto,
    asset: o.asset,
    txHash: o.txHash,
  }));
  const fromBills: NairaHistoryItem[] = billOrders.map((o) => ({
    key: `bill-${o.orderId}`,
    title: BILL_TITLES[o.category] ?? 'Bill',
    amountNGN: o.amount,
    status: o.status,
    time: o.time,
    kind: 'bill',
    orderId: o.orderId,
    token: o.token,
    units: o.units,
    amountCrypto: o.amountCrypto,
    asset: o.asset,
  }));
  return [...fromNaira, ...fromBills].sort((a, b) => b.time - a.time);
}

interface NairaOrderHistoryProps {
  /** Injected in tests; the defaults read the device storage and re-check. */
  loadOrders?: () => Promise<NairaHistoryItem[]>;
  /** Change this value to reload the list, e.g. on pull-to-refresh. */
  refreshKey?: number;
}

const copyToken = async (token: string) => {
  await Clipboard.setStringAsync(token);
  sayBriefly('The token is copied.');
};

export function NairaOrderHistory({ loadOrders, refreshKey = 0 }: NairaOrderHistoryProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const [items, setItems] = useState<NairaHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<NairaHistoryItem | null>(null);

  const load = useCallback(async () => {
    try {
      if (loadOrders) {
        setItems(await loadOrders());
      } else {
        const [nairaOrders, billOrders] = await Promise.all([
          recheckPendingNairaOrders().catch(() => getNairaOrders()),
          recheckPendingBillOrders().catch(() => getBillOrders()),
        ]);
        setItems(buildNairaHistory(nairaOrders, billOrders));
      }
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [loadOrders]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <View testID="naira-order-history">
      {loading ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>Loading naira orders…</Text>
        </View>
      ) : items.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>No naira orders yet.</Text>
        </View>
      ) : (
        <View style={styles.card}>
          {items.map((item, index) => {
            const status = plainOrderStatus(item.status);
            return (
              <Pressable
                key={item.key}
                testID={`naira-order-${item.orderId}`}
                onPress={() => setSelected(item)}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}, ${naira(item.amountNGN)}, ${status.label}`}
                style={({ pressed }) => [
                  styles.row,
                  index < items.length - 1 && styles.rowBorder,
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.rowLeft}>
                  <Text style={styles.rowTitle}>{item.title}</Text>
                  <Text style={styles.rowMeta}>
                    {formatWhen(item.time)}
                    {item.bankName ? ` · ${item.bankName}` : ''}
                  </Text>
                </View>
                <View style={styles.rowRight}>
                  <Text style={styles.rowAmount}>{naira(item.amountNGN)}</Text>
                  <Text
                    style={[
                      styles.rowStatus,
                      status.tone === 'done' && styles.statusDone,
                      status.tone === 'failed' && styles.statusFailed,
                    ]}
                  >
                    {status.label}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      <Modal
        visible={selected !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelected(null)}
      >
        <Pressable style={styles.scrim} onPress={() => setSelected(null)}>
          {selected ? (
            <Pressable style={styles.sheet} onPress={() => undefined} testID="naira-receipt">
              <Text style={styles.receiptEyebrow}>RECEIPT</Text>
              <Text style={styles.receiptTitle}>{selected.title}</Text>
              <Text style={styles.receiptAmount}>{naira(selected.amountNGN)}</Text>
              <View style={styles.receiptRows}>
                <ReceiptRow label="Status" value={plainOrderStatus(selected.status).label} />
                {selected.bankName ? <ReceiptRow label="Bank" value={selected.bankName} /> : null}
                {selected.amountCrypto !== undefined && selected.amountCrypto > 0 ? (
                  <ReceiptRow
                    label={
                      plainOrderStatus(selected.status).tone !== 'done'
                        ? 'Order amount'
                        : selected.kind === 'buy'
                          ? 'You received'
                          : 'You sent'
                    }
                    value={`${selected.amountCrypto} ${(selected.asset ?? 'usdc').toUpperCase()}`}
                  />
                ) : null}
                {selected.token ? (
                  <Pressable accessibilityRole="button" accessibilityLabel={`Copy the token ${selected.token}`} onPress={() => void copyToken(selected.token!)} testID="naira-receipt-token">
                    <ReceiptRow label="Token, tap to copy" value={selected.token} mono />
                  </Pressable>
                ) : null}
                {selected.units ? <ReceiptRow label="Units" value={selected.units} /> : null}
                <ReceiptRow label="Time" value={formatDateTime(selected.time)} />
                <ReceiptRow label="Order" value={selected.orderId} mono />
                {selected.txHash ? (
                  <ReceiptRow label="Transaction" value={selected.txHash} mono />
                ) : null}
              </View>
              <Pressable
                onPress={() => setSelected(null)}
                accessibilityRole="button"
                style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
              >
                <Text style={styles.closeBtnText}>Close</Text>
              </Pressable>
            </Pressable>
          ) : null}
        </Pressable>
      </Modal>
    </View>
  );
}

function ReceiptRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <View style={styles.receiptRow}>
      <Text style={styles.receiptLabel}>{label}</Text>
      <Text style={[styles.receiptValue, mono && styles.receiptValueMono]} numberOfLines={2}>
        {value}
      </Text>
    </View>
  );
}

const createStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    card: { backgroundColor: colors.surface, borderRadius: 16, overflow: 'hidden' },
    row: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: 14,
      paddingHorizontal: 16,
    },
    rowBorder: { borderBottomWidth: 1, borderBottomColor: colors.border },
    rowLeft: { flex: 1, marginRight: 12 },
    rowTitle: { color: colors.textPrimary, fontFamily: fontFamily.bodyMedium, fontSize: 14 },
    rowMeta: { color: colors.textFaint, fontFamily: fontFamily.body, fontSize: 12, marginTop: 3 },
    rowRight: { alignItems: 'flex-end' },
    rowAmount: { color: colors.textPrimary, fontFamily: fontFamily.address, fontSize: 14 },
    rowStatus: { color: colors.accent, fontFamily: fontFamily.bodyMedium, fontSize: 12, marginTop: 3 },
    statusDone: { color: colors.positive },
    statusFailed: { color: colors.danger },
    emptyBox: { backgroundColor: colors.surface, borderRadius: 16, padding: 32, alignItems: 'center' },
    emptyText: { color: colors.textFaint, fontFamily: fontFamily.body, fontSize: 14, textAlign: 'center' },
    pressed: { opacity: 0.7 },
    scrim: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'center',
      paddingHorizontal: 24,
    },
    sheet: { backgroundColor: colors.surfaceRaised, borderRadius: 20, padding: 20, gap: 4 },
    receiptEyebrow: {
      color: colors.textFaint,
      fontFamily: fontFamily.accent,
      fontSize: 11,
      letterSpacing: 1.2,
    },
    receiptTitle: { color: colors.textStrong, fontFamily: fontFamily.bodySemiBold, fontSize: 17 },
    receiptAmount: {
      color: colors.textStrong,
      fontFamily: fontFamily.heading,
      fontSize: 30,
      marginBottom: 8,
    },
    receiptRows: { gap: 8 },
    receiptRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
    receiptLabel: { color: colors.textMuted, fontFamily: fontFamily.body, fontSize: 13 },
    receiptValue: {
      flexShrink: 1,
      textAlign: 'right',
      color: colors.textPrimary,
      fontFamily: fontFamily.bodyMedium,
      fontSize: 13,
    },
    receiptValueMono: { fontFamily: fontFamily.address, fontSize: 12 },
    closeBtn: {
      marginTop: 16,
      paddingVertical: 12,
      borderRadius: 999,
      backgroundColor: colors.accent,
      alignItems: 'center',
    },
    closeBtnText: { color: colors.onAccent, fontFamily: fontFamily.bodySemiBold, fontSize: 14 },
  });
