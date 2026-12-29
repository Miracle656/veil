/**
 * Component tests for the Blend backstop withdrawal queue presentation.
 *
 * Verifies:
 *  - Pre-deposit exit terms state the contract-provided queue length (or the
 *    protocol queue rule without inventing a number when unknown), without
 *    unverified claims about cancellation or emissions
 *  - Queued state shows an absolute date (not a day count), contract-read
 *    facts only when provided, and a one-action reversible cancel
 *  - Matured state shows ready status, real maturity date when present (and
 *    no invented date when null), Withdraw CTA, and reversible put-back action
 *  - Unparseable amounts render "Amount unavailable", never "0"
 */

import { BackstopExitTerms, BackstopWithdrawalCard } from '../BackstopQueue';
import type { BackstopQueuedWithdrawal } from '../../lib/blendBackstop';

jest.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#000000' }) }),
}));

type Instance = { props: Record<string, unknown>; children: (Instance | string)[] };
type Renderer = {
  act: (fn: () => Promise<void> | void) => Promise<void>;
  create: (el: unknown) => {
    root: {
      findByProps: (p: object) => Instance;
      findAllByProps: (p: object) => Instance[];
    };
  };
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const renderer: Renderer = require('react-test-renderer');

function text(node: Instance): string {
  return node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
}

const NOV_2_2026 = Math.floor(Date.UTC(2026, 10, 2, 12, 0, 0) / 1_000);
const NOV_19_2026 = Math.floor(Date.UTC(2026, 10, 19, 12, 0, 0) / 1_000);

const SAMPLE_WITHDRAWAL: BackstopQueuedWithdrawal = {
  id: 'CPOOL1:1795089600:0',
  poolId: 'CPOOL1',
  poolName: 'Fixed',
  backstopId: 'CBACKSTOP1',
  shares: '1000000000',
  tokens: '1250000000',
  availableAt: NOV_19_2026,
  contractFacts: {
    emissionsActive: true,
    poolBackstopRate: 1_000_000,
    poolStatus: 0,
  },
};

jest.setTimeout(60_000);

describe('BackstopExitTerms', () => {
  it('states the contract queue length without asserting unverified cancellation or emissions claims', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(<BackstopExitTerms queueDays={17} />);
    });

    const heading = text(tree.root.findByProps({ testID: 'backstop-exit-terms-heading' }));
    const summary = text(tree.root.findByProps({ testID: 'backstop-exit-terms-summary' }));

    expect(heading).toContain('17-day');
    expect(summary).toContain('17 days');
    expect(summary).toContain('Blend backstop contract');
    expect(summary.toLowerCase()).not.toContain('locked savings');
    expect(summary.toLowerCase()).not.toContain('at any time');
    expect(summary.toLowerCase()).not.toContain('emissions');
  });

  it('states the protocol queue honestly without inventing a day count when queueDays is omitted', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(<BackstopExitTerms />);
    });

    expect(text(tree.root.findByProps({ testID: 'backstop-exit-terms-heading' }))).toBe(
      'Protocol withdrawal queue',
    );
    const summary = text(tree.root.findByProps({ testID: 'backstop-exit-terms-summary' }));
    expect(summary).toContain('Blend backstop contract');
    expect(summary).not.toContain('17 days');
    expect(summary).not.toContain('21 days');
  });
});

