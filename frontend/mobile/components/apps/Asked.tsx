import { useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';

import type { RequestDetails } from '../../lib/transactionRequestDetails';
import { Address, Icon, Line, Words } from '../kit';

/** What a request does, in the words of a person. */
const DOES: Record<RequestDetails['operationType'], string> = {
  payment: 'It pays',
  contract: 'It uses a contract',
  authEntry: 'It lets a contract act for you',
  unknown: 'Not known',
};

/** How much of what a call is given is shown. */
const MOST_ARGS = 8;

/** True when Veil could not tell what the request does. Then that is said, and never that it is harmless. */
export const notRead = (details: RequestDetails | undefined): boolean =>
  !details || !!details.undecodable || details.operationType === 'unknown' || (details.operationType !== 'payment' && !details.functionName);

/**
 * What an app asks to have signed, the same for every way an app can ask: an app opened
 * in Veil and one that is connected from outside. Addresses are whole, because a cut one
 * cannot be compared with anything.
 */
export function Asked({ details, network, testID }: { details: RequestDetails | undefined; network: string; testID?: string }) {
  const kind = details?.operationType ?? 'unknown';
  // The first is the call itself, which has its own lines.
  const inside = details?.calls?.slice(1) ?? [];
  return (
    <View testID={testID}>
      <Line name="What it does" value={DOES[kind]} />
      {details?.moves?.map((move, i) => (
        <View key={i} testID="asked-move">
          <Line name={move.does === 'allow' ? 'It lets somebody take up to' : 'It moves'} value={move.unknownCoin && kind !== 'payment' ? `${move.amount} of the smallest units` : move.amount} />
          {move.unknownCoin ? <Whole name="Not a coin that Veil knows. It comes from">{move.unknownCoin}</Whole> : null}
          {move.from ? <Whole name="From">{move.from}</Whole> : null}
          <Whole name={move.does === 'allow' ? 'Who may take it' : 'To the address'}>{move.to}</Whole>
        </View>
      ))}
      {details && (kind === 'contract' || kind === 'authEntry') ? (
        <>
          {details.functionName ? <Line name="What it calls" value={details.functionName} mono /> : null}
          {details.contractAddress ? <Whole name="In the contract">{details.contractAddress}</Whole> : null}
          {details.unexplained ? <Given args={details.args ?? details.calls?.[0]?.args ?? []} /> : null}
          {inside.length > 0 ? (
            <View testID="asked-inside">
              <Words as="label" muted style={[styles.plain, styles.whole]}>
                {inside.length === 1 ? 'And one more call that you approve with it' : `And ${inside.length} more calls that you approve with it`}
              </Words>
              {inside.map((call, i) => (
                <View key={i}>
                  <Line name="It calls" value={call.method} mono />
                  <Whole name="In the contract">{call.contract}</Whole>
                  {details.unexplained ? <Given args={call.args} /> : null}
                </View>
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      {details?.operationCount && details.operationCount > 1 ? <Line name="Steps in this request" value={String(details.operationCount)} /> : null}
      <Line name="Network" value={network} />
      {notRead(details) ? (
        <View style={styles.careful} accessible testID="asked-not-read">
          <Icon name="warning" size={22} weight={2.2} />
          <Words as="label" style={styles.words}>
            Veil could not read what this does. Approve it only when you know where it came from.
          </Words>
        </View>
      ) : details?.unexplained ? (
        <View style={styles.careful} accessible testID="asked-unexplained">
          <Icon name="warning" size={22} weight={2.2} />
          <Words as="label" style={styles.words}>
            Veil cannot say what else this does. Money may leave your wallet. Approve it only when you trust where it came from.
          </Words>
        </View>
      ) : null}
    </View>
  );
}

/** What a call is given, in its own order. */
function Given({ args }: { args: string[] }) {
  return args.slice(0, MOST_ARGS).map((arg, i) => (
    <Words key={i} as="address" style={styles.arg}>
      {arg.length > 120 ? `${arg.slice(0, 120)}…` : arg}
    </Words>
  ));
}

function Whole({ name, children }: { name: string; children: string }) {
  return (
    <View style={styles.whole}>
      <Words as="label" muted style={styles.plain}>
        {name}
      </Words>
      <Address label={name}>{children}</Address>
    </View>
  );
}

/**
 * Whether a request has been up long enough to have been seen. Only then is a yes to it
 * taken.
 */
export function useSeen(request: unknown): () => boolean {
  const since = useRef(0);
  useEffect(() => {
    since.current = Date.now();
  }, [request]);
  return () => Date.now() - since.current > 500;
}

const styles = StyleSheet.create({
  careful: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', marginTop: 12 },
  words: { flex: 1 },
  whole: { paddingTop: 10, paddingBottom: 12, gap: 4 },
  arg: { paddingVertical: 4 },
  plain: { fontFamily: 'Inter_400Regular' },
});
