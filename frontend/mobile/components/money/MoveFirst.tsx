import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { XLM_FOR } from '../../lib/feePayerCheck';
import { usdcIssuerFor } from '../../lib/receiveReadiness';
import type { Doing } from '../../services/act';
import { moveFromWallet, type Coin } from '../../services/money';
import { LEAST_TO_OPEN, canCome, coinKey, toMove, type Held, type SendNow } from '../../services/send';
import { useDoing } from '../../services/useDoing';
import { useWallet } from '../WalletProvider';
import { ActionButton, Sheet, Words } from '../kit';
import { MoveCosts } from '../kit/MoveMoney';
import { sum } from './words';

/** What the spending account does not have yet for a payment that only it can make. */
export type Missing =
  /** `units` of `coin` come out of the wallet, and `then` another coin. */
  | { is: 'move'; coin: Held; units: bigint; then: Held | null }
  /** There is not that much of the coin. */
  | { is: 'coin' }
  /** So much XLM is needed, with what opens the spending account when it is not open yet. */
  | { is: 'xlm'; needs: bigint };

/**
 * What is missing to pay `pays` of `coin` with `beside` of XLM left free, or null. `free`: the XLM that is
 * free now. The spending account pays for each move, so XLM is moved first, with what the other move takes,
 * and nothing is moved at all when that would not be enough.
 */
export function missingFor(now: SendNow, coin: Held, pays: bigint, beside: bigint, free: bigint): Missing | null {
  const xlm = now.coins[0];
  const takes = (one: Held) => XLM_FOR.moving + (now.unmade ? XLM_FOR.making : 0n) + (one.issuer && !now.lines.includes(coinKey(one)) ? XLM_FOR.turningOn : 0n);
  const xlmToo = (needs: bigint): Missing => ({ is: 'xlm', needs: needs + (now.unopened ? LEAST_TO_OPEN : 0n) });
  const lacks = coin.issuer && pays > coin.spending ? pays - coin.spending : 0n;
  if (lacks > canCome(now, coin)) return { is: 'coin' };
  const needs = beside + (lacks > 0n ? takes(coin) : 0n);
  const short = needs + (coin.issuer ? 0n : pays) - free;
  if (short > canCome(now, xlm)) return !coin.issuer && free + canCome(now, xlm) >= needs ? { is: 'coin' } : xlmToo(needs);
  if (short > 0n && xlm.spending + now.fee < takes(xlm)) return xlmToo(takes(xlm));
  if (short > 0n) return { is: 'move', coin: xlm, units: short, then: lacks > 0n ? coin : null };
  return lacks > 0n ? { is: 'move', coin, units: lacks, then: null } : null;
}

/** Said after a move, or after one that nothing asked for: `ready` only when nothing is missing any more. */
export const saidWhenMoved = (move: Extract<Missing, { is: 'move' }> | null, ready: string): string =>
  !move ? 'It is moved.' : move.then ? `The XLM is moved. Now move the ${move.then.code}.` : ready;

/** What the row "… more is in your wallet" takes of a form's height: 8 above it, and 48 or two lines of its words. */
export const rowRoom = (text: number): number => 8 + Math.max(48, 1 + 44 * text);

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
  /** What is being moved, until its end is known: the balance is read meanwhile, and then something else is missing. */
  const [moving, setMoving] = useState<{ ticket: typeof ticket; coin: Coin; amount: bigint; why: string } | null>(null);
  const it = moving ?? { ticket, coin, amount: toMove(ticket, coin, move), why };
  const press = async () => {
    setMoving(it);
    const ended = await moveFromWallet(it.ticket, { coin: it.coin, amount: it.amount, deploy: wallet.deploy }, told);
    if (ended.is !== 'unknown') setMoving(null);
    if (ended.is === 'sent') onMoved();
  };
  return (
    <Sheet
      visible={visible}
      held={busy}
      onClose={() => {
        clear();
        setMoving(null);
        onClose();
      }}
      title={`Move ${sum(it.amount, it.coin)}?`}
      testID="move-first"
    >
      <View style={styles.body}>
        <Words>{`${it.why} It stays yours, and your passkey moves it.`}</Words>
        <MoveCosts first={it.ticket.unmade} turnsOn={it.coin === 'USDC' && !it.ticket.lines.includes(coinKey({ code: it.coin, issuer: usdcIssuerFor(it.ticket.network) }))} />
        <ActionButton label="Move it with your passkey" words={{ sending: 'Moving it' }} doing={doing} onPress={() => void press()} testID="move-first-go" />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({ body: { gap: 18, paddingTop: 8 } });
