/**
 * Pay several people, one after the other: a list, one passkey for each payment, and then
 * what became of each. Why it is one payment for each person is in lib/bulkPayout.ts.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';

import { Block, Button, Field, Figure, Head, Icon, IconButton, Note, Row, sayBriefly, Screen, short, SmallButton, useMeasures, Words } from '../components/kit';
import { useBack } from '../components/naira/useBack';
import { useWallet } from '../components/WalletProvider';
import { explorerTxUrl, openExternalUrl } from '../lib/about';
import { batchProblems, bulkView, executeRowByRow, MAX_BATCH_ROWS, validateRow, type PayoutRow, type RowByRowResult } from '../lib/bulkPayout';
import { sendAssetFromContract } from '../lib/contractSpend';
import { deployWalletIfNeeded } from '../lib/deployWallet';
import { errorMessage } from '../lib/errorMessage';
import { isPasskeyCancellation } from '../lib/passkeyOutcome';
import { getWalletAddress } from '../lib/walletStore';
import { figure, formatUnits, parseUnits } from '../services/send';

/** Only XLM: the other coins have no page yet that says which issuer is meant. */
const ASSET = 'XLM';
const people = (n: number) => (n === 1 ? '1 person' : `${n} people`);
const sum = (rows: PayoutRow[]) => rows.reduce((all, { amount }) => all + (parseUnits(amount) ?? 0n), 0n);

