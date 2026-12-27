import { StyleSheet, View } from 'react-native';

import { usdcIssuerFor } from '../../lib/receiveReadiness';
import type { Doing } from '../../services/act';
import { moveFromWallet, type Coin } from '../../services/money';
import { coinKey, toMove, type SendNow } from '../../services/send';
import { useDoing } from '../../services/useDoing';
import { useWallet } from '../WalletProvider';
import { ActionButton, Sheet, Words } from '../kit';
import { MoveCosts } from '../kit/MoveMoney';
import { sum } from './words';

/**
 * Money that is in the wallet's own contract, and a payment that only the spending
 * account can make: it is moved over first. The passkey signs for the wallet itself.
 */
export function MoveFirst({ visible, onClose, ticket, coin, move, why, onMoved }: {
  visible: boolean;
  onClose: () => void;
  ticket: Pick<SendNow, 'network' | 'account' | 'lines' | 'coins' | 'unmade'>;
  coin: Coin;
  /** How much more is needed in the spending account, or all that is in the wallet. */
  move: bigint;
  why: string;
  onMoved: () => void;
}) {
  const { wallet } = useWallet();
  const { doing, busy, told, clear } = useDoing<Doing>();
  const amount = toMove(ticket, coin, move);
  const press = async () => {
    const ended = await moveFromWallet(ticket, { coin, amount, deploy: wallet.deploy }, told);
    if (ended.is === 'sent') onMoved();
  };
  return (
    <Sheet
      visible={visible}
      held={busy}
      onClose={() => {
        clear();
        onClose();
      }}
      title={`Move ${sum(amount, coin)}?`}
      testID="move-first"
    >
      <View style={styles.body}>
        <Words>{`${why} It stays yours, and your passkey moves it.`}</Words>
        <MoveCosts first={ticket.unmade} turnsOn={coin === 'USDC' && !ticket.lines.includes(coinKey({ code: coin, issuer: usdcIssuerFor(ticket.network) }))} />
        <ActionButton label="Move it with your passkey" words={{ sending: 'Moving it' }} doing={doing} onPress={() => void press()} testID="move-first-go" />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({ body: { gap: 18, paddingTop: 8 } });