describe('BackstopWithdrawalCard', () => {
  it('renders the queued state with an absolute date, contract-read facts, and one-action cancellation', async () => {
    const onCancel = jest.fn();
    const onWithdraw = jest.fn();

    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={SAMPLE_WITHDRAWAL}
          nowSeconds={NOV_2_2026}
          onCancel={onCancel}
          onWithdraw={onWithdraw}
        />,
      );
    });

    const dateText = text(tree.root.findByProps({ testID: 'backstop-available-date' }));
    expect(dateText).toBe('Available 19 November');
    expect(dateText.toLowerCase()).not.toContain('days remaining');

    expect(text(tree.root.findByProps({ testID: 'backstop-withdrawal-amount' }))).toBe(
      '125 BLND-USDC LP',
    );

    expect(text(tree.root.findByProps({ testID: 'backstop-fact-0' }))).toBe(
      'Backstop emissions are active on this pool.',
    );
    expect(text(tree.root.findByProps({ testID: 'backstop-fact-1' }))).toBe('Pool status: active.');
    expect(text(tree.root.findByProps({ testID: 'backstop-fact-2' }))).toBe(
      'Pool backstop rate: 10%.',
    );

    // No claim button while still queued.
    expect(tree.root.findAllByProps({ testID: 'backstop-withdraw-button' })).toHaveLength(0);

    // One-action reversible cancel.
    const cancelBtn = tree.root.findByProps({ testID: 'backstop-cancel-button' });
    const helper = text(tree.root.findByProps({ testID: 'backstop-cancel-helper' }));
    expect(helper.toLowerCase()).toContain('returns');

    await renderer.act(() => {
      (cancelBtn.props.onPress as () => void)();
    });

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(SAMPLE_WITHDRAWAL);
    expect(onWithdraw).not.toHaveBeenCalled();
  });

  it('reports on-ice pool status directly without speculating on borrower interest', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={{
            ...SAMPLE_WITHDRAWAL,
            contractFacts: { emissionsActive: true, poolBackstopRate: 1_000_000, poolStatus: 2 },
          }}
          nowSeconds={NOV_2_2026}
          onCancel={jest.fn()}
          onWithdraw={jest.fn()}
        />,
      );
    });

    const statusLine = text(tree.root.findByProps({ testID: 'backstop-fact-1' }));
    expect(statusLine).toBe('Pool status: on-ice.');
    expect(statusLine.toLowerCase()).not.toContain('accruing');
  });

  it('omits the facts section when no contract facts were read', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={{ ...SAMPLE_WITHDRAWAL, contractFacts: undefined }}
          nowSeconds={NOV_2_2026}
          onCancel={jest.fn()}
          onWithdraw={jest.fn()}
        />,
      );
    });

    expect(tree.root.findAllByProps({ testID: 'backstop-facts' })).toHaveLength(0);
  });

  it('renders the matured state with Withdraw as primary action and allows putting back', async () => {
    const onCancel = jest.fn();
    const onWithdraw = jest.fn();

    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={SAMPLE_WITHDRAWAL}
          nowSeconds={NOV_19_2026 + 60}
          onCancel={onCancel}
          onWithdraw={onWithdraw}
        />,
      );
    });

    expect(text(tree.root.findByProps({ testID: 'backstop-status-label' }))).toBe('Ready to withdraw');
    expect(text(tree.root.findByProps({ testID: 'backstop-available-date' }))).toBe(
      'Available since 19 November',
    );

    const withdrawBtn = tree.root.findByProps({ testID: 'backstop-withdraw-button' });
    await renderer.act(() => {
      (withdrawBtn.props.onPress as () => void)();
    });
    expect(onWithdraw).toHaveBeenCalledTimes(1);
    expect(onWithdraw).toHaveBeenCalledWith(SAMPLE_WITHDRAWAL);

    const cancelBtn = tree.root.findByProps({ testID: 'backstop-cancel-button' });
    await renderer.act(() => {
      (cancelBtn.props.onPress as () => void)();
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith(SAMPLE_WITHDRAWAL);
  });

  it('omits the maturity date rather than inventing one when availableAt is null', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={{ ...SAMPLE_WITHDRAWAL, availableAt: null }}
          nowSeconds={NOV_19_2026}
          onCancel={jest.fn()}
          onWithdraw={jest.fn()}
        />,
      );
    });

    expect(text(tree.root.findByProps({ testID: 'backstop-status-label' }))).toBe('Ready to withdraw');
    expect(tree.root.findAllByProps({ testID: 'backstop-available-date' })).toHaveLength(0);
  });

  it('renders "Amount unavailable" rather than "0" when the amount cannot be parsed', async () => {
    let tree!: ReturnType<Renderer['create']>;
    await renderer.act(() => {
      tree = renderer.create(
        <BackstopWithdrawalCard
          withdrawal={{ ...SAMPLE_WITHDRAWAL, tokens: 'not-a-number' }}
          nowSeconds={NOV_2_2026}
          onCancel={jest.fn()}
          onWithdraw={jest.fn()}
        />,
      );
    });

    const amountText = text(tree.root.findByProps({ testID: 'backstop-withdrawal-amount' }));
    expect(amountText).toBe('Amount unavailable');
    expect(amountText).not.toContain('0');
  });
});