export default function PaySeveralScreen() {
  const router = useRouter();
  const { small } = useMeasures();
  const { wallet } = useWallet();
  const [rows, setRows] = useState<PayoutRow[]>([]);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [wrong, setWrong] = useState<{ recipient?: string; amount?: string }>({});
  /** Which payment is under way, from 1. Null: none. */
  const [at, setAt] = useState<number | null>(null);
  const [no, setNo] = useState<string | null>(null);
  const [result, setResult] = useState<RowByRowResult | null>(null);

  const busy = at !== null;
  const leave = () => (router.canGoBack() ? router.back() : router.replace('/'));
  const stay = () => sayBriefly('It is on its way. One moment.');
  useBack(busy ? stay : null);

  const add = () => {
    const row: PayoutRow = { recipient: recipient.trim(), amount: amount.trim().replace(',', '.'), asset: ASSET };
    const errors = validateRow(row);
    const units = parseUnits(row.amount);
    const next = { recipient: errors.recipient ? 'This is not a Stellar address. It starts with G and has 56 letters and digits.' : undefined, amount: errors.amount || !units ? 'Type a sum, like 5 or 2.5.' : undefined };
    setWrong(next);
    if (next.recipient || next.amount) return;
    setNo(null);
    setRows((now) => [...now, { ...row, amount: formatUnits(units!) }]);
    setRecipient('');
    setAmount('');
  };

  const pay = async () => {
    const problems = batchProblems(rows);
    if (problems.length > 0) return setNo(problems.join(' '));
    setNo(null);
    setAt(1);
    try {
      const stored = await getWalletAddress().catch(() => null);
      if (!stored?.startsWith('C')) throw new Error('This works only with a wallet that opens with a passkey.');
      // The wallet has to be on the ledger before it can check a passkey.
      await deployWalletIfNeeded(wallet.deploy, stored);
      const outcome = await executeRowByRow(
        rows,
        async (row, index) => {
          setAt(index + 1);
          return sendAssetFromContract(stored, row.recipient, row.amount);
        },
        errorMessage,
        { isCancellation: isPasskeyCancellation },
      );
      if (bulkView(outcome, rows.length) === 'failed') {
        // The list stays, so that it can be tried again.
        const first = outcome.outcomes.find((one) => one.status === 'failed');
        setNo(first?.status === 'failed' ? first.error : 'No payment was sent.');
      } else setResult(outcome);
    } catch (error) {
      // Who closed the question themselves knows it: no comment.
      if (!isPasskeyCancellation(error)) setNo(errorMessage(error));
    } finally {
      setAt(null);
    }
  };

  if (result) {
    const all = result.submitted.length === rows.length;
    const done = rows.filter((_, i) => result.submitted.includes(i));
    const on = all ? 'teal' : 'sand';
    return (
      <Screen testID="bulk-done" head={<Head title={all ? 'All paid' : 'Partly paid'} onBack={leave} />} footOn={on} foot={<Button label="Done" onPress={leave} testID="bulk-leave" />}>
        <Block on={on}>
          <Words as="heading">{all ? `${people(rows.length)} paid` : `${result.submitted.length} of ${rows.length} paid`}</Words>
          <Figure size={small ? 96 : 152} unit={ASSET}>
            {figure(sum(done))}
          </Figure>
          {result.outcomes.map((one) => {
            const row = rows[one.index];
            const url = one.status === 'submitted' || one.status === 'unknown' ? explorerTxUrl(one.txHash) : null;
            return (
              <Row
                key={one.index}
                first={one.index === 0}
                name={short(row.recipient)}
                detail={one.status === 'submitted' ? 'Paid. See it on Stellar’s ledger' : one.status === 'failed' ? one.error : one.status === 'unknown' ? 'Sent, and not confirmed yet. It may still go through' : 'Not tried'}
                sum={row.amount}
                unit={ASSET}
                arrow={false}
                onPress={url ? () => void openExternalUrl(url) : undefined}
              />
            );
          })}
          {all ? null : <Words as="detail" muted style={styles.note}>Look at Activity before you pay the others again.</Words>}
        </Block>
      </Screen>
    );
  }

  return (
    <Screen
      testID="bulk-screen"
      keyboard
      head={<Head title="Pay several" onBack={busy ? stay : leave} />}
      footOn="sand"
      foot={
        <>
          {no ? (
            <Note tone="bad" style={styles.no} testID="bulk-error">
              {no}
            </Note>
          ) : null}
          <Button label={busy ? `Payment ${at} of ${rows.length}` : rows.length === 0 ? 'Add somebody first' : `Pay ${people(rows.length)}`} busy={busy} disabled={rows.length === 0} onPress={() => void pay()} testID="bulk-pay" />
        </>
      }
    >
      <Words style={styles.lead}>{`Up to ${MAX_BATCH_ROWS} people. Your phone asks for your passkey once for each of them.`}</Words>
      <Block>
        {rows.length > 0 ? (
          <>
            <Words as="label">Together</Words>
            <Figure size={small ? 64 : 92} unit={ASSET} testID="bulk-sum">
              {figure(sum(rows))}
            </Figure>
            {rows.map((row, i) => (
              <Row
                key={`${row.recipient}-${i}`}
                first={i === 0}
                name={short(row.recipient)}
                sum={row.amount}
                unit={ASSET}
                right={busy ? <Icon name={at! > i + 1 ? 'check' : 'go'} size={20} /> : <IconButton icon="close" label={`Take ${short(row.recipient)} off the list`} size={20} onPress={() => setRows((now) => now.filter((_, j) => j !== i))} />}
              />
            ))}
          </>
        ) : null}
        {rows.length < MAX_BATCH_ROWS && !busy ? (
          <View style={styles.form}>
            <Field label="Their address" placeholder="Address, it starts with G" value={recipient} onChange={(next) => { setRecipient(next); setWrong({}); }} trouble={wrong.recipient} mono={!!recipient} testID="bulk-address" />
            <Field label="How much XLM" placeholder="How much" after={<Words as="label" style={styles.unit}>{ASSET}</Words>} value={amount} onChange={(next) => { setAmount(next); setWrong({}); }} trouble={wrong.amount} input={{ keyboardType: 'decimal-pad', onSubmitEditing: add }} testID="bulk-amount" />
            <SmallButton label={rows.length === 0 ? 'Add this person' : 'Add another one'} icon="plus" outline onPress={add} style={styles.add} testID="bulk-add" />
          </View>
        ) : null}
      </Block>
    </Screen>
  );
}

const styles = StyleSheet.create({
  lead: { paddingHorizontal: 16, paddingTop: 2, paddingBottom: 14 },
  form: { gap: 10, marginTop: 8 },
  add: { alignSelf: 'flex-start' },
  unit: { paddingRight: 10 },
  no: { marginBottom: 12 },
  note: { marginTop: 14 },
});
