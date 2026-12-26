import React from 'react';

import {
  NairaOrderHistory,
  buildNairaHistory,
  type NairaHistoryItem,
} from '../NairaOrderHistory';
import { plainOrderStatus } from '../../lib/nairaWords';
import type { PersistedNairaOrder } from '../../lib/nairaOrders';
import type { PersistedBillOrder } from '../../lib/billOrders';

jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({
    colors: {
      accent: '#FFD700',
      onAccent: '#0F0F0F',
      surface: '#111111',
      surfaceMd: '#222222',
      surfaceRaised: '#333333',
      border: '#444444',
      textPrimary: '#FFFFFF',
      textMuted: '#AAAAAA',
      textFaint: '#777777',
      textStrong: '#FFFFFF',
      positive: '#00D092',
      danger: '#FF4D4D',
    },
  }),
}));

type Instance = {
  props: Record<string, unknown>;
  children: (Instance | string)[] | null;
};
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void> | void;
  create: (el: unknown) => {
    root: {
      findByProps: (p: object) => Instance;
      findAllByProps: (p: object) => Instance[];
    };
    update: (el: unknown) => void;
    unmount: () => void;
  };
};

// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

function allText(node: Instance): string {
  return (node.children || [])
    .map((c) => (typeof c === 'string' ? c : allText(c)))
    .join(' ');
}

describe('NairaOrderHistory', () => {
  it('merges naira and bill orders newest first', () => {
    const naira: PersistedNairaOrder[] = [
      { kind: 'cashout', orderId: 'c1', amountNGN: 5000, asset: 'usdc', status: 'settled', time: 100 },
      { kind: 'buy', orderId: 'b1', amountNGN: 2000, asset: 'xlm', status: 'failed', time: 300 },
    ];
    const bills: PersistedBillOrder[] = [
      {
        orderId: 'bill1',
        customerRef: 'ref',
        category: 'airtime',
        provider: 'MTN',
        identifier: '00000000000',
        amount: 1000,
        asset: 'usdc',
        status: 'completed',
        time: 200,
      },
      {
        orderId: 'bill2',
        customerRef: 'ref',
        category: 'electricity',
        provider: 'IKEDC',
        identifier: '00000000000',
        amount: 4000,
        asset: 'usdc',
        status: 'pending',
        time: 400,
      },
    ];

    const merged = buildNairaHistory(naira, bills);
    expect(merged.map((i) => [i.orderId, i.title])).toEqual([
      ['bill2', 'Electricity'],
      ['b1', 'Buy'],
      ['bill1', 'Airtime'],
      ['c1', 'Cash out'],
    ]);
  });

  it('says in plain words how an order stands', () => {
    const says = (status: string, kind: 'cashout' | 'buy' | 'bill' = 'cashout') => plainOrderStatus(status, kind);
    expect(says('settled')).toEqual({ label: 'Completed', tone: 'done' });
    expect(says('disbursed')).toEqual({ label: 'Sent to the bank', tone: 'pending' });
    expect(says('disbursed', 'buy')).toEqual({ label: 'Completed', tone: 'done' });
    expect(says('Settled in treasury', 'bill')).toEqual({ label: 'Completed', tone: 'done' });
    expect(says('settled (completed)', 'bill')).toEqual({ label: 'Completed', tone: 'done' });
    expect(says('refunded (failed)')).toEqual({ label: 'Refunded', tone: 'failed' });
    expect(says('refund_pending')).toEqual({ label: 'Being sent back', tone: 'pending' });
    expect(says('refund_pending', 'bill')).toEqual({ label: 'Being sent back', tone: 'pending' });
    expect(says('cancel_requested')).toEqual({ label: 'Being cancelled', tone: 'pending' });
    expect(says('expired')).toEqual({ label: 'Expired', tone: 'failed' });
    expect(says('cancelled')).toEqual({ label: 'Cancelled', tone: 'failed' });
    expect(says('initiated')).toEqual({ label: 'Pending', tone: 'pending' });
    expect(says('settlement_pending')).toEqual({ label: 'Pending', tone: 'pending' });
  });

  it('shows the rows and opens a receipt when a row is tapped', async () => {
    const items: NairaHistoryItem[] = [
      {
        key: 'naira-cashout-c1',
        title: 'Cash out',
        amountNGN: 5000,
        standing: plainOrderStatus('settled', 'cashout'),
        time: 1000,
        kind: 'cashout',
        orderId: 'c1',
        bankName: 'Example Bank',
        amountCrypto: 3.3,
        asset: 'usdc',
      },
      {
        key: 'bill-bill1',
        title: 'Airtime',
        amountNGN: 1000,
        standing: plainOrderStatus('failed', 'bill'),
        time: 2000,
        kind: 'bill',
        orderId: 'bill1',
      },
    ];

    let tree: ReturnType<Renderer['create']> | undefined;
    await renderer.act(async () => {
      tree = renderer.create(<NairaOrderHistory loadOrders={async () => items} />);
    });

    const text = allText(tree!.root.findByProps({ testID: 'naira-order-history' }));
    expect(text).toContain('Cash out');
    expect(text).toContain('Airtime');
    expect(text).toContain('Completed');
    expect(text).toContain('Failed');

    await renderer.act(async () => {
      tree!.root.findByProps({ testID: 'naira-order-c1' }).props.onPress as () => void;
      (tree!.root.findByProps({ testID: 'naira-order-c1' }).props.onPress as () => void)();
    });

    const receipt = allText(tree!.root.findByProps({ testID: 'naira-receipt' }));
    expect(receipt).toContain('Example Bank');
    expect(receipt).toContain('3.3 USDC');
    expect(receipt).toContain('c1');

    await renderer.act(async () => {
      tree!.unmount();
    });
  });

  it('reloads when refreshKey changes', async () => {
    const loadOrders = jest.fn(async () => [] as NairaHistoryItem[]);
    let tree: ReturnType<Renderer['create']> | undefined;
    await renderer.act(async () => {
      tree = renderer.create(<NairaOrderHistory loadOrders={loadOrders} refreshKey={0} />);
    });
    expect(loadOrders).toHaveBeenCalledTimes(1);

    await renderer.act(async () => {
      tree!.update(<NairaOrderHistory loadOrders={loadOrders} refreshKey={1} />);
    });
    expect(loadOrders).toHaveBeenCalledTimes(2);

    await renderer.act(async () => {
      tree!.unmount();
    });
  });

  it('keeps the token that a meter is loaded with on the receipt, to be copied', () => {
    const [bill] = buildNairaHistory([], [{ orderId: 'e1', customerRef: 'c', category: 'electricity', provider: 'IKEDC', identifier: '1', amount: 5000, asset: 'usdc', status: 'completed', time: 1, token: '12345678901234567890', units: '34.5 kWh' }]);
    expect(bill).toMatchObject({ token: '12345678901234567890', units: '34.5 kWh' });
  });
});
