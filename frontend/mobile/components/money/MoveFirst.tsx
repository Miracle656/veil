import { StyleSheet, View } from 'react-native';

import type { Doing } from '../../services/act';
import { moveFromWallet, type Coin } from '../../services/money';
import { useDoing } from '../../services/useDoing';
import { useWallet } from '../WalletProvider';
import { ActionButton, Sheet, Words } from '../kit';
import { sum } from './words';

/**
 * Money that is in the wallet's own contract, and a payment that only the spending
 * account can make: it is moved over first. The passkey signs for the wallet itself.
 */
export function MoveFirst({ visible, onClose, ticket, coin, move, has, why, onMoved }: {
  visible: boolean;
  onClose: () => void;
  ticket: { network: 'mainnet' | 'testnet'; account: string };
  coin: Coin;
  /** How much is moved. */
  move: bigint;
  /** What the spending account has of it now. */
  has: bigint;
  why: string;
  onMoved: () => void;
}) {
  const { wallet } = useWallet();
  const { doing, busy, told, clear } = useDoing<Doing>();
  const press = async () => {
    const ended = await moveFromWallet(ticket, { coin, needs: has + move, deploy: wallet.deploy }, told);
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
      title={`Move ${sum(move, coin)}?`}
      testID="move-first"
    >
      <View style={styles.body}>
        <Words>{`${why} It stays yours, and your passkey moves it.`}</Words>
        <ActionButton label="Move it with your passkey" words={{ sending: 'Moving it' }} doing={doing} onPress={() => void press()} testID="move-first-go" />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({ body: { gap: 18, paddingTop: 8 } });
