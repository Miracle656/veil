import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import { firstFee } from '../../lib/feeSaid';
import { FIRST_SPEND_LIMITATION_MESSAGE } from '../../lib/platformLimitation';
import type { Doing } from '../../services/act';
import { formatUnits, moveFromWallet, type Coin, type Money } from '../../services/money';
import { useDoing } from '../../services/useDoing';
import { useWallet } from '../WalletProvider';
import { ActionButton } from './Doing';
import { useGround } from './ground';
import { Press } from './Press';
import { Sheet } from './Sheet';
import { Words } from './Words';

/**
 * Money that is still in the wallet's own contract, and the way over to the spending
 * account, which trading, lending and pools use. The passkey signs for the wallet
 * itself here.
 */

/** "15.00": rounded down to two decimals, as money one has; small sums as they are. */
export function has(units: bigint): string {
  const cents = units / 100_000n;
  if (cents === 0n && units > 0n) return formatUnits(units);
  const [whole, part = ''] = formatUnits(cents * 100_000n).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${part.padEnd(2, '0')}`;
}

/** One quiet row: "15.00 USDC more is in your wallet", "Move it". Nothing when there is nothing to move. */
export function MoveRow({ money, coin, onPress, disabled }: { money: Money | null | undefined; coin: Coin; onPress: () => void; disabled?: boolean }) {
  const there = money?.wallet[coin] ?? 0n;
  if (there <= 0n) return null;
  return <QuietRow words={`${has(there)} ${coin} more is in your wallet`} action="Move it" onPress={onPress} disabled={disabled} testID={`move-${coin}`} />;
}

/** A quiet sentence with something to press at its end. The whole row is the button. */
export function QuietRow({ words, action, onPress, disabled, testID }: { words: string; action: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  const ground = useGround();
  return (
    <Press onPress={onPress} disabled={disabled} label={`${words}. ${action}`} style={[styles.row, { borderTopColor: ground.line }]} testID={testID}>
      <Words as="detail" muted style={styles.words}>
        {words}
      </Words>
      <View style={[styles.under, { borderBottomColor: ground.text }]}>
        <Words as="pill">{action}</Words>
      </View>
    </Press>
  );
}

export const moveTitle = (money: Money | null | undefined, coin: Coin): string => `Move ${has(money?.wallet[coin] ?? 0n)} ${coin}?`;

/** What goes into a `Sheet` with `moveTitle`: why, and the button. `onMoved` when the money is there, `onBusy` to hold the sheet. */
export function MoveMoney({ money, coin, onMoved, onBusy }: { money: Money; coin: Coin; onMoved: (words: string) => void; onBusy?: (busy: boolean) => void }) {
  const { wallet } = useWallet();
  const { doing, busy, told } = useDoing<Doing>();
  const hold = useRef(onBusy);
  useEffect(() => {
    hold.current = onBusy;
  });
  useEffect(() => {
    hold.current?.(busy);
  }, [busy]);
  const amount = money.wallet[coin];
  const press = async () => {
    const ended = await moveFromWallet(money, { coin, amount, deploy: wallet.deploy }, told);
    if (ended.is === 'sent') onMoved(`${has(amount)} ${coin} is ready to use.`);
  };
  return (
    <View style={styles.body}>
      <Words>Your wallet’s contract holds it. Trading, lending and pools use your spending account. It stays yours, and your passkey moves it.</Words>
      <MoveCosts first={money.unmade} turnsOn={coin === 'USDC' && money.spending.usdc === null} />
      <ActionButton label="Move it with your passkey" words={{ sending: 'Moving it' }} doing={doing} onPress={() => void press()} testID="move" />
    </View>
  );
}

/** What a move does and takes: the link to this app when it may be the wallet's first use, the network's fee, and what Stellar keeps aside when it turns USDC on in the spending account. */
export const MoveCosts = ({ first, turnsOn }: { first?: boolean; turnsOn: boolean }) => (
  <>
    {first ? <Words as="detail">{FIRST_SPEND_LIMITATION_MESSAGE}</Words> : null}
    {turnsOn ? <Words as="small" muted>Your spending account holds USDC for the first time. Stellar keeps 0.5 XLM of yours aside for it, and gives it back when you stop.</Words> : null}
    <Words as="small" muted>{`The network fee is usually less than 0.02 XLM. ${firstFee('It')}`}</Words>
  </>
);

/** The question in a sheet of its own. */
export function MoveSheet({ visible, onClose, money, coin, onMoved, held, onBusy }: { visible: boolean; onClose: () => void; money: Money | null | undefined; coin: Coin; onMoved: (words: string) => void; held?: boolean; onBusy?: (busy: boolean) => void }) {
  return (
    <Sheet visible={visible && !!money} onClose={onClose} title={moveTitle(money, coin)} held={held} testID="move-sheet">
      {money ? <MoveMoney money={money} coin={coin} onMoved={onMoved} onBusy={onBusy} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderTopWidth: 1, marginTop: 8 },
  words: { flex: 1 },
  under: { borderBottomWidth: 1.5, paddingBottom: 1 },
  body: { gap: 18, paddingTop: 8 },
});
